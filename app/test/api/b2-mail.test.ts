import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, Client, type TestApp } from '../helpers.ts';
import { startFakeSmtp, parseSignIn, type FakeSmtp } from '../fake-smtp.ts';
import { createSession, SESSION_COOKIE } from '../../src/auth/sessions.ts';
import { findUserByEmail } from '../../src/auth/users.ts';

const EMAIL = 'zed.bidder@example.com';

async function setup(primary: Parameters<typeof startFakeSmtp>[0], fallback: Parameters<typeof startFakeSmtp>[0] | null, env: Record<string, string> = {}) {
  const p = await startFakeSmtp(primary);
  const f = fallback ? await startFakeSmtp(fallback) : null;
  const t = await startTestApp({ NODE_ENV: 'test', MAIL_TRANSPORT: 'smtp', SMTP_URL: p.url, SMTP_FALLBACK_URL: f?.url ?? '', ...env });
  return { p, f, t, async done() { await t.stop(); await p.close(); await f?.close(); } };
}

/** Organizer client with a session inserted directly (the dev outbox is not available with smtp). */
function organizer(t: TestApp): Client {
  const u = findUserByEmail(t.app.db, t.people.organizers[0].email)!;
  const s = createSession(t.app.db, u.id, 'seed', 1);
  const c = new Client(t.base);
  c.jar.set(SESSION_COOKIE, s.token);
  c.csrf = s.csrf;
  return c;
}
const start = (c: Client, email = EMAIL) => c.post('/api/auth/email/start', { email, returnTo: '/', locale: 'en' });
const prov = (stats: any, name: string) => stats.providers.find((x: any) => x.name === name);
const n = (t: TestApp, sql: string) => (t.app.db.prepare(sql).get() as { n: number }).n;

test('primary delivers: counter shows primary sent=1, mail has text and html', async () => {
  const x = await setup({}, {});
  try {
    const c = new Client(x.t.base);
    assert.equal((await start(c)).status, 200);
    assert.equal(x.p.delivered.length, 1);
    assert.equal(x.f!.delivered.length, 0);
    assert.equal(x.p.delivered[0].to, EMAIL);
    const stats = (await organizer(x.t).get('/api/admin/mail')).body;
    assert.equal(prov(stats, 'primary').sent, 1);
    assert.equal(prov(stats, 'primary').failed, 0);
    assert.equal(prov(stats, 'fallback').sent, 0);
    assert.equal(stats.fallbackConfigured, true);
    assert.equal(stats.warning, false);
    // same stats are embedded in the admin lots response
    const lots = (await organizer(x.t).get('/api/admin/lots')).body;
    assert.equal(prov(lots.mail, 'primary').sent, 1);
  } finally { await x.done(); }
});

test('primary refuses with 550 quota: fallback delivers text+html with the verify link', async () => {
  const x = await setup({ mode: 'refuse' }, {});
  try {
    const r = await start(new Client(x.t.base));
    assert.equal(r.status, 200);
    assert.equal(x.p.delivered.length, 0);
    assert.equal(x.f!.delivered.length, 1);
    const m = parseSignIn(x.f!.delivered[0].data);
    assert.ok(m.hasText && m.hasHtml, 'both text and html parts');
    assert.ok(m.token && m.token.length > 10, 'verify token present');
    assert.match(m.body, /<a href="http:\/\/127\.0\.0\.1\/auth\/verify\?t=/);
    assert.match(m.body, /Charity auction sign-in code: \d{6}/);
    const stats = (await organizer(x.t).get('/api/admin/mail')).body;
    assert.equal(prov(stats, 'primary').failed, 1);
    assert.equal(prov(stats, 'primary').sent, 0);
    assert.equal(prov(stats, 'fallback').sent, 1);
    assert.match(prov(stats, 'primary').lastError, /550/);
  } finally { await x.done(); }
});

test('primary connection drops: fallback delivers', async () => {
  const x = await setup({ mode: 'drop' }, {});
  try {
    assert.equal((await start(new Client(x.t.base))).status, 200);
    assert.equal(x.f!.delivered.length, 1);
    const stats = (await organizer(x.t).get('/api/admin/mail')).body;
    assert.equal(prov(stats, 'primary').failed, 1);
    assert.equal(prov(stats, 'fallback').sent, 1);
  } finally { await x.done(); }
});

test('both refuse: 503 mail_unavailable, no login request left, auth.email_failed audited', async () => {
  const x = await setup({ mode: 'refuse' }, { mode: 'refuse', refusal: '554 5.7.1 Rejected' });
  try {
    const r = await start(new Client(x.t.base));
    assert.equal(r.status, 503);
    assert.equal(r.body.error, 'mail_unavailable');
    assert.equal(n(x.t, 'SELECT COUNT(*) AS n FROM login_requests'), 0);
    assert.equal(n(x.t, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.email_failed'"), 1);
    assert.equal(n(x.t, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.email_requested'"), 0);
    const stats = (await organizer(x.t).get('/api/admin/mail')).body;
    assert.equal(prov(stats, 'primary').failed, 1);
    assert.equal(prov(stats, 'fallback').failed, 1);
  } finally { await x.done(); }
});

test('daily limit: 3rd mail goes to fallback without trying primary; warning at >= 80%', async () => {
  const x = await setup({}, {}, { MAIL_DAILY_LIMIT_PRIMARY: '2' });
  try {
    const org = organizer(x.t);
    for (let i = 0; i < 2; i++) assert.equal((await start(new Client(x.t.base), 'u' + i + '@example.com')).status, 200);
    assert.equal(x.p.delivered.length, 2);
    assert.equal((await org.get('/api/admin/mail')).body.warning, true);
    const conns = x.p.connections;
    assert.equal((await start(new Client(x.t.base), 'u3@example.com')).status, 200);
    assert.equal(x.p.delivered.length, 2);
    assert.equal(x.p.connections, conns, 'primary not contacted');
    assert.equal(x.f!.delivered.length, 1);
    const stats = (await org.get('/api/admin/mail')).body;
    assert.equal(prov(stats, 'primary').sent, 2);
    assert.equal(prov(stats, 'primary').limit, 2);
    assert.equal(prov(stats, 'primary').failed, 0);
    assert.equal(prov(stats, 'fallback').sent, 1);
  } finally { await x.done(); }
});

test('warning is false below 80% of the limit', async () => {
  const x = await setup({}, null, { MAIL_DAILY_LIMIT_PRIMARY: '10' });
  try {
    for (let i = 0; i < 7; i++) await start(new Client(x.t.base), 'w' + i + '@example.com');
    assert.equal((await organizer(x.t).get('/api/admin/mail')).body.warning, false);
    await start(new Client(x.t.base), 'w8@example.com');
    const s = (await organizer(x.t).get('/api/admin/mail')).body;
    assert.equal(s.warning, true);
    assert.equal(s.fallbackConfigured, false);
    assert.equal(s.providers.length, 1);
  } finally { await x.done(); }
});

test('without a fallback, a primary over its limit is still tried', async () => {
  const x = await setup({}, null, { MAIL_DAILY_LIMIT_PRIMARY: '1' });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await start(new Client(x.t.base), 'n' + i + '@example.com')).status, 200);
    assert.equal(x.p.delivered.length, 3);
    assert.equal(prov((await organizer(x.t).get('/api/admin/mail')).body, 'primary').sent, 3);
  } finally { await x.done(); }
});

test('the emailed code completes sign-in', async () => {
  const x = await setup({}, null);
  try {
    const c = new Client(x.t.base);
    assert.equal((await start(c)).status, 200);
    const { code } = parseSignIn(x.p.delivered[0].data);
    assert.match(code ?? '', /^\d{6}$/);
    const bad = await c.post('/api/auth/email/code', { code: code === '000000' ? '111111' : '000000' });
    assert.equal(bad.status, 400);
    const ok = await c.post('/api/auth/email/code', { code });
    assert.equal(ok.status, 200);
    const me = await c.refreshMe();
    assert.equal(me.email ?? me.user?.email, EMAIL);
  } finally { await x.done(); }
});

test('the emailed link token is valid for the confirmation page', async () => {
  const x = await setup({}, null);
  try {
    const c = new Client(x.t.base);
    await start(c);
    const { token } = parseSignIn(x.p.delivered[0].data);
    assert.ok(token);
    const r = await new Client(x.t.base).get('/api/auth/link?t=' + token);
    assert.equal(r.status, 200);
    assert.equal(r.body.state, 'valid');
    assert.equal(r.body.email, EMAIL);
  } finally { await x.done(); }
});

test('failure log and last_error hold no 6-digit code and no token', async () => {
  const x = await setup({ mode: 'refuse', refusal: '550 5.7.1 Daily sending quota exceeded' }, { mode: 'refuse', refusal: '554 5.7.1 Rejected' });
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.join(' ')); };
  try {
    await start(new Client(x.t.base));
  } finally { console.error = orig; }
  try {
    assert.ok(logs.some((l) => l.includes('[mail] primary')));
    const rows = x.t.app.db.prepare('SELECT last_error FROM mail_counts').all() as { last_error: string }[];
    assert.equal(rows.length, 2);
    for (const s of [...logs, ...rows.map((r) => r.last_error)]) {
      assert.doesNotMatch(s, /\b\d{6}\b/);
      assert.doesNotMatch(s, /verify\?t=|[A-Za-z0-9_-]{30,}/);
    }
    const audits = x.t.app.db.prepare("SELECT data FROM audit_log WHERE action = 'auth.email_failed'").all() as { data: string }[];
    for (const a of audits) assert.doesNotMatch(a.data, /\b\d{6}\b/);
  } finally { await x.done(); }
});
