import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, latestMail, signIn, Client, type TestApp } from '../helpers.ts';

const start = (c: Client, email: unknown, returnTo?: string) => c.post('/api/auth/email/start', { email, returnTo });
const expireRequests = (t: TestApp) =>
  t.app.db.prepare('UPDATE login_requests SET expires_at = ?').run(new Date(Date.now() - 60_000).toISOString());
const wrongCode = (real: string) => (real === '000000' ? '111111' : '000000');

test('allowed addresses are accepted and normalized', async () => {
  const t = await startTestApp();
  try {
    for (const [input, normalized] of [['x@example.com', 'x@example.com'], ['X.Y@EXAMPLE.COM', 'x.y@example.com'], ['a@example.com ', 'a@example.com'], [' b@Example.Com', 'b@example.com']]) {
      const c = new Client(t.base);
      const r = await start(c, input);
      assert.equal(r.status, 200, input + ': ' + r.text);
      assert.equal(r.body.started, true);
      const mail = await latestMail(t.base, normalized);
      assert.match(mail.code, /^\d{6}$/);
    }
  } finally { await t.stop(); }
});

test('look-alike and malformed addresses are rejected', async () => {
  const t = await startTestApp();
  try {
    const cyrillic = 'a@' + String.fromCodePoint(0x0456) + 'ntel.com';
    const bad: unknown[] = [
      'a@example.com.evil', 'a@sub.example.com', 'a@example.co', 'a@xexample.com', 'a@example.com.', 'a@example.com@evil.com',
      'a@.example.com', 'example.com', '@example.com', 'a b@example.com', '"a"@example.com', 'a..b@example.com', cyrillic, '', '   ', undefined, null, 42, ['a@example.com'],
    ];
    for (const email of bad) {
      const c = new Client(t.base);
      const r = await start(c, email);
      assert.equal(r.status, 400, JSON.stringify(email) + ': ' + r.text);
      assert.ok(['email_domain_not_allowed', 'invalid_email'].includes(r.body.error), JSON.stringify(email) + ': ' + r.text);
      assert.equal(c.jar.size, 0, 'no login cookie for ' + JSON.stringify(email));
    }
    assert.equal((await c0(t)).status, 400);
  } finally { await t.stop(); }
});
async function c0(t: TestApp) { return new Client(t.base).post('/api/auth/email/start', {}); }

test('expired verification: link 410 link_expired, code 410 code_expired, poll state expired', async () => {
  const t = await startTestApp();
  try {
    const email = t.people.bidders[0].email;
    const phone = new Client(t.base);
    assert.equal((await start(phone, email)).status, 200);
    const { code, token } = await latestMail(t.base, email);
    expireRequests(t);
    const laptop = new Client(t.base);
    assert.equal((await laptop.get('/api/auth/link?t=' + token)).body.state, 'expired');
    const l = await laptop.post('/api/auth/link/confirm', { token });
    assert.equal(l.status, 410);
    assert.equal(l.body.error, 'link_expired');
    const c = await phone.post('/api/auth/email/code', { code });
    assert.equal(c.status, 410);
    assert.equal(c.body.error, 'code_expired');
    assert.equal((await phone.get('/api/auth/email/status')).body.state, 'expired');
    assert.equal((await phone.get('/api/me')).body.signedIn, false);
    assert.equal((await laptop.get('/api/me')).body.signedIn, false);
  } finally { await t.stop(); }
});

test('reused verification: link twice -> 410 link_used, status reports used', async () => {
  const t = await startTestApp();
  try {
    const email = t.people.bidders[0].email;
    assert.equal((await start(new Client(t.base), email)).status, 200);
    const { token } = await latestMail(t.base, email);
    const laptop = new Client(t.base);
    assert.equal((await laptop.get('/api/auth/link?t=' + token)).body.state, 'valid');
    const first = await laptop.post('/api/auth/link/confirm', { token });
    assert.equal(first.status, 200, first.text);
    const second = await new Client(t.base).post('/api/auth/link/confirm', { token });
    assert.equal(second.status, 410);
    assert.equal(second.body.error, 'link_used');
    assert.equal((await laptop.get('/api/auth/link?t=' + token)).body.state, 'used');
    assert.equal((await laptop.get('/api/auth/link?t=nope')).body.state, 'invalid');
  } finally { await t.stop(); }
});

test('reused verification: code after the link was used on the same device -> 410', async () => {
  const t = await startTestApp();
  try {
    const email = t.people.bidders[0].email;
    const phone = new Client(t.base);
    assert.equal((await start(phone, email)).status, 200);
    const { code, token } = await latestMail(t.base, email);
    const phoneCopy = new Client(t.base);
    phoneCopy.jar = new Map(phone.jar); // the same device keeps its login cookie, e.g. another tab
    const confirm = await phone.post('/api/auth/link/confirm', { token });
    assert.equal(confirm.status, 200, confirm.text);
    assert.equal(confirm.body.sameDevice, true);
    const c = await phoneCopy.post('/api/auth/email/code', { code });
    assert.equal(c.status, 410);
    assert.equal(c.body.error, 'code_used');
    // and a fresh device holding no cookie cannot use the code at all
    assert.equal((await new Client(t.base).post('/api/auth/email/code', { code })).status, 400);
  } finally { await t.stop(); }
});

test('reused verification: link after the code was used -> 410 link_used', async () => {
  const t = await startTestApp();
  try {
    const email = t.people.bidders[0].email;
    const phone = new Client(t.base);
    assert.equal((await start(phone, email)).status, 200);
    const { code, token } = await latestMail(t.base, email);
    assert.equal((await phone.post('/api/auth/email/code', { code })).status, 200);
    const laptop = new Client(t.base);
    assert.equal((await laptop.get('/api/auth/link?t=' + token)).body.state, 'used');
    const l = await laptop.post('/api/auth/link/confirm', { token });
    assert.equal(l.status, 410);
    assert.equal(l.body.error, 'link_used');
  } finally { await t.stop(); }
});

test('wrong code: code_invalid with remaining, then code_locked after 5, correct code also fails', async () => {
  const t = await startTestApp();
  try {
    const email = t.people.bidders[0].email;
    const phone = new Client(t.base);
    assert.equal((await start(phone, email)).status, 200);
    const { code } = await latestMail(t.base, email);
    const max = t.cfg.loginCodeMaxAttempts;
    assert.equal(max, 5);
    for (let i = 1; i < max; i++) {
      const r = await phone.post('/api/auth/email/code', { code: wrongCode(code) });
      assert.equal(r.status, 400, 'attempt ' + i);
      assert.equal(r.body.error, 'code_invalid');
      assert.equal(r.body.remaining, max - i);
    }
    const last = await phone.post('/api/auth/email/code', { code: wrongCode(code) });
    assert.equal(last.status, 429);
    assert.equal(last.body.error, 'code_locked');
    const right = await phone.post('/api/auth/email/code', { code });
    assert.equal(right.status, 429);
    assert.equal(right.body.error, 'code_locked');
    assert.equal((await phone.get('/api/me')).body.signedIn, false);
    // malformed codes also count as wrong, and never sign in
    const p2 = new Client(t.base);
    assert.equal((await start(p2, email)).status, 200);
    const r = await p2.post('/api/auth/email/code', { code: 'abcdef' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'code_invalid');
  } finally { await t.stop(); }
});

test('cross-device: laptop confirms the link, phone claims exactly one session by polling', async () => {
  const t = await startTestApp();
  try {
    const email = t.people.bidders[0].email;
    const phone = new Client(t.base);
    const laptop = new Client(t.base);
    assert.equal((await start(phone, email, '/#lot/02')).status, 200);
    const { token } = await latestMail(t.base, email);
    assert.equal((await phone.get('/api/auth/email/status')).body.state, 'pending');
    const peek = await laptop.get('/api/auth/link?t=' + token);
    assert.equal(peek.body.state, 'valid');
    assert.equal(peek.body.sameDevice, false);
    assert.equal(peek.body.email, email);
    // peeking does not consume the link
    assert.equal((await laptop.get('/api/auth/link?t=' + token)).body.state, 'valid');
    const conf = await laptop.post('/api/auth/link/confirm', { token });
    assert.equal(conf.status, 200, conf.text);
    assert.equal(conf.body.signedIn, true);
    assert.equal(conf.body.sameDevice, false);
    assert.equal((await laptop.get('/api/me')).body.signedIn, true);
    assert.equal((await phone.get('/api/me')).body.signedIn, false);
    const poll = await phone.get('/api/auth/email/status');
    assert.equal(poll.body.state, 'signed_in');
    assert.equal(poll.body.returnTo, '/#lot/02');
    const me = await phone.get('/api/me');
    assert.equal(me.body.signedIn, true);
    assert.equal(me.body.user.email, email);
    const again = await phone.get('/api/auth/email/status');
    assert.notEqual(again.body.state, 'signed_in');
    const sessions = (t.app.db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n;
    assert.equal(sessions, 2, 'one session for the laptop, one for the phone');
  } finally { await t.stop(); }
});

test('same-device link confirmation signs in once and returns to the stored returnTo', async () => {
  const t = await startTestApp();
  try {
    const email = t.people.bidders[0].email;
    const phone = new Client(t.base);
    assert.equal((await start(phone, email, '/#lot/05')).status, 200);
    const { token } = await latestMail(t.base, email);
    const peek = await phone.get('/api/auth/link?t=' + token);
    assert.equal(peek.body.sameDevice, true);
    const conf = await phone.post('/api/auth/link/confirm', { token });
    assert.equal(conf.status, 200, conf.text);
    assert.equal(conf.body.sameDevice, true);
    assert.equal(conf.body.returnTo, '/#lot/05');
    assert.equal((await phone.get('/api/me')).body.signedIn, true);
  } finally { await t.stop(); }
});

test('returnTo is sanitized to a same-origin relative path', async () => {
  const t = await startTestApp();
  try {
    const email = t.people.bidders[0].email;
    const cases: [unknown, string][] = [
      ['https://evil.example/x', '/'], ['//evil', '/'], ['/\\evil', '/'], ['javascript:alert(1)', '/'], ['evil', '/'], [undefined, '/'],
      ['/#lot/02', '/#lot/02'],
    ];
    for (const [returnTo, want] of cases) {
      const phone = new Client(t.base);
      const s = await phone.post('/api/auth/email/start', { email, returnTo });
      assert.equal(s.status, 200, s.text);
      const { code } = await latestMail(t.base, email);
      const r = await phone.post('/api/auth/email/code', { code });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.returnTo, want, 'returnTo ' + JSON.stringify(returnTo));
    }
    // and via the cross-device poll path
    const phone = new Client(t.base);
    await phone.post('/api/auth/email/start', { email, returnTo: 'https://evil.example/x' });
    const { token } = await latestMail(t.base, email);
    await new Client(t.base).post('/api/auth/link/confirm', { token });
    assert.equal((await phone.get('/api/auth/email/status')).body.returnTo, '/');
  } finally { await t.stop(); }
});

test('logout revokes the session: the old cookie gets 401', async () => {
  const t = await startTestApp();
  try {
    const c = await signIn(t, t.people.bidders[0].email);
    assert.equal((await c.get('/api/lots')).status, 200);
    const old = new Client(t.base);
    old.jar = new Map(c.jar);
    const out = await c.post('/api/auth/logout', {});
    assert.equal(out.status, 200, out.text);
    assert.equal((await old.get('/api/lots')).status, 401);
    assert.equal((await old.get('/api/me')).body.signedIn, false);
    assert.equal((await c.get('/api/lots')).status, 401);
  } finally { await t.stop(); }
});

test('resend cooldown: a second request within the window gets 429 resend_wait with retryAfterSec; other addresses and later requests pass', async () => {
  const t = await startTestApp({ LOGIN_RESEND_COOLDOWN_SEC: '60' });
  try {
    const c = new Client(t.base);
    const first = await start(c, 'cool@example.com');
    assert.equal(first.status, 200);
    assert.equal(first.body.resendAfterSec, 60);
    const again = await start(c, 'Cool@example.com');
    assert.equal(again.status, 429);
    assert.equal(again.body.error, 'resend_wait');
    assert.ok(again.body.retryAfterSec > 0 && again.body.retryAfterSec <= 60);
    assert.equal((await start(new Client(t.base), 'other@example.com')).status, 200);
    t.app.db.prepare('UPDATE login_requests SET created_at = ?').run(new Date(Date.now() - 61_000).toISOString());
    assert.equal((await start(c, 'cool@example.com')).status, 200);
  } finally { await t.stop(); }
});
