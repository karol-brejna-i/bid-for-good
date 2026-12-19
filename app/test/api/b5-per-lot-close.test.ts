// Per-lot close: canteen lots (stage, paper) close online at canteenClosesAt; online-only lots at closesAt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn, newKey, sleep, Client, type TestApp } from '../helpers.ts';

const bidOn = (c: Client, lot: string, amountGrosz: number, idempotencyKey: string = newKey()) =>
  c.post('/api/lots/' + lot + '/bids', { amountGrosz, idempotencyKey });
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();
const setChannel = (org: Client, numbers: string[], channel: 'online' | 'canteen') => org.post('/api/admin/lots/channel', { numbers, channel });

async function setup(t: TestApp) {
  const a = await signIn(t, t.people.bidders[0].email);
  const b = await signIn(t, t.people.bidders[1].email);
  const org = await signIn(t, t.people.organizers[0].email);
  // 12 and 13 become online-only; the rest stay in the canteen (seed default for rehearsals).
  const ch = await setChannel(org, ['12', '13'], 'online');
  assert.equal(ch.status, 200, ch.text);
  return { a, b, org };
}

test('modes: seed lots are canteen, new lots default to online-only, the API exposes three modes', async () => {
  const t = await startTestApp();
  try {
    const { a, org } = await setup(t);
    const lots = (await org.get('/api/admin/lots')).body.lots as any[];
    assert.equal(lots.find((l) => l.number === '02').mode, 'stage');
    assert.equal(lots.find((l) => l.number === '01').mode, 'paper');
    assert.equal(lots.find((l) => l.number === '12').mode, 'online');
    const created = await org.post('/api/admin/lots', { number: '50', category: 'item', title_pl: 'Nowy fant' });
    assert.equal(created.status, 200, created.text);
    assert.equal(created.body.lot.mode, 'online');
    const part = (await a.get('/api/lots')).body;
    const p12 = part.lots.find((l: any) => l.number === '12');
    const p01 = part.lots.find((l: any) => l.number === '01');
    assert.equal(p12.mode, 'online');
    assert.equal(p01.mode, 'paper');
    assert.equal(p12.closesAt, part.auction.closesAt);
    assert.equal(p01.closesAt, part.auction.canteenClosesAt);
    assert.ok(part.auction.canteenClosesAt <= part.auction.closesAt);
  } finally { await t.stop(); }
});

test('schedule validation: opens < canteen close <= online close', async () => {
  const t = await startTestApp();
  try {
    const { org } = await setup(t);
    const w = (await org.get('/api/admin/window')).body;
    const after = await org.put('/api/admin/window', { canteenClosesAt: new Date(Date.parse(w.closesAt) + 60_000).toISOString() });
    assert.equal(after.status, 400); assert.equal(after.body.error, 'canteen_close_after_online_close');
    const before = await org.put('/api/admin/window', { canteenClosesAt: new Date(Date.parse(w.opensAt) - 60_000).toISOString() });
    assert.equal(before.status, 400); assert.equal(before.body.error, 'closes_before_opens');
    const ok = await org.put('/api/admin/window', { canteenClosesAt: isoIn(3600_000), closesAt: isoIn(7200_000) });
    assert.equal(ok.status, 200, ok.text);
    // Moving only the online close earlier than the canteen close pulls the canteen close along.
    const pulled = await org.put('/api/admin/window', { closesAt: isoIn(1800_000) });
    assert.equal(pulled.status, 200, pulled.text);
    assert.equal(pulled.body.canteenClosesAt, pulled.body.closesAt);
  } finally { await t.stop(); }
});

test('scheduled canteen close: canteen lots refuse bids and freeze; online-only lots keep going', async () => {
  const t = await startTestApp();
  try {
    const { a, b, org } = await setup(t);
    assert.equal((await bidOn(a, '01', 7000)).status, 200);
    assert.equal((await bidOn(a, '12', 6000)).status, 200);
    const canteenClosesAt = isoIn(1200);
    assert.equal((await org.put('/api/admin/window', { canteenClosesAt })).status, 200);
    assert.equal((await bidOn(b, '01', 8000)).status, 200, 'before the canteen cutoff');
    await sleep(Math.max(0, Date.parse(canteenClosesAt) - Date.now()) + 300);

    const late = await bidOn(a, '01', 9000);
    assert.equal(late.status, 409); assert.equal(late.body.error, 'window_closed');
    const online = await bidOn(b, '12', 7000);
    assert.equal(online.status, 200, online.text);

    const w = (await org.get('/api/admin/window')).body;
    assert.equal(w.canteenPhase, 'closed');
    assert.equal(w.phase, 'open');
    assert.equal(w.canteenClosedAt, new Date(canteenClosesAt).toISOString());
    assert.equal(w.canteenClosedReason, 'scheduled');

    const adm = (await org.get('/api/admin/lots')).body.lots as any[];
    const l01 = adm.find((l) => l.number === '01');
    const l12 = adm.find((l) => l.number === '12');
    assert.equal(l01.handoff.frozen, true); assert.equal(l01.handoff.amountGrosz, 8000);
    assert.equal(l12.handoff.frozen, false);

    const part = (await a.get('/api/lots')).body.lots as any[];
    assert.equal(part.find((l) => l.number === '01').biddable, false);
    assert.equal(part.find((l) => l.number === '01').handoffGrosz, 8000);
    assert.equal(part.find((l) => l.number === '12').biddable, true);
    assert.equal(part.find((l) => l.number === '12').handoffGrosz, null);

    const audit = t.app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'window.canteen_closed'").get() as { n: number };
    assert.equal(audit.n, 1);
  } finally { await t.stop(); }
});

test('manual close has a scope: canteen first, then all; repeats are refused', async () => {
  const t = await startTestApp();
  try {
    const { a, org } = await setup(t);
    assert.equal((await bidOn(a, '13', 5500)).status, 200);
    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'bogus' })).status, 400);
    const c1 = await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'canteen' });
    assert.equal(c1.status, 200, c1.text);
    assert.equal(c1.body.canteenPhase, 'closed'); assert.equal(c1.body.phase, 'open'); assert.equal(c1.body.canteenClosedReason, 'manual');
    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'canteen' })).status, 409);
    assert.equal((await bidOn(a, '01', 9000)).body.error, 'window_closed');
    assert.equal((await bidOn(a, '13', 6500)).status, 200);
    const c2 = await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'all' });
    assert.equal(c2.status, 200, c2.text);
    assert.equal(c2.body.phase, 'closed');
    assert.equal((await bidOn(a, '13', 9000)).body.error, 'window_closed');
    const l13 = ((await org.get('/api/admin/lots')).body.lots as any[]).find((l) => l.number === '13');
    assert.equal(l13.handoff.frozen, true); assert.equal(l13.handoff.amountGrosz, 6500);
    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'all' })).status, 409);
  } finally { await t.stop(); }
});

test('closing all at once (no scope, as before) also closes the canteen', async () => {
  const t = await startTestApp();
  try {
    const { org } = await setup(t);
    const c = await org.post('/api/admin/window/close', { confirm: 'CLOSE' });
    assert.equal(c.status, 200, c.text);
    assert.equal(c.body.phase, 'closed'); assert.equal(c.body.canteenPhase, 'closed');
    assert.ok(c.body.canteenClosedAt);
  } finally { await t.stop(); }
});

test('mode changes: free before the canteen close; closed lots are locked; online cannot join the canteen after its close', async () => {
  const t = await startTestApp();
  try {
    const { org } = await setup(t);
    assert.equal((await setChannel(org, ['11'], 'online')).status, 200);
    assert.equal((await setChannel(org, ['11'], 'canteen')).status, 200);
    assert.equal((await setChannel(org, ['99'], 'canteen')).status, 200, 'drafts may be moved too');
    const bad = await setChannel(org, ['01'], 'bogus' as any);
    assert.equal(bad.status, 400);
    // A lot on stage that becomes online-only leaves the lineup.
    assert.equal((await setChannel(org, ['02'], 'online')).status, 200);
    const l02 = ((await org.get('/api/admin/lots')).body.lots as any[]).find((l) => l.number === '02');
    assert.equal(l02.mode, 'online'); assert.equal(l02.stageOrder, null);
    assert.equal((await setChannel(org, ['02'], 'canteen')).status, 200);

    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'canteen' })).status, 200);
    const toCanteen = await setChannel(org, ['12'], 'canteen');
    assert.equal(toCanteen.status, 409); assert.equal(toCanteen.body.error, 'canteen_closed');
    const fromCanteen = await setChannel(org, ['01'], 'online');
    assert.equal(fromCanteen.status, 409); assert.equal(fromCanteen.body.error, 'lot_closed');
    // All-or-nothing: one refused lot means none change.
    const mixed = await setChannel(org, ['11', '12'], 'online');
    assert.equal(mixed.status, 409);
    const l11 = ((await org.get('/api/admin/lots')).body.lots as any[]).find((l) => l.number === '11');
    assert.equal(l11.mode, 'paper');
    // Stage and paper reassignment after the canteen close keeps working and keeps the amounts.
    const lineup = await org.put('/api/admin/lineup', { stage: ['05', '02'] });
    assert.equal(lineup.status, 200, lineup.text);
  } finally { await t.stop(); }
});

test('lineup, projector, print, handoff list and CSV cover canteen lots only', async () => {
  const t = await startTestApp();
  try {
    const { org } = await setup(t);
    const lineup = await org.put('/api/admin/lineup', { stage: ['05', '12'] });
    assert.equal(lineup.status, 409); assert.equal(lineup.body.error, 'lot_online_only');
    const proj = await org.post('/api/admin/projector', { number: '12' });
    assert.equal(proj.status, 409); assert.equal(proj.body.error, 'lot_online_only');
    const handoff = (await org.get('/api/admin/handoff')).body.lots as any[];
    assert.equal(handoff.length, 15);
    assert.ok(!handoff.some((l) => ['12', '13'].includes(l.number)));
    const csvText = (await org.get('/api/admin/exports/handoff.csv')).text;
    assert.ok(!/^"?12"?,/m.test(csvText) && !/^"?13"?,/m.test(csvText), 'no online-only rows in the canteen CSV');
    const print = (await org.get('/api/admin/print')).body.lots as any[];
    assert.equal(print.length, 17, 'print data covers every confirmed lot, online-only ones included');
    assert.deepEqual(print.filter((l) => l.mode === 'online').map((l) => l.number).sort(), ['12', '13']);
  } finally { await t.stop(); }
});

test('results follow the lot close; bulk "record online winners" uses the online leader', async () => {
  const t = await startTestApp();
  try {
    const { a, b, org } = await setup(t);
    assert.equal((await bidOn(a, '12', 6000)).status, 200);
    assert.equal((await bidOn(b, '12', 8000)).status, 200);
    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'canteen' })).status, 200);
    const canteenResult = await org.req('PUT', '/api/admin/results/01', { outcome: 'unsold' });
    assert.equal(canteenResult.status, 200, canteenResult.text);
    const tooEarly = await org.req('PUT', '/api/admin/results/12', { outcome: 'unsold' });
    assert.equal(tooEarly.status, 409); assert.equal(tooEarly.body.error, 'window_not_closed');
    const bulkEarly = await org.post('/api/admin/results/online-winners', {});
    assert.equal(bulkEarly.status, 200);
    assert.deepEqual(bulkEarly.body.recorded, []);

    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'all' })).status, 200);
    const bulk = await org.post('/api/admin/results/online-winners', {});
    assert.equal(bulk.status, 200, bulk.text);
    assert.deepEqual(bulk.body.recorded, ['12']);
    assert.deepEqual(bulk.body.noBids, ['13']);
    const r12 = (await org.get('/api/admin/results/12')).body.lot;
    assert.equal(r12.result.outcome, 'sold');
    assert.equal(r12.result.source, 'online');
    assert.equal(r12.result.pledgeGrosz, 8000);
    assert.equal(r12.result.winner.email, t.people.bidders[1].email);
    // Repeating is a no-op.
    const again = await org.post('/api/admin/results/online-winners', {});
    assert.deepEqual(again.body.recorded, []);
    const n = (t.app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'results.online_winners_recorded'").get() as { n: number }).n;
    assert.equal(n, 1, 'audited only when something was recorded');
  } finally { await t.stop(); }
});

test('concurrent bids on an online-only lot after the canteen close: exactly one wins at the minimum', async () => {
  const t = await startTestApp();
  try {
    const { a, b, org } = await setup(t);
    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE', scope: 'canteen' })).status, 200);
    const min = ((await a.get('/api/lots/13')).body.lot.minimumGrosz) as number;
    const [r1, r2] = await Promise.all([bidOn(a, '13', min), bidOn(b, '13', min)]);
    const codes = [r1.status, r2.status].sort();
    assert.deepEqual(codes, [200, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    assert.equal(loser.body.error, 'bid_too_low');
  } finally { await t.stop(); }
});
