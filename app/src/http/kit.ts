import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError } from '../domain/errors.ts';
import type { SessionInfo } from '../auth/sessions.ts';

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  body: Record<string, unknown>;
  rawBody: Buffer | null;
  cookies: Record<string, string>;
  session: SessionInfo | null;
}
export type Access = 'public' | 'user' | 'organizer' | 'owner';
type Handler = (ctx: Ctx) => unknown | Promise<unknown>;
interface Route { method: string; parts: string[]; access: Access; handler: Handler; raw?: boolean }

export class Router {
  routes: Route[] = [];
  add(method: string, path: string, access: Access, handler: Handler, opts: { raw?: boolean } = {}) {
    this.routes.push({ method, parts: path.split('/').filter(Boolean), access, handler, raw: opts.raw });
  }
  get(p: string, a: Access, h: Handler) { this.add('GET', p, a, h); }
  post(p: string, a: Access, h: Handler, o?: { raw?: boolean }) { this.add('POST', p, a, h, o); }
  put(p: string, a: Access, h: Handler) { this.add('PUT', p, a, h); }
  patch(p: string, a: Access, h: Handler) { this.add('PATCH', p, a, h); }
  delete(p: string, a: Access, h: Handler) { this.add('DELETE', p, a, h); }
  match(method: string, pathname: string): { route: Route; params: Record<string, string> } | 'method' | null {
    const segs = pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return '\x00'; } });
    let methodMismatch = false;
    for (const r of this.routes) {
      if (r.parts.length !== segs.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < segs.length; i++) {
        if (r.parts[i].startsWith(':')) params[r.parts[i].slice(1)] = segs[i];
        else if (r.parts[i] !== segs[i]) { ok = false; break; }
      }
      if (!ok) continue;
      if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) { methodMismatch = true; continue; }
      return { route: r, params };
    }
    return methodMismatch ? 'method' : null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore */ }
  }
  return out;
}

export function setCookie(res: ServerResponse, name: string, value: string, opts: { maxAge?: number; secure: boolean; path?: string }) {
  const parts = [name + '=' + encodeURIComponent(value), 'Path=' + (opts.path ?? '/'), 'HttpOnly', 'SameSite=Lax'];
  if (opts.maxAge !== undefined) parts.push('Max-Age=' + opts.maxAge);
  if (opts.secure) parts.push('Secure');
  const prev = res.getHeader('set-cookie');
  const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : [];
  res.setHeader('set-cookie', [...list, parts.join('; ')]);
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, 'payload_too_large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

export function sendJson(res: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

/** Response wrapper for non-JSON handlers. */
export class Raw {
  status: number; headers: Record<string, string>; body: string | Buffer;
  constructor(status: number, headers: Record<string, string>, body: string | Buffer) { this.status = status; this.headers = headers; this.body = body; }
}
export const redirect = (location: string) => new Raw(302, { location }, '');
