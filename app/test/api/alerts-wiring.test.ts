import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestApp, Client, sleep } from '../helpers.ts';
import { startFakeSmtp, type FakeSmtp } from '../fake-smtp.ts';
import { createAlerter, nullSink } from '../../src/alerts/index.ts';
import { createApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { setSetting, SETTING_KEYS } from '../../src/domain/settings.ts';

const EMAIL = 'zed.bidder@example.com';
const start = (base: string) => new Client(base).post('/api/auth/email/start', { email: EMAIL, returnTo: '/', locale: 'en' });
// Every sign-in email also sends an info 'auth.login_email'; these tests are about the other alerts.
const routine = (a: { key: string }) => a.key !== 'auth.login_email';
const keys = (s: { sent: { key: string }[] }) => s.sent.filter(routine).map((a) => a.key);

async function mailSetup(primary: Parameters<typeof startFakeSmtp>[0], fallback: Parameters<typeof startFakeSmtp>[0] | null, env: Record<string, string> = {}) {
  const p = await startFakeSmtp(primary);
  const f = fallback ? await startFakeSmtp(fallback) : null;
  const sink = nullSink();
  const alerter = createAlerter({ env: 'test' }, { sink });
  const t = await startTestApp({ MAIL_TRANSPORT: 'smtp', SMTP_URL: p.url, SMTP_FALLBACK_URL: f?.url ?? '', ...env }, { alerter });
  return { p, f, t, sink, alerter, async done() { await t.stop(); await p.close(); await f?.close(); } };
}

test('AC5 primary refuses, fallback delivers: one mail.failover warning', async () => {
  const x = await mailSetup({ mode: 'refuse' }, {});
  try {
    assert.equal((await start(x.t.base)).status, 200);
    await x.alerter.flush();
    assert.deepEqual(keys(x.sink), ['mail.failover']);
    assert.equal(x.sink.sent.find((a) => a.key === 'mail.failover')!.severity, 'warning');
    const f = x.sink.sent.find((a) => a.key === 'mail.failover')!;
    assert.match(f.text, /primary refused: 550.*delivered via fallback/);
    assert.ok(!f.text.includes(EMAIL));
  } finally { await x.done(); }
});

test('AC5 both refuse: mail.unavailable critical and the API answers 503', async () => {
  const x = await mailSetup({ mode: 'refuse' }, { mode: 'refuse' });
  try {
    const r = await start(x.t.base);
    assert.equal(r.status, 503);
    assert.equal(r.body.error, 'mail_unavailable');
    await x.alerter.flush();
    assert.deepEqual(keys(x.sink), ['mail.unavailable']);
    assert.equal(x.sink.sent[0].severity, 'critical');
    assert.match(x.sink.sent[0].text, /primary refused.*fallback refused/);
  } finally { await x.done(); }
});

test('AC6 quota crossings fire once each, also across a restart', async () => {
  const p = await startFakeSmtp({ mode: 'deliver' });
  const dir = mkdtempSync(join(tmpdir(), 'auction-test-'));
  const cfg = loadConfig({ NODE_ENV: 'test', DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', PUBLIC_BASE_URL: 'http://127.0.0.1', LOGIN_REQUESTS_PER_EMAIL_PER_15MIN: '50', LOGIN_RESEND_COOLDOWN_SEC: '0', MAIL_TRANSPORT: 'smtp', SMTP_URL: p.url, MAIL_DAILY_LIMIT_PRIMARY: '5' });
  const all: string[] = [];
  async function run(sends: number) {
    const sink = nullSink();
    const app = await createApp(cfg, { alerter: createAlerter(cfg, { sink }) });
    const base = 'http://127.0.0.1:' + (await app.listen(0, '127.0.0.1'));
    const per: string[][] = [];
    for (let i = 0; i < sends; i++) {
      const before = sink.sent.length;
      await start(base);
      await app.alerter.flush();
      per.push(sink.sent.slice(before).filter(routine).map((a) => a.key));
    }
    await app.close();
    return per;
  }
  try {
    assert.deepEqual(await run(3), [[], [], []]);
    all.push(...(await run(2)).flat()); // 4th and 5th, in a restarted app
    assert.deepEqual(all, ['mail.quota80', 'mail.quota100']);
    assert.deepEqual(await run(1), [[]]); // 6th: over the limit, no fallback, no repeat
  } finally { await p.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('AC6 quota100 is a warning with a fallback, 4th and 5th send each fire exactly one', async () => {
  const x = await mailSetup({ mode: 'deliver' }, {}, { MAIL_DAILY_LIMIT_PRIMARY: '5' });
  try {
    const fired: string[][] = [];
    for (let i = 0; i < 6; i++) { const b = x.sink.sent.length; await start(x.t.base); await x.alerter.flush(); fired.push(x.sink.sent.slice(b).filter(routine).map((a) => a.key + ':' + a.severity)); }
    assert.deepEqual(fired, [[], [], [], ['mail.quota80:warning'], ['mail.quota100:warning'], []]);
    assert.match(x.sink.sent.find((a) => a.key === 'mail.quota100')!.text, /fallback/);
  } finally { await x.done(); }
});

test('AC7 a throwing route gives 500 and one server.error with method and path only', async () => {
  const sink = nullSink();
  const t = await startTestApp({}, { alerter: createAlerter({ env: 'test' }, { sink }) });
  const db = t.app.db as any;
  const orig = db.prepare;
  const quiet = console.error; console.error = () => {};
  try {
    db.prepare = () => { throw new Error('disk gone for zed@example.com\nsecond line'); };
    const r = await new Client(t.base).get('/api/health?code=123456');
    db.prepare = orig;
    assert.equal(r.status, 500);
    await t.app.alerter.flush();
    const a = sink.sent.filter((x) => x.key === 'server.error');
    assert.equal(a.length, 1);
    assert.equal(a[0].severity, 'critical');
    assert.equal(a[0].text, 'GET /api/health: Error: disk gone for <email>');
  } finally { db.prepare = orig; console.error = quiet; await t.stop(); }
});

test('AC7 a ticker exception gives ticker.error and does not stop the ticker', async () => {
  const sink = nullSink();
  const t = await startTestApp({}, { alerter: createAlerter({ env: 'test' }, { sink }), tickMs: 20 });
  const db = t.app.db as any;
  const orig = db.prepare;
  const quiet = console.error; console.error = () => {};
  try {
    db.prepare = () => { throw new Error('locked'); };
    await sleep(100);
    db.prepare = orig;
    await t.app.alerter.flush();
    assert.equal(sink.sent.filter((x) => x.key === 'ticker.error').length, 1); // throttled to one
    assert.equal(sink.sent.find((x) => x.key === 'ticker.error')!.text, 'Error: locked');
    const before = t.app.health.lastTickAt;
    await sleep(100);
    assert.ok(t.app.health.lastTickAt > before, 'ticker recovered');
  } finally { db.prepare = orig; console.error = quiet; await t.stop(); }
});

/** The seed puts the closes 3 h away; move them to a few hundred ms from now. */
function scheduleCloses(t: { app: { db: any } }, canteenMs: number, closeMs: number) {
  const now = Date.now();
  setSetting(t.app.db, SETTING_KEYS.canteenClosesAt, new Date(now + canteenMs).toISOString(), null);
  setSetting(t.app.db, SETTING_KEYS.closesAt, new Date(now + closeMs).toISOString(), null);
}

test('AC8 a scheduled close passing gives exactly one window.closed per close', async () => {
  const sink = nullSink();
  const t = await startTestApp({}, { alerter: createAlerter({ env: 'test' }, { sink }), tickMs: 50 });
  try {
    scheduleCloses(t, 500, 1200);
    await sleep(2000);
    await t.app.alerter.flush();
    assert.deepEqual(sink.sent.filter((a) => a.key === 'window.closed').map((a) => [a.severity, a.text]), [
      ['info', 'Canteen lots closed online (scheduled)'],
      ['info', 'Auction closed (scheduled)'],
    ]);
  } finally { await t.stop(); }
});

test('AC8 a close first recorded on a request path is still reported once', async () => {
  const sink = nullSink();
  const t = await startTestApp({}, { alerter: createAlerter({ env: 'test' }, { sink }), tickMs: 400 });
  try {
    scheduleCloses(t, 300, 300);
    await sleep(350);
    await new Client(t.base).get('/api/lots'); // the request path may record the close before the ticker sees it
    await sleep(900);
    await t.app.alerter.flush();
    assert.deepEqual(sink.sent.filter((a) => a.key === 'window.closed').map((a) => a.text), ['Auction closed (scheduled)']);
  } finally { await t.stop(); }
});

test('AC9 /api/health is 200, and 503 ticker_stale when the ticker is older than 15 s', async () => {
  const t = await startTestApp();
  try {
    const ok = await new Client(t.base).get('/api/health');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    t.app.health.lastTickAt = Date.now() - 16_000;
    const stale = await new Client(t.base).get('/api/health');
    assert.equal(stale.status, 503);
    assert.deepEqual(stale.body, { ok: false, reason: 'ticker_stale' });
  } finally { await t.stop(); }
});

test('every sign-in email sends one info alert that says new or returning and never carries the address', async () => {
  const x = await mailSetup({ mode: 'deliver' }, null);
  try {
    const send = (email: string) => new Client(x.t.base).post('/api/auth/email/start', { email, returnTo: '/', locale: 'en' });
    assert.equal((await send(EMAIL)).status, 200);
    assert.equal((await send(EMAIL)).status, 200); // same person again: still a new user, no account until a sign-in completes
    await x.alerter.flush();
    const a = x.sink.sent.filter((m) => m.key === 'auth.login_email');
    assert.equal(a.length, 2);
    assert.ok(a.every((m) => m.severity === 'info'));
    assert.match(a[0].text, /NEW user/);
    assert.ok(a.every((m) => !m.text.includes(EMAIL) && !/\d{6}/.test(m.text)));
  } finally { await x.done(); }
});

test('no alert for a login email that could not be delivered', async () => {
  const x = await mailSetup({ mode: 'refuse' }, { mode: 'refuse' });
  try {
    assert.equal((await start(x.t.base)).status, 503);
    await x.alerter.flush();
    assert.equal(x.sink.sent.filter((m) => m.key === 'auth.login_email').length, 0);
  } finally { await x.done(); }
});
