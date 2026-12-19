import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn } from '../helpers.ts';

test('contacts: owner picks organizers, signed-in users see them, audit is written', async () => {
  const t = await startTestApp();
  try {
    const anon = (await fetch(t.base + '/api/contacts')).status;
    assert.equal(anon, 401);
    const bidder = await signIn(t, t.people.bidders[0].email);
    assert.deepEqual((await bidder.get('/api/contacts')).body.contacts, []);

    const owner = await signIn(t, t.people.organizers[0].email);
    await owner.refreshMe();
    const users = () => owner.get('/api/admin/users').then((r) => r.body.users as { id: number; email: string; name: string; contact: boolean }[]);
    const find = async (email: string) => (await users()).find((u) => u.email === email)!;
    const org = await find(t.people.organizers[0].email);
    assert.equal(org.contact, false);

    assert.equal((await owner.post('/api/admin/users/' + org.id + '/contact', { contact: 'yes' })).status, 400);
    assert.equal((await owner.post('/api/admin/users/99999/contact', { contact: true })).body.error, 'user_not_found');
    const b = await find(t.people.bidders[1].email);
    const bad = await owner.post('/api/admin/users/' + b.id + '/contact', { contact: true });
    assert.equal(bad.status, 409);
    assert.equal(bad.body.error, 'not_organizer');

    const ok = await owner.post('/api/admin/users/' + org.id + '/contact', { contact: true });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.body.user, { id: org.id, contact: true });
    assert.deepEqual((await bidder.get('/api/contacts')).body.contacts, [{ name: org.name, email: org.email }]);
    assert.equal((await find(org.email)).contact, true);
    const a = t.app.db.prepare("SELECT actor_user_id, data FROM audit_log WHERE action = 'user.contact' AND entity_id = ?").get(String(org.id)) as { actor_user_id: number; data: string };
    assert.equal(a.actor_user_id, org.id);
    assert.equal(JSON.parse(a.data).contact, true);

    // A plain organizer (not owner) cannot change contacts.
    await owner.post('/api/admin/users/' + b.id + '/roles', { role: 'organizer', grant: true });
    const plain = await signIn(t, t.people.bidders[1].email);
    assert.equal((await plain.post('/api/admin/users/' + org.id + '/contact', { contact: false })).status, 403);

    // Revoking the organizer role hides the contact; unsetting removes it.
    assert.equal((await owner.post('/api/admin/users/' + b.id + '/contact', { contact: true })).status, 200);
    assert.equal((await bidder.get('/api/contacts')).body.contacts.length, 2);
    await owner.post('/api/admin/users/' + b.id + '/roles', { role: 'organizer', grant: false });
    assert.deepEqual((await bidder.get('/api/contacts')).body.contacts.map((c: { email: string }) => c.email), [org.email]);
    assert.equal((await owner.post('/api/admin/users/' + org.id + '/contact', { contact: false })).status, 200);
    assert.deepEqual((await bidder.get('/api/contacts')).body.contacts, []);
  } finally { await t.stop(); }
});
