// Concurrency and load check against a running dev server (needs DEV_TOOLS for the outbox).
// Usage: npm run load-check [-- http://127.0.0.1:8130]   — run on a freshly reset dev database.
import { Client, latestMail } from '../test/helpers.ts';

const base = process.argv[2] ?? 'http://127.0.0.1:8130';
const domain = 'example.com';
const N = 30;

async function signInAs(email: string) {
  const c = new Client(base);
  const s = await c.post('/api/auth/email/start', { email, returnTo: '/' });
  if (s.status !== 200) throw new Error('start ' + s.status + ' ' + s.text);
  const { code } = await latestMail(base, email);
  const v = await c.post('/api/auth/email/code', { code });
  if (v.status !== 200) throw new Error('code ' + v.status);
  await c.refreshMe();
  return c;
}
const key = () => crypto.randomUUID().replace(/-/g, '');

const users: Client[] = [];
for (let i = 1; i <= N; i++) users.push(await signInAs('auction-test-load' + String(i).padStart(2, '0') + '@' + domain));
const org = await signInAs('auction-test-o01@' + domain);
console.log('signed in ' + N + ' synthetic users + organizer');

// 1. N concurrent bids at the same minimum on one lot -> exactly one accepted.
const lot = '12';
const min = (await users[0].get('/api/lots/' + lot)).body.lot.minimumGrosz;
const same = await Promise.all(users.map((u) => u.post('/api/lots/' + lot + '/bids', { amountGrosz: min, idempotencyKey: key() })));
const acc = same.filter((r) => r.status === 200).length;
console.log('[1] ' + N + ' concurrent bids at ' + min / 100 + ' PLN: accepted=' + acc + ' rejected=' + same.filter((r) => r.status === 409).length + (acc === 1 ? ' OK' : ' FAIL'));

// 2. Burst: every user bids the current minimum + random step on random lots for 8 s.
const lots = ['01', '03', '05', '07', '09', '11'];
const stop = Date.now() + 8000;
let sent = 0, ok = 0, low = 0, other = 0;
const lat: number[] = [];
await Promise.all(users.map(async (u) => {
  while (Date.now() < stop) {
    const n = lots[Math.floor(Math.random() * lots.length)];
    const l = (await u.get('/api/lots/' + n)).body.lot;
    const t0 = performance.now();
    const r = await u.post('/api/lots/' + n + '/bids', { amountGrosz: l.minimumGrosz + 1000 * Math.floor(Math.random() * 2), idempotencyKey: key() });
    lat.push(performance.now() - t0);
    sent++;
    if (r.status === 200) ok++; else if (r.body.error === 'bid_too_low') low++; else other++;
  }
}));
lat.sort((a, b) => a - b);
console.log('[2] burst: sent=' + sent + ' accepted=' + ok + ' outbid=' + low + ' other=' + other + ' p50=' + lat[Math.floor(lat.length / 2)].toFixed(1) + 'ms p99=' + lat[Math.floor(lat.length * 0.99)].toFixed(1) + 'ms');
// Invariant: per lot, the organizer's bid list is strictly increasing in amount by time, and high = max.
let invariantOk = true;
for (const n of lots) {
  const d = (await org.get('/api/admin/lots/' + n)).body;
  const byTime = [...d.bids].sort((a: { at: string; id: number }, b: { at: string; id: number }) => a.id - b.id);
  for (let i = 1; i < byTime.length; i++) if (byTime[i].amountGrosz < byTime[i - 1].amountGrosz + 1000) invariantOk = false;
  if (d.bids.length && d.lot.highGrosz !== Math.max(...d.bids.map((b: { amountGrosz: number }) => b.amountGrosz))) invariantOk = false;
}
console.log('[2] invariant (each accepted bid >= previous + increment, high = max): ' + (invariantOk ? 'OK' : 'FAIL'));

// 3. Projector: N clients poll every second with ETag; organizer switches lots; measure time to see it.
const seen: number[] = [];
let target = '';
let changedAt = 0;
const pollers = users.map(async (u) => {
  let etag = '';
  let last = '';
  const end = Date.now() + 12000;
  await new Promise((res) => setTimeout(res, Math.random() * 1000)); // spread poll phases like real clients
  while (Date.now() < end) {
    const r = await u.req('GET', '/api/projector', undefined, etag ? { 'if-none-match': etag } : {});
    if (r.status === 200) { etag = r.headers.get('etag') ?? ''; const n = r.body.lot?.number ?? ''; if (n !== last) { last = n; if (n === target && changedAt) seen.push(Date.now() - changedAt); } }
    await new Promise((res) => setTimeout(res, 1000));
  }
});
for (const n of ['02', '04', '06']) {
  await new Promise((res) => setTimeout(res, 3000));
  target = n; changedAt = Date.now();
  await org.post('/api/admin/projector', { number: n });
}
await Promise.all(pollers);
seen.sort((a, b) => a - b);
console.log('[3] projector: ' + seen.length + '/' + N * 3 + ' client updates observed, max latency ' + (seen.at(-1) ?? NaN) + 'ms, p50 ' + (seen[Math.floor(seen.length / 2)] ?? NaN) + 'ms' + ((seen.at(-1) ?? 9999) <= 2000 && seen.length === N * 3 ? ' OK' : ' CHECK'));
