import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestApp, signIn, newKey, sleep, Client, type TestApp } from '../helpers.ts';

const bidOn = (c: Client, lot: string, amountGrosz: unknown, idempotencyKey: unknown = newKey()) =>
  c.post('/api/lots/' + lot + '/bids', { amountGrosz, idempotencyKey });
const countBids = (t: TestApp, lot: string, amount?: number) =>
  (t.app.db.prepare(
    'SELECT COUNT(*) AS n FROM bids WHERE lot_id = (SELECT id FROM lots WHERE number = ?)' + (amount === undefined ? '' : ' AND amount_grosz = ' + Number(amount)),
  ).get(lot) as { n: number }).n;
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();

// Per-lot opening prices from the seed fixtures (lots without one use the default).
const seedOpening = new Map<string, number>(
  (JSON.parse(readFileSync(new URL('../../seed/fixtures.json', import.meta.url), 'utf8')).lots as any[])
    .filter((l) => l.opening_price_pln).map((l) => [l.number, Math.round(l.opening_price_pln * 100)]),
);

test('a bid persists and is visible to the bidder and the organizer from fresh requests', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const r = await bidOn(a, '03', 5000);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.accepted, true);
    assert.equal(r.body.replayed, false);
    const lot = (await a.get('/api/lots/03')).body.lot;
    assert.equal(lot.highGrosz, 5000);
    assert.equal(lot.you.lastBidGrosz, 5000);
    assert.equal(lot.you.highest, true);
    assert.equal(lot.bidCount, 1);
    const list = (await a.get('/api/lots')).body.lots.find((l: any) => l.number === '03');
    assert.equal(list.highGrosz, 5000);
    const org = await signIn(t, t.people.organizers[0].email);
    const adm = (await org.get('/api/admin/lots/03')).body;
    assert.equal(adm.lot.highGrosz, 5000);
    assert.equal(adm.lot.highBidder.email, t.people.bidders[0].email);
    assert.equal(adm.bids.length, 1);
    assert.equal(adm.bids[0].amountGrosz, 5000);
    assert.equal(adm.bids[0].email, t.people.bidders[0].email);
    const b = await signIn(t, t.people.bidders[1].email);
    const bl = (await b.get('/api/lots/03')).body.lot;
    assert.equal(bl.highGrosz, 5000);
    assert.equal(bl.you.highest, false);
    assert.equal(bl.you.lastBidGrosz, null);
  } finally { await t.stop(); }
});

test('bid below the opening price is rejected with bid_too_low and minimumGrosz', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const r = await bidOn(a, '01', 4000);
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'bid_too_low');
    assert.equal(r.body.minimumGrosz, 5000);
    assert.equal(countBids(t, '01'), 0);
  } finally { await t.stop(); }
});

test('after a bid, below high+increment is rejected and exactly high+increment is accepted', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const b = await signIn(t, t.people.bidders[1].email);
    assert.equal((await bidOn(a, '01', 5000)).status, 200);
    for (const amount of [5000, 5100, 5900]) {
      const r = await bidOn(b, '01', amount);
      assert.equal(r.status, 409, 'amount ' + amount);
      assert.equal(r.body.error, 'bid_too_low');
      assert.equal(r.body.minimumGrosz, 6000);
    }
    const ok = await bidOn(b, '01', 6000);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.lot.highGrosz, 6000);
    assert.equal(ok.body.lot.you.highest, true);
    assert.equal((await a.get('/api/lots/01')).body.lot.you.highest, false);
    assert.equal(countBids(t, '01'), 2);
  } finally { await t.stop(); }
});

test('non-whole PLN amounts are rejected with whole_pln_only', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    for (const amount of [5050, 5001, 6099]) {
      const r = await bidOn(a, '01', amount);
      assert.equal(r.status, 400, 'amount ' + amount);
      assert.equal(r.body.error, 'whole_pln_only');
    }
    assert.equal(countBids(t, '01'), 0);
  } finally { await t.stop(); }
});

test('non-integer, negative, zero and string amounts are rejected', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    for (const amount of [5000.5, -5000, 0, '5000', null, undefined, true, [5000], 1e300]) {
      const r = await bidOn(a, '01', amount);
      assert.equal(r.status, 400, 'amount ' + JSON.stringify(amount));
      assert.ok(['invalid_amount', 'whole_pln_only', 'bid_too_high'].includes(r.body.error), r.text);
    }
    assert.equal(countBids(t, '01'), 0);
  } finally { await t.stop(); }
});

test('invalid idempotency keys are rejected', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    for (const key of [undefined, '', 'short', 'has spaces in it 1234567890', 12345, 'x'.repeat(65)]) {
      const r = await a.post('/api/lots/01/bids', { amountGrosz: 5000, idempotencyKey: key });
      assert.equal(r.status, 400, 'key ' + JSON.stringify(key));
      assert.equal(r.body.error, 'invalid_idempotency_key');
    }
  } finally { await t.stop(); }
});

test('two bidders sending the same minimum concurrently: exactly one wins per round', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const b = await signIn(t, t.people.bidders[1].email);
    for (let i = 1; i <= 10; i++) {
      const lot = String(i).padStart(2, '0');
      const [x, y] = await Promise.all([bidOn(a, lot, 5000), bidOn(b, lot, 5000)]);
      assert.deepEqual([x.status, y.status].sort(), [200, 409], 'round ' + lot + ': ' + x.text + ' / ' + y.text);
      const loser = x.status === 409 ? x : y;
      assert.equal(loser.body.error, 'bid_too_low');
      assert.equal(countBids(t, lot, 5000), 1, 'one bid row at 5000 for lot ' + lot);
    }
    for (let i = 0; i < 5; i++) {
      const min = (await a.get('/api/lots/11')).body.lot.minimumGrosz;
      const [x, y] = await Promise.all([bidOn(a, '11', min), bidOn(b, '11', min)]);
      assert.deepEqual([x.status, y.status].sort(), [200, 409]);
      assert.equal(countBids(t, '11', min), 1);
    }
    assert.equal(countBids(t, '11'), 5);
  } finally { await t.stop(); }
});

test('retry with the same idempotency key and amount is replayed, one bid row', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const key = newKey();
    const first = await bidOn(a, '01', 5000, key);
    const second = await bidOn(a, '01', 5000, key);
    assert.equal(first.status, 200);
    assert.equal(first.body.replayed, false);
    assert.equal(second.status, 200, second.text);
    assert.equal(second.body.replayed, true);
    assert.equal(second.body.bid.amountGrosz, 5000);
    assert.equal(countBids(t, '01'), 1);
  } finally { await t.stop(); }
});

test('concurrent retries with the same idempotency key produce one bid row and two 200s', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const key = newKey();
    const [x, y] = await Promise.all([bidOn(a, '04', 5000, key), bidOn(a, '04', 5000, key)]);
    assert.equal(x.status, 200, x.text);
    assert.equal(y.status, 200, y.text);
    assert.deepEqual([x.body.replayed, y.body.replayed].sort(), [false, true]);
    assert.equal(countBids(t, '04'), 1);
  } finally { await t.stop(); }
});

test('same idempotency key with a different amount is an idempotency_conflict', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const key = newKey();
    assert.equal((await bidOn(a, '01', 5000, key)).status, 200);
    const r = await bidOn(a, '01', 6000, key);
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'idempotency_conflict');
    assert.equal(countBids(t, '01'), 1);
  } finally { await t.stop(); }
});

test('a new key for the same amount after acceptance is bid_too_low', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    assert.equal((await bidOn(a, '01', 5000)).status, 200);
    const r = await bidOn(a, '01', 5000, newKey());
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'bid_too_low');
    assert.equal(countBids(t, '01'), 1);
  } finally { await t.stop(); }
});

test('bidding on a draft or unknown lot is rejected', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    assert.equal((await bidOn(a, '99', 5000)).status, 409);
    assert.equal((await bidOn(a, '99', 5000)).status, 409);
    assert.equal(countBids(t, '99'), 0);
  } finally { await t.stop(); }
});

test('scheduled cutoff boundary: bids pass before closesAt and get window_closed after', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    const closesAt = isoIn(1500);
    const put = await org.put('/api/admin/window', { closesAt });
    assert.equal(put.status, 200, put.text);
    assert.equal((await bidOn(a, '01', 5000)).status, 200);
    await sleep(Math.max(0, Date.parse(closesAt) - Date.now()) + 300);
    const late = await bidOn(a, '01', 6000);
    assert.equal(late.status, 409);
    assert.equal(late.body.error, 'window_closed');
    const st = (await a.get('/api/auction')).body;
    assert.equal(st.phase, 'closed');
    assert.equal(st.closedReason, 'scheduled');
    assert.equal(countBids(t, '01'), 1);
  } finally { await t.stop(); }
});

test('manual close requires confirm CLOSE, then freezes bidding and further changes', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    assert.equal((await org.post('/api/admin/window/close', {})).status, 400);
    assert.equal((await org.post('/api/admin/window/close', { confirm: 'close' })).status, 400);
    assert.equal((await a.get('/api/auction')).body.phase, 'open');
    const c = await org.post('/api/admin/window/close', { confirm: 'CLOSE' });
    assert.equal(c.status, 200, c.text);
    assert.equal(c.body.phase, 'closed');
    assert.equal(c.body.closedReason, 'manual');
    const st = (await a.get('/api/auction')).body;
    assert.equal(st.phase, 'closed');
    assert.equal(st.closedReason, 'manual');
    const late = await bidOn(a, '01', 5000);
    assert.equal(late.status, 409);
    assert.equal(late.body.error, 'window_closed');
    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE' })).status, 409);
    assert.equal((await org.post('/api/admin/window/resume', {})).status, 409);
    assert.equal((await org.post('/api/admin/window/pause', {})).status, 409);
    assert.equal((await org.put('/api/admin/window', { closesAt: isoIn(3600_000) })).status, 409);
    assert.equal((await a.get('/api/auction')).body.phase, 'closed');
  } finally { await t.stop(); }
});

test('pause is reversible: paused blocks bids, resume allows them again', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    const p = await org.post('/api/admin/window/pause', {});
    assert.equal(p.status, 200, p.text);
    assert.equal(p.body.paused, true);
    assert.equal(p.body.phase, 'paused');
    const blocked = await bidOn(a, '01', 5000);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error, 'window_paused');
    assert.equal((await org.post('/api/admin/window/pause', {})).status, 409);
    const r = await org.post('/api/admin/window/resume', {});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.phase, 'open');
    assert.equal((await bidOn(a, '01', 5000)).status, 200);
    assert.equal(countBids(t, '01'), 1);
  } finally { await t.stop(); }
});

test('before the window opens, bids get window_before_open', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    const put = await org.put('/api/admin/window', { opensAt: isoIn(3600_000) });
    assert.equal(put.status, 200, put.text);
    assert.equal(put.body.phase, 'before_open');
    const r = await bidOn(a, '01', 5000);
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'window_before_open');
    assert.equal(countBids(t, '01'), 0);
  } finally { await t.stop(); }
});

const hasBom = (s: string) => s.charCodeAt(0) === 0xfeff;
function parseCsv(text: string): string[][] {
  const src = hasBom(text) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

test('handoff amount is identical in participant view, admin handoff and CSV after close, and survives lineup changes', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const b = await signIn(t, t.people.bidders[1].email);
    const org = await signIn(t, t.people.organizers[0].email);
    assert.equal((await bidOn(a, '01', 7000)).status, 200);
    assert.equal((await bidOn(a, '03', 5000)).status, 200);
    assert.equal((await bidOn(b, '03', 6000)).status, 200);
    assert.equal((await bidOn(b, '02', 5000)).status, 200);
    assert.equal((await bidOn(a, '02', 9000)).status, 200);
    const expected = new Map<string, number>([['01', 7000], ['02', 9000], ['03', 6000]]);

    const closed = await org.post('/api/admin/window/close', { confirm: 'CLOSE' });
    assert.equal(closed.status, 200, closed.text);

    const check = async (label: string) => {
      const part = (await a.get('/api/lots')).body.lots as any[];
      const adm = (await org.get('/api/admin/handoff')).body.lots as any[];
      const csvRes = await org.get('/api/admin/exports/handoff.csv');
      assert.equal(csvRes.status, 200);
      assert.ok(String(csvRes.headers.get('content-type')).startsWith('text/csv'));
      // Client decodes text and drops the BOM, so check the raw bytes separately.
      const raw = new Uint8Array(await (await fetch(t.base + '/api/admin/exports/handoff.csv', {
        headers: { cookie: [...org.jar].map(([k, v]) => k + '=' + encodeURIComponent(v)).join('; ') },
      })).arrayBuffer());
      assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM');
      const rows = parseCsv(csvRes.text);
      const hi = rows.findIndex((r) => r[0] === 'Nr' && r.includes('Kwota startowa PLN'));
      assert.ok(hi >= 0, label + ': header row found');
      const col = rows[hi].indexOf('Kwota startowa PLN');
      const csvAmount = new Map(rows.slice(hi + 1).filter((r) => r.length > col && r[0]).map((r) => [r[0], r[col]]));
      assert.equal(part.length, 17);
      assert.equal(adm.length, 17);
      assert.equal(csvAmount.size, 17, label + ': 17 csv rows');
      for (const l of part) {
        const want = expected.get(l.number) ?? seedOpening.get(l.number) ?? 5000;
        assert.equal(l.handoffGrosz, want, label + ' participant lot ' + l.number);
        const al = adm.find((x) => x.number === l.number);
        assert.equal(al.handoff.amountGrosz, want, label + ' admin lot ' + l.number);
        assert.equal(al.handoff.source, expected.has(l.number) ? 'online' : 'opening');
        assert.equal(al.handoff.frozen, true);
        assert.equal(csvAmount.get(l.number), (want / 100).toFixed(2), label + ' csv lot ' + l.number);
      }
      assert.equal(csvAmount.get('01'), '70.00');
    };
    await check('after close');
    const lineup = await org.put('/api/admin/lineup', { stage: ['05', '02'] });
    assert.equal(lineup.status, 200, lineup.text);
    await check('after lineup change');
  } finally { await t.stop(); }
});

test('the auction object advertises the maximum bid on the list and the lot endpoints', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    assert.equal((await a.get('/api/lots')).body.auction.maxBidGrosz, 10000000);
    assert.equal((await a.get('/api/lots/03')).body.auction.maxBidGrosz, 10000000);
  } finally { await t.stop(); }
});
