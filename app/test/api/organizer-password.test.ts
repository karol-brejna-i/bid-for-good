import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, Client } from '../helpers.ts';

const PW = 'organizer-shortcut-pw';

test('organizer password: off by default', async () => {
  const t = await startTestApp();
  try {
    const c = new Client(t.base);
    assert.equal((await c.get('/api/config/public')).body.providers.password, false);
    const r = await c.post('/api/auth/password', { email: t.people.organizers[0].email, password: '' });
    assert.equal(r.status, 404);
  } finally { await t.stop(); }
});

test('organizer password: signs in organizers only, with the right password', async () => {
  const t = await startTestApp({ ORGANIZER_PASSWORD: PW });
  try {
    const c = new Client(t.base);
    assert.equal((await c.get('/api/config/public')).body.providers.password, true);
    assert.equal((await c.post('/api/auth/password', { email: t.people.organizers[0].email, password: 'nope' })).status, 401);
    assert.equal((await c.post('/api/auth/password', { email: t.people.bidders[0].email, password: PW })).status, 401);
    assert.equal((await c.post('/api/auth/password', { email: 'stranger@example.com', password: PW })).status, 401);
    const ok = await c.post('/api/auth/password', { email: t.people.organizers[0].email.toUpperCase(), password: PW, returnTo: '/#lot/01' });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.returnTo, '/#lot/01');
    const me = await c.refreshMe();
    assert.equal(me.signedIn, true);
    assert.ok(me.roles.includes('organizer'));
    assert.equal((await c.post('/api/auth/logout')).status, 200);
    assert.equal((await c.refreshMe()).signedIn, false);
  } finally { await t.stop(); }
});
