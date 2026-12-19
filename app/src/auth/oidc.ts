// Entra ID (or any OIDC provider) sign-in: authorization code flow with PKCE and nonce.
// Off unless OIDC_ENABLED=true and issuer/client settings are present. Status is reported as
// not_configured | configured | verified (verified = at least one successful sign-in recorded).
import { createHash, createPublicKey, verify as verifySig } from 'node:crypto';
import type { Config } from '../config.ts';
import type { Db } from '../db/index.ts';
import { getSetting, setSetting } from '../domain/settings.ts';
import { HttpError } from '../domain/errors.ts';
import { token } from './crypto.ts';
import { isAllowedEmail, normalizeEmail } from './email-domain.ts';

export type OidcStatus = 'not_configured' | 'configured' | 'verified';
export function oidcStatus(cfg: Config, db: Db): OidcStatus {
  const o = cfg.oidc;
  if (!o.enabled || !o.issuer || !o.clientId || !o.clientSecret) return 'not_configured';
  return getSetting(db, 'oidc.last_success_at') ? 'verified' : 'configured';
}

interface Discovery { authorization_endpoint: string; token_endpoint: string; jwks_uri: string; issuer: string }
let discoveryCache: { at: number; doc: Discovery } | null = null;
async function discover(cfg: Config): Promise<Discovery> {
  if (discoveryCache && Date.now() - discoveryCache.at < 3600_000) return discoveryCache.doc;
  const res = await fetch(cfg.oidc.issuer.replace(/\/$/, '') + '/.well-known/openid-configuration');
  if (!res.ok) throw new HttpError(502, 'oidc_discovery_failed');
  const doc = (await res.json()) as Discovery;
  discoveryCache = { at: Date.now(), doc };
  return doc;
}

export async function oidcStart(cfg: Config, returnTo: string) {
  const d = await discover(cfg);
  const state = token(16), nonce = token(16), verifier = token(32);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(d.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: cfg.oidc.clientId, response_type: 'code', redirect_uri: cfg.oidc.redirectUri,
    scope: 'openid email profile', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', response_mode: 'query',
  }).toString();
  return { url: url.toString(), cookie: JSON.stringify({ state, nonce, verifier, returnTo }) };
}

function b64json(part: string) { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); }

export async function oidcCallback(cfg: Config, db: Db, query: URLSearchParams, cookie: string | undefined) {
  if (!cookie) throw new HttpError(400, 'oidc_state_missing');
  const saved = JSON.parse(cookie) as { state: string; nonce: string; verifier: string; returnTo: string };
  if (query.get('state') !== saved.state) throw new HttpError(400, 'oidc_state_mismatch');
  const code = query.get('code');
  if (!code) throw new HttpError(400, 'oidc_no_code');
  const d = await discover(cfg);
  const res = await fetch(d.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: cfg.oidc.redirectUri,
      client_id: cfg.oidc.clientId, client_secret: cfg.oidc.clientSecret, code_verifier: saved.verifier,
    }),
  });
  if (!res.ok) throw new HttpError(502, 'oidc_token_failed');
  const { id_token } = (await res.json()) as { id_token?: string };
  if (!id_token) throw new HttpError(502, 'oidc_no_id_token');
  const [h, p, s] = id_token.split('.');
  const header = b64json(h), claims = b64json(p);
  if (header.alg !== 'RS256') throw new HttpError(401, 'oidc_bad_alg');
  const jwks = (await (await fetch(d.jwks_uri)).json()) as { keys: (Record<string, unknown> & { kid: string })[] };
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new HttpError(401, 'oidc_unknown_key');
  const ok = verifySig('RSA-SHA256', Buffer.from(h + '.' + p), createPublicKey({ key: jwk as never, format: 'jwk' }), Buffer.from(s, 'base64url'));
  if (!ok) throw new HttpError(401, 'oidc_bad_signature');
  const now = Date.now() / 1000;
  if (claims.iss !== d.issuer || claims.aud !== cfg.oidc.clientId || claims.nonce !== saved.nonce || !(claims.exp > now) || claims.nbf > now + 60)
    throw new HttpError(401, 'oidc_bad_claims');
  const email = normalizeEmail(claims.email ?? claims.preferred_username ?? claims.upn);
  if (!isAllowedEmail(email, cfg.allowedEmailDomain)) throw new HttpError(403, 'email_domain_not_allowed');
  setSetting(db, 'oidc.last_success_at', new Date().toISOString(), null);
  return { email: email!, name: typeof claims.name === 'string' ? claims.name : '', returnTo: saved.returnTo };
}
