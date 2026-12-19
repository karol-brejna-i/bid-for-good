import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn, Client } from '../helpers.ts';

test('organizer Logins report lists every sign-in email with new/returning and status; others are refused', async () => {
  const t = await startTestApp();
  try {
    const org = await signIn(t, t.people.organizers[0].email);
    const bidder = t.people.bidders[0].email;
    await signIn(t, bidder); // seeded account: returning, signed in by code
    const fresh = 'fresh.person@' + t.cfg.allowedEmailDomain;
    assert.equal((await new Client(t.base).post('/api/auth/email/start', { email: fresh, returnTo: '/', locale: 'en' })).status, 200); // no account yet, not completed

    const r = await org.get('/api/admin/logins');
    assert.equal(r.status, 200);
    const rows = r.body.logins as { at: string; email: string; name: string; newUser: boolean | null; status: string; method: string | null; provider: string | null }[];
    assert.equal(rows.length, 3);
    assert.equal(rows[0].email, fresh); // newest first
    assert.deepEqual([rows[0].newUser, rows[0].status, rows[0].method], [true, 'pending', null]);
    const b = rows.find((x) => x.email === bidder)!;
    assert.deepEqual([b.newUser, b.status, b.method, b.provider], [false, 'signed_in', 'code', 'outbox']);
    assert.ok(b.name);

    assert.equal((await new Client(t.base).get('/api/admin/logins')).status, 401);
    const p = await signIn(t, t.people.bidders[1].email);
    assert.equal((await p.get('/api/admin/logins')).status, 403);
  } finally { await t.stop(); }
});
