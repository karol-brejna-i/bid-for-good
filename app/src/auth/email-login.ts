// Email sign-in by link or code, with cross-device completion.
//
// 1. Device A (e.g. a phone that scanned a lot QR) POSTs /api/auth/email/start. The server stores a
//    login request and sets an HttpOnly cookie on A holding the request id and a poll secret.
// 2. The mail contains a link and a 6-digit code. Opening the link shows a confirmation page; the
//    request is approved only by an explicit POST (mail scanners that prefetch GET links cannot use it).
//    Approving signs in the device that opened the link (B, e.g. the corporate laptop).
// 3. Device A polls /api/auth/email/status with its cookie and claims its own session once, then
//    returns to the stored returnTo (the original lot). Fallback: type the code on A.
// Links, codes and claims are single-use and expire after LOGIN_TTL_MINUTES.
import type { Db } from '../db/index.ts';
import { tx } from '../db/index.ts';
import type { Config } from '../config.ts';
import { audit } from '../domain/audit.ts';
import { HttpError, badRequest } from '../domain/errors.ts';
import type { Mailer } from '../mail/index.ts';
import type { Alerter } from '../alerts/index.ts';
import { safeEqualHex, sha256, sixDigitCode, token } from './crypto.ts';
import { isAllowedEmail, normalizeEmail } from './email-domain.ts';
import { signInMail } from '../mail/templates.ts';
import { createSession } from './sessions.ts';
import { findUserByEmail, grantRole, upsertUser } from './users.ts';

export const LOGIN_COOKIE = 'auction_login';

interface LoginRequestRow {
  id: string;
  email: string;
  link_hash: string;
  code_hash: string;
  poll_hash: string;
  return_to: string;
  created_at: string;
  expires_at: string;
  approved_at: string | null;
  approved_via: 'link' | 'code' | null;
  claimed_at: string | null;
  attempts: number;
}

/** Only same-origin relative paths, optionally with a hash route. */
export function safeReturnTo(v: unknown): string {
  if (typeof v !== 'string' || v.length > 200) return '/';
  if (!v.startsWith('/') || v.startsWith('//') || v.includes('\\') || /[\x00-\x1f]/.test(v)) return '/';
  return v;
}

export async function startEmailLogin(
  db: Db, cfg: Config, mailer: Mailer,
  input: { email: unknown; returnTo: unknown; locale: unknown },
  alerter?: Alerter,
): Promise<{ requestId: string; cookie: string; expiresAt: string; resendAfterSec: number }> {
  const email = normalizeEmail(input.email);
  if (!email) throw badRequest('invalid_email');
  if (!isAllowedEmail(email, cfg.allowedEmailDomain)) throw badRequest('email_domain_not_allowed', { domain: cfg.allowedEmailDomain });
  // Cooldown: one email per address per LOGIN_RESEND_COOLDOWN_SEC, so a double click or an impatient retry does not burn the daily mail quota.
  const last = db.prepare('SELECT MAX(created_at) AS at FROM login_requests WHERE email = ?').get(email) as { at: string | null };
  if (last.at && cfg.loginResendCooldownSec > 0) {
    const waitMs = Date.parse(last.at) + cfg.loginResendCooldownSec * 1000 - Date.now();
    if (waitMs > 0) throw new HttpError(429, 'resend_wait', { retryAfterSec: Math.ceil(waitMs / 1000) });
  }
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const recent = (db.prepare('SELECT COUNT(*) AS n FROM login_requests WHERE email = ? AND created_at > ?').get(email, since) as { n: number }).n;
  if (recent >= cfg.loginRequestsPerEmailPer15Min) throw new HttpError(429, 'too_many_requests');

  // Whether this address has an account yet (it is created when the first sign-in completes).
  const newUser = !findUserByEmail(db, email);
  const id = token(12);
  const linkToken = token();
  const code = sixDigitCode();
  const poll = token();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + cfg.loginTtlMinutes * 60_000).toISOString();
  const returnTo = safeReturnTo(input.returnTo);
  db.prepare(
    'INSERT INTO login_requests (id, email, link_hash, code_hash, poll_hash, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, email, sha256(linkToken), sha256(id + ':' + code), sha256(poll), returnTo, now.toISOString(), expiresAt);

  const en = input.locale === 'en';
  const link = cfg.publicBaseUrl + '/auth/verify?t=' + linkToken;
  const until = new Intl.DateTimeFormat(en ? 'en-GB' : 'pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' }).format(new Date(expiresAt));
  let provider: string;
  try {
    ({ provider } = await mailer.send({ to: email, ...signInMail({ en, link, code, until }) }));
  } catch (e) {
    // Nothing was delivered: drop the request so it does not count against the per-email limit.
    db.prepare('DELETE FROM login_requests WHERE id = ?').run(id);
    audit(db, null, 'auth.email_failed', 'login', id, { email });
    throw e;
  }
  audit(db, null, 'auth.email_requested', 'login', id, { email, provider, newUser });
  // The alerter strips email addresses, so the message says only whether this is a new person. Who it was is in the organizer Logins report.
  alerter?.notify('auth.login_email', 'info', newUser ? 'Sign-in email sent to a NEW user (no account yet)' : 'Sign-in email sent to a returning user', { throttleMs: 0 });
  return { requestId: id, cookie: id + '.' + poll, expiresAt, resendAfterSec: cfg.loginResendCooldownSec };
}

function getByLink(db: Db, linkToken: unknown): LoginRequestRow | null {
  if (typeof linkToken !== 'string' || linkToken.length > 100) return null;
  return (db.prepare('SELECT * FROM login_requests WHERE link_hash = ?').get(sha256(linkToken)) as LoginRequestRow | undefined) ?? null;
}
function getByCookie(db: Db, cookie: string | undefined): LoginRequestRow | null {
  if (!cookie || cookie.length > 120) return null;
  const [id, poll] = cookie.split('.');
  if (!id || !poll) return null;
  const row = db.prepare('SELECT * FROM login_requests WHERE id = ?').get(id) as LoginRequestRow | undefined;
  if (!row || !safeEqualHex(row.poll_hash, sha256(poll))) return null;
  return row;
}
const expired = (r: LoginRequestRow) => Date.parse(r.expires_at) <= Date.now();

/** Read-only look at a link, for the confirmation page. Never consumes it. */
export function inspectLink(db: Db, linkToken: unknown, cookie: string | undefined) {
  const r = getByLink(db, linkToken);
  if (!r) return { state: 'invalid' as const };
  if (r.approved_at) return { state: 'used' as const };
  if (expired(r)) return { state: 'expired' as const };
  const sameDevice = getByCookie(db, cookie)?.id === r.id;
  return { state: 'valid' as const, email: r.email, requestedAt: r.created_at, sameDevice, returnTo: r.return_to };
}

function signInUser(db: Db, cfg: Config, email: string, method: 'email_link' | 'email_code' | 'seed') {
  const existed = !!findUserByEmail(db, email);
  const user = upsertUser(db, email);
  if (cfg.bootstrapOrganizers.includes(email)) {
    grantRole(db, user.id, 'organizer', null);
    grantRole(db, user.id, 'owner', null);
  }
  if (!existed) audit(db, null, 'user.created', 'user', user.id, { via: method });
  return createSession(db, user.id, method, cfg.sessionTtlHours);
}

/** POST from the confirmation page. Approves the request (single use) and signs in this device. */
export function confirmLink(db: Db, cfg: Config, linkToken: unknown, cookie: string | undefined) {
  return tx(db, () => {
    const r = getByLink(db, linkToken);
    if (!r) throw badRequest('link_invalid');
    if (r.approved_at) throw new HttpError(410, 'link_used');
    if (expired(r)) throw new HttpError(410, 'link_expired');
    const sameDevice = getByCookie(db, cookie)?.id === r.id;
    const at = new Date().toISOString();
    // Same device: approve and claim at once. Other device: approve; the original device claims by polling.
    db.prepare("UPDATE login_requests SET approved_at = ?, approved_via = 'link', claimed_at = ? WHERE id = ?").run(at, sameDevice ? at : null, r.id);
    const session = signInUser(db, cfg, r.email, 'email_link');
    audit(db, null, 'auth.link_confirmed', 'login', r.id, { email: r.email, sameDevice });
    return { session, returnTo: r.return_to, sameDevice };
  });
}

/** The original device polls. Once approved it claims its own session exactly once. */
export function pollLogin(db: Db, cfg: Config, cookie: string | undefined) {
  return tx(db, () => {
    const r = getByCookie(db, cookie);
    if (!r) return { state: 'none' as const };
    if (r.claimed_at) return { state: 'used' as const };
    if (!r.approved_at) return expired(r) ? { state: 'expired' as const } : { state: 'pending' as const, expiresAt: r.expires_at };
    db.prepare('UPDATE login_requests SET claimed_at = ? WHERE id = ? AND claimed_at IS NULL').run(new Date().toISOString(), r.id);
    const session = signInUser(db, cfg, r.email, 'email_link');
    audit(db, null, 'auth.cross_device_claimed', 'login', r.id, { email: r.email });
    return { state: 'signed_in' as const, session, returnTo: r.return_to };
  });
}

/** Fallback: the code typed on the original device (attempt-limited, single use). */
export function submitCode(db: Db, cfg: Config, cookie: string | undefined, code: unknown) {
  // The failed-attempt counter must be committed, so the failure is decided inside the transaction
  // and the error is thrown only after it commits (throwing inside tx() would roll the increment back).
  const out = tx(db, () => {
    const r = getByCookie(db, cookie);
    if (!r) return { error: badRequest('no_pending_login') };
    if (r.claimed_at || r.approved_at) return { error: new HttpError(410, 'code_used') };
    if (expired(r)) return { error: new HttpError(410, 'code_expired') };
    if (r.attempts >= cfg.loginCodeMaxAttempts) return { error: new HttpError(429, 'code_locked') };
    const c = typeof code === 'string' ? code.replace(/\s+/g, '') : '';
    if (!/^\d{6}$/.test(c) || !safeEqualHex(r.code_hash, sha256(r.id + ':' + c))) {
      db.prepare('UPDATE login_requests SET attempts = attempts + 1 WHERE id = ?').run(r.id);
      const remaining = cfg.loginCodeMaxAttempts - r.attempts - 1;
      audit(db, null, 'auth.code_failed', 'login', r.id, { remaining });
      return { error: new HttpError(remaining > 0 ? 400 : 429, remaining > 0 ? 'code_invalid' : 'code_locked', { remaining }) };
    }
    const at = new Date().toISOString();
    db.prepare("UPDATE login_requests SET approved_at = ?, approved_via = 'code', claimed_at = ? WHERE id = ?").run(at, at, r.id);
    const session = signInUser(db, cfg, r.email, 'email_code');
    audit(db, null, 'auth.code_confirmed', 'login', r.id, { email: r.email });
    return { session, returnTo: r.return_to };
  });
  if ('error' in out) throw out.error;
  return out;
}

// Organizer shortcut: a shared ORGANIZER_PASSWORD signs in an existing organizer (or a BOOTSTRAP_ORGANIZERS address)
// without an email. Off when the password is empty. Failures are throttled per process, across all addresses.
const passwordFailures: number[] = [];
const PASSWORD_MAX_FAILURES = 10;
const PASSWORD_WINDOW_MS = 15 * 60_000;

export function passwordLogin(db: Db, cfg: Config, input: { email: unknown; password: unknown; returnTo: unknown }) {
  if (!cfg.organizerPassword) throw new HttpError(404, 'not_found');
  const now = Date.now();
  while (passwordFailures.length && passwordFailures[0]! < now - PASSWORD_WINDOW_MS) passwordFailures.shift();
  if (passwordFailures.length >= PASSWORD_MAX_FAILURES) throw new HttpError(429, 'too_many_requests');
  const email = normalizeEmail(input.email);
  const pw = typeof input.password === 'string' ? input.password : '';
  const user = email ? findUserByEmail(db, email) : null;
  const isOrganizer = !!email && (cfg.bootstrapOrganizers.includes(email)
    || (!!user && !!db.prepare("SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'organizer'").get(user.id)));
  const pwOk = safeEqualHex(sha256(pw), sha256(cfg.organizerPassword));
  if (!isOrganizer || !pwOk) {
    passwordFailures.push(now);
    audit(db, null, 'auth.password_failed', 'user', user?.id ?? null, { email });
    throw new HttpError(401, 'password_invalid');
  }
  const session = signInUser(db, cfg, email!, 'seed');
  audit(db, null, 'auth.password_signed_in', 'user', findUserByEmail(db, email!)!.id, { email });
  return { session, returnTo: safeReturnTo(input.returnTo) };
}
