import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn, newKey } from '../helpers.ts';

test('audit trail covers publishing, window changes, bids, results, corrections, verification, handover and roles', async () => {
  const t = await startTestApp();
  try {
    const seedMax = (t.app.db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM audit_log').get() as { m: number }).m;
    const org = await signIn(t, t.people.organizers[0].email);
    const a = await signIn(t, t.people.bidders[0].email);
    const lot99 = (await org.get('/api/admin/lots/99')).body.lot;
    await org.post('/api/admin/lots/99/status', { status: 'confirmed', version: lot99.version });
    const l2 = (await org.get('/api/admin/lots/02')).body.lot;
    await org.patch('/api/admin/lots/02', { version: l2.version, title_en: 'Beginner calligraphy' });
    await org.put('/api/admin/window', { closesAt: new Date(Date.now() + 3600_000).toISOString() });
    await org.post('/api/admin/window/pause');
    await org.post('/api/admin/window/resume');
    await a.post('/api/lots/02/bids', { amountGrosz: 5000, idempotencyKey: newKey() });
    await org.put('/api/admin/lineup', { stage: ['02'] });
    await org.post('/api/admin/window/close', { confirm: 'CLOSE' });
    await org.req('PUT', '/api/admin/results/02', { outcome: 'sold', winnerEmail: t.people.bidders[1].email, pledgePln: 60, source: 'stage', participants: [{ email: t.people.bidders[2].email }] });
    await org.req('PUT', '/api/admin/results/02', { outcome: 'sold', winnerEmail: t.people.bidders[1].email, pledgePln: 65, source: 'stage', note: 'MC typo', version: 1 });
    await org.post('/api/admin/settlements/02/verify', { evidence: 'TEST-1' });
    await org.post('/api/admin/settlements/02/unverify', { reason: 'wrong receipt' });
    await org.post('/api/admin/settlements/02/verify', { evidence: 'TEST-2' });
    await org.post('/api/admin/settlements/02/handover', { kind: 'service_intro' });
    await org.post('/api/admin/projector', { number: '02' });
    const users = (await org.get('/api/admin/users')).body.users;
    const b3 = users.find((u: { email: string }) => u.email === t.people.bidders[3].email);
    await org.post('/api/admin/users/' + b3.id + '/roles', { role: 'organizer', grant: true });
    await org.get('/api/admin/exports/people.csv');

    const rows = t.app.db.prepare('SELECT action, actor_user_id, at FROM audit_log WHERE id > ?').all(seedMax) as { action: string; actor_user_id: number | null; at: string }[];
    const actions = new Set(rows.map((r) => r.action));
    for (const want of ['auth.email_requested', 'auth.code_confirmed', 'lot.status_changed', 'lot.updated', 'window.schedule_changed', 'window.paused', 'window.resumed',
      'bid.accepted', 'lineup.changed', 'window.closed', 'result.recorded', 'participation.recorded', 'result.corrected', 'settlement.verified',
      'settlement.unverified', 'settlement.handed_over', 'projector.shown', 'role.granted', 'export.people']) {
      assert.ok(actions.has(want), 'missing audit action ' + want);
    }
    const orgId = (await org.refreshMe()).user.id;
    for (const r of rows.filter((x) => /^(lot|window\.(paused|resumed|schedule)|result|settlement|lineup|role)/.test(x.action))) {
      assert.equal(r.actor_user_id, orgId, r.action + ' must record the organizer as actor');
      assert.ok(!Number.isNaN(Date.parse(r.at)));
    }
    const upd = t.app.db.prepare("SELECT data FROM audit_log WHERE action = 'lot.updated'").get() as { data: string };
    assert.equal(JSON.parse(upd.data).before.title_en, l2.title_en);
  } finally { await t.stop(); }
});
