import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn, newKey, type TestApp, type Client } from '../helpers.ts';

async function closedAuction(t: TestApp) {
  const a = await signIn(t, t.people.bidders[0].email);
  const b = await signIn(t, t.people.bidders[1].email);
  const org = await signIn(t, t.people.organizers[0].email);
  assert.equal((await a.post('/api/lots/02/bids', { amountGrosz: 6000, idempotencyKey: newKey() })).status, 200);
  assert.equal((await b.post('/api/lots/02/bids', { amountGrosz: 7000, idempotencyKey: newKey() })).status, 200);
  assert.equal((await a.post('/api/lots/03/bids', { amountGrosz: 5000, idempotencyKey: newKey() })).status, 200);
  assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE' })).status, 200);
  return { a, b, org };
}
const put = (c: Client, n: string, body: unknown) => c.req('PUT', '/api/admin/results/' + n, body);

test('results need a closed window; pledge must reach the handoff amount', async () => {
  const t = await startTestApp();
  try {
    const org = await signIn(t, t.people.organizers[0].email);
    const early = await put(org, '02', { outcome: 'unsold' });
    assert.equal(early.status, 409); assert.equal(early.body.error, 'window_not_closed');
    const { a, b } = await closedAuction(t).then((x) => x);
    void a; void b;
    const org2 = await signIn(t, t.people.organizers[1].email);
    const low = await put(org2, '02', { outcome: 'sold', winnerEmail: t.people.bidders[2].email, pledgePln: 60, source: 'stage' });
    assert.equal(low.status, 409); assert.equal(low.body.error, 'pledge_below_start'); assert.equal(low.body.minimumGrosz, 7000);
    const bad = await put(org2, '02', { outcome: 'sold', winnerEmail: 'someone@example.com.evil', pledgePln: 90, source: 'stage' });
    assert.equal(bad.status, 400); assert.equal(bad.body.error, 'person_email_not_allowed');
    const online = await put(org2, '02', { outcome: 'sold', winnerEmail: t.people.bidders[0].email, pledgePln: 70, source: 'online' });
    assert.equal(online.body.error, 'online_winner_mismatch');
  } finally { await t.stop(); }
});

test('stage result with a non-winning bidder; winner sees pledge and Benevity; others do not; verify before handover', async () => {
  const t = await startTestApp();
  try {
    const { a, b, org } = await closedAuction(t);
    const rec = await put(org, '02', { outcome: 'sold', winnerEmail: t.people.bidders[2].email, winnerName: 'Joanna Fikcyjna', pledgePln: 120, source: 'stage', participants: [{ email: t.people.bidders[3].email }, { email: 'nowa.osoba.test@example.com', name: 'Zażółć Gęślą' }] });
    assert.equal(rec.status, 200, rec.text);
    assert.equal(rec.body.lot.participants.length, 3);
    assert.equal(rec.body.lot.settlement.status, 'pending');
    // Identical retry: no duplicate participation, no version bump.
    const again = await put(org, '02', { outcome: 'sold', winnerEmail: t.people.bidders[2].email, pledgePln: 120, source: 'stage', participants: [{ email: t.people.bidders[3].email }] });
    assert.equal(again.status, 200); assert.equal(again.body.lot.result.version, 1); assert.equal(again.body.lot.participants.length, 3);

    const winner = await signIn(t, t.people.bidders[2].email);
    const aw = await winner.get('/api/me/awards');
    assert.equal(aw.body.awards.length, 1);
    assert.equal(aw.body.awards[0].pledgeGrosz, 12000);
    assert.equal(aw.body.charity.benevityUrl, 'https://example.org/donate');
    assert.ok(!JSON.stringify(aw.body).includes('evidence'));
    // Another employee cannot see this award, and there is no per-id award endpoint for participants.
    assert.equal((await a.get('/api/me/awards')).body.awards.length, 0);
    assert.equal((await b.get('/api/admin/results/02')).status, 403);
    assert.equal((await b.post('/api/admin/settlements/02/verify', { evidence: 'x' })).status, 403);

    const early = await org.post('/api/admin/settlements/02/handover', { kind: 'physical' });
    assert.equal(early.status, 409); assert.equal(early.body.error, 'payment_not_verified');
    assert.equal((await org.post('/api/admin/settlements/02/verify', { evidence: '' })).body.error, 'evidence_required');
    const v = await org.post('/api/admin/settlements/02/verify', { evidence: 'Benevity receipt TEST-0001' });
    assert.equal(v.body.lot.settlement.status, 'verified');
    // Correction is blocked once verified.
    const corr = await put(org, '02', { outcome: 'sold', winnerEmail: t.people.bidders[3].email, pledgePln: 130, source: 'stage', note: 'fix', version: 1 });
    assert.equal(corr.body.error, 'settlement_in_progress');
    const intro = await org.get('/api/admin/settlements/02/introduction');
    assert.match(intro.body.text, /Zwycięzca: Joanna Fikcyjna/);
    const h = await org.post('/api/admin/settlements/02/handover', { kind: 'service_intro', note: 'Intro sent' });
    assert.equal(h.body.lot.settlement.status, 'handed_over');
    const aw2 = await winner.get('/api/me/awards');
    assert.equal(aw2.body.awards[0].settlement.status, 'handed_over');

    const sum = await org.get('/api/admin/reports/summary');
    assert.equal(sum.body.totals.soldLots, 1);
    assert.equal(sum.body.totals.pledgedGrosz, 12000);
    assert.equal(sum.body.totals.verifiedGrosz, 12000);
    assert.equal(sum.body.totals.uniqueParticipants, 5);
  } finally { await t.stop(); }
});

test('corrections need version and note; online source keeps the unbeaten bid; unsold clears a pending pledge', async () => {
  const t = await startTestApp();
  try {
    const { org } = await closedAuction(t);
    const ok = await put(org, '02', { outcome: 'sold', winnerEmail: t.people.bidders[1].email, pledgePln: 70, source: 'online' });
    assert.equal(ok.status, 200, ok.text);
    const noNote = await put(org, '02', { outcome: 'unsold', version: 1 });
    assert.equal(noNote.body.error, 'correction_note_required');
    const stale = await put(org, '02', { outcome: 'unsold', version: 7, note: 'x' });
    assert.equal(stale.body.error, 'stale_version');
    const un = await put(org, '02', { outcome: 'unsold', version: 1, note: 'Winner withdrew' });
    assert.equal(un.status, 200); assert.equal(un.body.lot.settlement, null); assert.equal(un.body.lot.result.version, 2);
    const audit = await org.get('/api/admin/audit?entity=lot&id=02');
    assert.ok(audit.body.entries.some((e: { action: string }) => e.action === 'result.corrected'));
    // Paper reconciliation: a different starting amount needs a note.
    const rec = await put(org, '03', { outcome: 'sold', winnerEmail: t.people.bidders[3].email, pledgePln: 80, source: 'paper', startPlnUsed: 40 });
    assert.equal(rec.body.error, 'reconciliation_note_required');
    const rec2 = await put(org, '03', { outcome: 'sold', winnerEmail: t.people.bidders[3].email, pledgePln: 80, source: 'paper', startPlnUsed: 40, reconciliationNote: 'Sheet printed before the close' });
    assert.equal(rec2.status, 200, rec2.text);
  } finally { await t.stop(); }
});

test('people CSV: one row per person with all roles, UTF-8 BOM, Polish characters', async () => {
  const t = await startTestApp();
  try {
    const { org } = await closedAuction(t);
    // Bidder 0 bid online on 02 and 03, and also bids in person on 02 -> one row, two roles.
    await put(org, '02', { outcome: 'sold', winnerEmail: t.people.bidders[1].email, pledgePln: 100, source: 'stage', participants: [{ email: t.people.bidders[0].email }] });
    const res = await fetch(t.base + '/api/admin/exports/people.csv', { headers: { cookie: [...org.jar].map(([k, v]) => k + '=' + v).join('; ') } });
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = buf.toString('utf8').slice(1);
    const lines = text.trim().split('\r\n');
    const rowsFor = (email: string) => lines.filter((l) => l.includes(email));
    assert.equal(rowsFor(t.people.bidders[0].email).length, 1);
    assert.match(rowsFor(t.people.bidders[0].email)[0], /Licytujący online; Licytujący na miejscu/);
    assert.match(rowsFor(t.people.bidders[1].email)[0], /Zwycięzca/);
    assert.match(text, /Marek Przykładowy/);
    assert.match(text, /Darczyńca Testowy/);
    assert.equal(rowsFor(t.people.organizers[0].email).length, 1);
  } finally { await t.stop(); }
});

test('projector: organizer selects a lot; payload is public-only; ETag allows cheap polling', async () => {
  const t = await startTestApp();
  try {
    const org = await signIn(t, t.people.organizers[0].email);
    const viewer = await signIn(t, t.people.bidders[0].email);
    assert.equal((await viewer.post('/api/admin/projector', { number: '02' })).status, 403);
    assert.equal((await org.post('/api/admin/projector', { number: '99' })).body.error, 'lot_not_confirmed');
    assert.equal((await org.post('/api/admin/projector', { number: '02' })).status, 200);
    const p = await viewer.get('/api/projector');
    assert.equal(p.body.lot.number, '02');
    assert.ok(!/donor_|"email"|@/i.test(JSON.stringify(p.body.lot)), JSON.stringify(p.body.lot));
    const etag = p.headers.get('etag')!;
    const again = await viewer.req('GET', '/api/projector', undefined, { 'if-none-match': etag });
    assert.equal(again.status, 304);
  } finally { await t.stop(); }
});

test('owners: at least two must remain; participants cannot manage roles', async () => {
  const t = await startTestApp();
  try {
    const org = await signIn(t, t.people.organizers[0].email);
    const bidder = await signIn(t, t.people.bidders[0].email);
    assert.equal((await bidder.get('/api/admin/users')).status, 403);
    const users = (await org.get('/api/admin/users')).body.users;
    const o2 = users.find((u: { email: string }) => u.email === t.people.organizers[1].email);
    const rev = await org.post('/api/admin/users/' + o2.id + '/roles', { role: 'owner', grant: false });
    assert.equal(rev.body.error, 'at_least_two_owners');
    const b0 = users.find((u: { email: string }) => u.email === t.people.bidders[0].email);
    assert.deepEqual((await org.post('/api/admin/users/' + b0.id + '/roles', { role: 'organizer', grant: true })).body.user.roles, ['organizer']);
    await bidder.refreshMe();
    assert.equal((await bidder.get('/api/admin/lots')).status, 200);
  } finally { await t.stop(); }
});
