import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, normalize, extname } from 'node:path';
import type { Config } from './config.ts';
import { openDb, type Db } from './db/index.ts';
import { HttpError } from './domain/errors.ts';
import { ensureAuctionSettings } from './domain/settings.ts';
import { materializeScheduledClose } from './domain/window.ts';
import { readAuctionSettings } from './domain/settings.ts';
import { createAlerter, type Alerter } from './alerts/index.ts';
import { Router, Raw, parseCookies, readBody, sendJson, type Ctx } from './http/kit.ts';
import { SESSION_COOKIE, readSession } from './auth/sessions.ts';
import { createMailer, type Mailer } from './mail/index.ts';
import { diskStorage, type ImageStorage } from './storage/index.ts';
import { authRoutes } from './api/auth.ts';
import { participantRoutes } from './api/participant.ts';
import { adminRoutes } from './api/admin.ts';
import { eventRoutes } from './api/event.ts';
import { publicRoutes } from './api/public.ts';
import { thanksRoutes } from './api/thanks.ts';
import { UNKNOWN_IDENTITY, type BuildIdentity } from './version.ts';

export interface AppDeps {
  cfg: Config;
  db: Db;
  mailer: Mailer;
  storage: ImageStorage;
  alerter: Alerter;
  build: BuildIdentity;
  health: { lastTickAt: number }; // set by the ticker; /api/health reports a stale ticker
}

/** `ErrorName: first line of message`, short enough for an alert. */
function describeFailure(e: unknown): string {
  const err = e as { name?: string; message?: string } | null;
  return `${err?.name ?? 'Error'}: ${String(err?.message ?? e).split('\n')[0].slice(0, 200)}`;
}

const PUBLIC_DIR = join(import.meta.dirname, '..', 'public');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon',
};
const SPA_PATHS = new Set(['/', '/auth/verify', '/projector', '/print']);
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export async function createApp(cfg: Config, opts: { db?: Db; mailer?: AppDeps['mailer']; alerter?: Alerter; tickMs?: number; build?: BuildIdentity } = {}) {
  const db = opts.db ?? openDb(cfg.dbFile);
  ensureAuctionSettings(db, cfg);
  const alerter = opts.alerter ?? createAlerter(cfg);
  const mailer = opts.mailer ?? (await createMailer(cfg, db, alerter));
  const storage = diskStorage(cfg.uploadDir);
  const health = { lastTickAt: Date.now() };
  const deps: AppDeps = { cfg, db, mailer, storage, alerter, health, build: opts.build ?? UNKNOWN_IDENTITY };
  const router = new Router();
  authRoutes(router, deps);
  participantRoutes(router, deps);
  adminRoutes(router, deps);
  eventRoutes(router, deps);
  publicRoutes(router, deps);
  thanksRoutes(router, deps);
  const baseOrigin = new URL(cfg.publicBaseUrl).origin;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const url = new URL(req.url ?? '/', 'http://local');
    const method = req.method ?? 'GET';
    try {
      const m = router.match(method, url.pathname);
      if (m === 'method') throw new HttpError(405, 'method_not_allowed');
      if (!m) return serveStatic(url.pathname, res, method);
      const cookies = parseCookies(req.headers.cookie);
      const session = readSession(db, cookies[SESSION_COOKIE]);
      const { route, params } = m;
      if (route.access !== 'public' && !session) throw new HttpError(401, 'sign_in_required');
      if (route.access === 'organizer' && !session!.roles.includes('organizer')) throw new HttpError(403, 'organizer_only');
      if (route.access === 'owner' && !session!.roles.includes('owner')) throw new HttpError(403, 'owner_only');
      let body: Record<string, unknown> = {};
      let rawBody: Buffer | null = null;
      if (method !== 'GET' && method !== 'HEAD') {
        // CSRF: same-origin check, JSON-only bodies, and the per-session token for signed-in calls.
        const origin = req.headers.origin;
        const host = req.headers.host;
        if (origin && origin !== baseOrigin && origin !== 'http://' + host && origin !== 'https://' + host) throw new HttpError(403, 'bad_origin');
        if (session && req.headers['x-csrf-token'] !== session.csrf) throw new HttpError(403, 'csrf_token_invalid');
        if (route.raw) {
          rawBody = await readBody(req, 6 * 1024 * 1024);
        } else {
          const buf = await readBody(req, 64 * 1024);
          if (buf.length) {
            if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'json_required');
            try { body = JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'invalid_json'); }
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_json');
          } else if (!session) {
            throw new HttpError(415, 'json_required');
          }
        }
      }
      const ctx: Ctx = { req, res, url, params, body, rawBody, cookies, session };
      const out = await route.handler(ctx);
      if (out instanceof Raw) {
        res.writeHead(out.status, out.headers);
        res.end(method === 'HEAD' ? undefined : out.body);
      } else {
        sendJson(res, 200, out ?? {});
      }
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.code, ...e.details });
      console.error(e);
      alerter.notify('server.error', 'critical', `${method} ${url.pathname}: ${describeFailure(e)}`, { throttleMs: 10 * 60_000 });
      sendJson(res, 500, { error: 'internal_error' });
    }
  }

  function serveStatic(pathname: string, res: ServerResponse, method: string) {
    if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 404, { error: 'not_found' });
    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not_found' });
    if (SPA_PATHS.has(pathname)) pathname = '/index.html';
    const p = normalize(join(PUBLIC_DIR, pathname));
    if (!p.startsWith(PUBLIC_DIR) || !existsSync(p) || !statSync(p).isFile()) return sendJson(res, 404, { error: 'not_found' });
    const html = extname(p) === '.html';
    res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream', 'cache-control': html ? 'no-cache' : 'no-cache' });
    res.end(method === 'HEAD' ? undefined : readFileSync(p));
  }

  const server: Server = createServer((req, res) => { void handle(req, res); });
  server.keepAliveTimeout = 65_000;
  // Records the scheduled close promptly even when nobody is bidding.
  // It also reports closes (scheduled or manual) once, by comparing the settings with what it saw last, whoever recorded them.
  let seen = readAuctionSettings(db);
  const ticker = setInterval(() => {
    try {
      materializeScheduledClose(db, new Date());
      const s = readAuctionSettings(db);
      if (s.state === 'closed' && seen.state !== 'closed') alerter.notify('window.closed', 'info', `Auction closed (${s.closedReason ?? 'scheduled'})`);
      else if (s.canteenClosedAt !== null && seen.canteenClosedAt === null) alerter.notify('window.closed', 'info', `Canteen lots closed online (${s.canteenClosedReason ?? 'scheduled'})`);
      seen = s;
      health.lastTickAt = Date.now();
    } catch (e) {
      console.error(e);
      alerter.notify('ticker.error', 'critical', describeFailure(e));
    }
  }, opts.tickMs ?? 1000);
  ticker.unref();

  return {
    ...deps,
    server,
    listen(port = cfg.port, host = cfg.host): Promise<number> {
      return new Promise((resolve) => server.listen(port, host, () => {
        const a = server.address();
        resolve(typeof a === 'object' && a ? a.port : port);
      }));
    },
    async close() {
      clearInterval(ticker);
      await alerter.flush(2000);
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      db.close();
    },
  };
}
export type App = Awaited<ReturnType<typeof createApp>>;
