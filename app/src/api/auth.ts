import type { Router, Ctx } from '../http/kit.ts';
import { setCookie, redirect } from '../http/kit.ts';
import type { AppDeps } from '../app.ts';
import { LOGIN_COOKIE, confirmLink, inspectLink, passwordLogin, pollLogin, safeReturnTo, startEmailLogin, submitCode } from '../auth/email-login.ts';
import { SESSION_COOKIE, createSession, revokeSession } from '../auth/sessions.ts';
import { oidcCallback, oidcStart, oidcStatus } from '../auth/oidc.ts';
import { grantRole, upsertUser } from '../auth/users.ts';
import { audit } from '../domain/audit.ts';
import { notFound } from '../domain/errors.ts';

export function authRoutes(r: Router, { db, cfg, mailer, alerter }: AppDeps) {
  const secure = cfg.cookieSecure;
  const setSession = (c: Ctx, s: { token: string }) => {
    setCookie(c.res, SESSION_COOKIE, s.token, { secure, maxAge: cfg.sessionTtlHours * 3600 });
  };
  const clearLogin = (c: Ctx) => setCookie(c.res, LOGIN_COOKIE, '', { secure, maxAge: 0 });

  r.get('/api/config/public', 'public', () => ({
    allowedEmailDomain: cfg.allowedEmailDomain,
    loginTtlMinutes: cfg.loginTtlMinutes,
    providers: { email: true, oidc: oidcStatus(cfg, db), password: !!cfg.organizerPassword },
    charity: { benevityUrl: cfg.charity.benevityUrl, shortUrl: cfg.charity.shortUrl || null, directTransfer: !!cfg.charity.transfer },
    devTools: cfg.devTools,
    publicBaseUrl: cfg.publicBaseUrl,
  }));

  r.get('/api/me', 'public', (c) => {
    const s = c.session;
    if (!s) return { signedIn: false };
    return {
      signedIn: true,
      user: { id: s.user.id, email: s.user.email, name: s.user.display_name, locale: s.user.locale },
      roles: s.roles,
      csrf: s.csrf,
      method: s.method,
    };
  });

  r.post('/api/auth/email/start', 'public', async (c) => {
    const out = await startEmailLogin(db, cfg, mailer, { email: c.body.email, returnTo: c.body.returnTo, locale: c.body.locale }, alerter);
    setCookie(c.res, LOGIN_COOKIE, out.cookie, { secure, maxAge: cfg.loginTtlMinutes * 60 });
    return { started: true, expiresAt: out.expiresAt, resendAfterSec: out.resendAfterSec };
  });

  r.get('/api/auth/email/status', 'public', (c) => {
    const out = pollLogin(db, cfg, c.cookies[LOGIN_COOKIE]);
    if (out.state === 'signed_in') {
      setSession(c, out.session);
      clearLogin(c);
      return { state: 'signed_in', returnTo: out.returnTo };
    }
    return out;
  });

  r.post('/api/auth/email/code', 'public', (c) => {
    const out = submitCode(db, cfg, c.cookies[LOGIN_COOKIE], c.body.code);
    setSession(c, out.session);
    clearLogin(c);
    return { signedIn: true, returnTo: out.returnTo };
  });

  r.post('/api/auth/password', 'public', (c) => {
    const out = passwordLogin(db, cfg, { email: c.body.email, password: c.body.password, returnTo: c.body.returnTo });
    setSession(c, out.session);
    return { signedIn: true, returnTo: out.returnTo };
  });

  r.get('/api/auth/link', 'public', (c) => inspectLink(db, c.url.searchParams.get('t'), c.cookies[LOGIN_COOKIE]));

  r.post('/api/auth/link/confirm', 'public', (c) => {
    const out = confirmLink(db, cfg, c.body.token, c.cookies[LOGIN_COOKIE]);
    setSession(c, out.session);
    if (out.sameDevice) clearLogin(c);
    return { signedIn: true, sameDevice: out.sameDevice, returnTo: out.returnTo };
  });

  r.post('/api/auth/logout', 'user', (c) => {
    revokeSession(db, c.session!.idHash);
    setCookie(c.res, SESSION_COOKIE, '', { secure, maxAge: 0 });
    return { signedOut: true };
  });

  r.get('/auth/oidc/start', 'public', async (c) => {
    if (oidcStatus(cfg, db) === 'not_configured') throw notFound('oidc_not_configured');
    const out = await oidcStart(cfg, safeReturnTo(c.url.searchParams.get('returnTo')));
    setCookie(c.res, 'auction_oidc', out.cookie, { secure, maxAge: 600, path: '/auth/oidc' });
    return redirect(out.url);
  });

  r.get('/auth/oidc/callback', 'public', async (c) => {
    if (oidcStatus(cfg, db) === 'not_configured') throw notFound('oidc_not_configured');
    const out = await oidcCallback(cfg, db, c.url.searchParams, c.cookies['auction_oidc']);
    const user = upsertUser(db, out.email, out.name);
    if (cfg.bootstrapOrganizers.includes(out.email)) { grantRole(db, user.id, 'organizer', null); grantRole(db, user.id, 'owner', null); }
    setSession(c, createSession(db, user.id, 'oidc', cfg.sessionTtlHours));
    setCookie(c.res, 'auction_oidc', '', { secure, maxAge: 0, path: '/auth/oidc' });
    audit(db, user.id, 'auth.oidc_signed_in', 'user', user.id);
    return redirect(safeReturnTo(out.returnTo));
  });
}
