// Test harness: a real server on a random port, a temp data dir, synthetic seed data,
// and an HTTP client with its own cookie jar (one client = one independent browser).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config } from '../src/config.ts';
import { createApp, type App } from '../src/app.ts';
import type { Alerter } from '../src/alerts/index.ts';
import type { BuildIdentity } from '../src/version.ts';
import { seed, syntheticPeople } from '../src/seed.ts';

export interface TestApp { app: App; base: string; cfg: Config; people: ReturnType<typeof syntheticPeople>; stop(): Promise<void> }

export async function startTestApp(env: Record<string, string> = {}, opts: { alerter?: Alerter; tickMs?: number; build?: BuildIdentity } = {}): Promise<TestApp> {
  const dir = mkdtempSync(join(tmpdir(), 'auction-test-'));
  const cfg = loadConfig({ NODE_ENV: 'test', DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', PUBLIC_BASE_URL: 'http://127.0.0.1', LOGIN_REQUESTS_PER_EMAIL_PER_15MIN: '50', LOGIN_RESEND_COOLDOWN_SEC: '0', ...env });
  const app = await createApp(cfg, opts);
  seed(app.db, cfg, app.storage, { window: 'rehearsal' });
  // Bid tests use lot 01 with the default opening price; the real lot now has its own (80 zł).
  app.db.prepare("UPDATE lots SET opening_price_grosz = NULL WHERE number = '01'").run();
  const port = await app.listen(0, '127.0.0.1');
  const base = 'http://127.0.0.1:' + port;
  return { app, base, cfg, people: syntheticPeople(cfg.allowedEmailDomain), async stop() { await app.close(); rmSync(dir, { recursive: true, force: true }); } };
}

export interface Res<T = any> { status: number; body: T; headers: Headers; text: string }

export class Client {
  base: string;
  jar = new Map<string, string>();
  csrf = '';
  constructor(base: string) { this.base = base; }
  async req<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res<T>> {
    const h: Record<string, string> = { ...headers };
    if (this.jar.size) h.cookie = [...this.jar].map(([k, v]) => k + '=' + encodeURIComponent(v)).join('; ');
    if (this.csrf && !('x-csrf-token' in h)) h['x-csrf-token'] = this.csrf;
    let payload: string | Buffer | undefined;
    if (Buffer.isBuffer(body)) payload = body;
    else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
    const res = await fetch(this.base + path, { method, headers: h, body: payload as BodyInit | undefined, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i), v = decodeURIComponent(pair.slice(i + 1));
      if (!v || attrs.some((a) => a.trim().toLowerCase() === 'max-age=0')) this.jar.delete(k); else this.jar.set(k, v);
    }
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: parsed, headers: res.headers, text };
  }
  get<T = any>(p: string) { return this.req<T>('GET', p); }
  post<T = any>(p: string, b: unknown = {}) { return this.req<T>('POST', p, b); }
  put<T = any>(p: string, b: unknown = {}) { return this.req<T>('PUT', p, b); }
  patch<T = any>(p: string, b: unknown = {}) { return this.req<T>('PATCH', p, b); }
  async refreshMe() { const me = await this.get('/api/me'); this.csrf = me.body.csrf ?? ''; return me.body; }
}

/** Reads the newest sign-in mail for an address from the dev outbox. */
export async function latestMail(base: string, email: string) {
  const r = await fetch(base + '/api/dev/outbox?to=' + encodeURIComponent(email)).then((x) => x.json());
  const m = r.entries.at(-1);
  if (!m) throw new Error('no mail for ' + email);
  return { code: /\b(\d{6})\b/.exec(m.subject)![1], token: /verify\?t=([A-Za-z0-9_-]+)/.exec(m.text)![1], mail: m };
}

/** Signs a client in through the real email-code flow. */
export async function signIn(t: TestApp, email: string, returnTo = '/'): Promise<Client> {
  const c = new Client(t.base);
  const s = await c.post('/api/auth/email/start', { email, returnTo });
  if (s.status !== 200) throw new Error('start failed ' + s.status + ' ' + s.text);
  const { code } = await latestMail(t.base, email);
  const v = await c.post('/api/auth/email/code', { code });
  if (v.status !== 200) throw new Error('code failed ' + v.status + ' ' + v.text);
  await c.refreshMe();
  return c;
}

export const newKey = () => crypto.randomUUID().replace(/-/g, '');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
