// Sign-in by emailed link or code, with cross-device completion. Ported from mock app.js:618-666.
import { app, t, esc, note, heading, submit, participantPage, registerRoute, onForm, onAction, get, post, errorText, render, every, loadMe, dateTime, formError, timeOnly } from '../core.js';

let pending = null; // { email, expiresAt, resendAt }
const PENDING_KEY = 'auction-login-pending';
try { pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null'); } catch { pending = null; }
const savePending = (p) => { pending = p; if (p) sessionStorage.setItem(PENDING_KEY, JSON.stringify(p)); else sessionStorage.removeItem(PENDING_KEY); };

/** Where to go after sign-in: the page the user asked for (e.g. #lot/02 from a QR code). */
const currentTarget = () => (location.pathname === '/' ? '/' + location.hash : '/');

async function finish(returnTo) {
  savePending(null);
  await loadMe();
  const dest = returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';
  history.replaceState(null, '', dest);
  render();
}

function signInPage(parts) {
  if (pending && Date.parse(pending.expiresAt) < Date.now()) savePending(null);
  const lotRef = parts[0] === 'lot' && parts[1]
    ? '<div class="lot-ref"><span class="lot-number">#' + esc(parts[1]) + '</span><span class="small">' + t('Po zalogowaniu wrócisz do tego fantu', 'After signing in you will return to this lot') + '</span></div>'
    : '';
  const domain = app.config?.allowedEmailDomain ?? 'example.com';
  const ttl = Number(app.config?.loginTtlMinutes) || 30;
  const sso = app.config?.providers?.oidc && app.config.providers.oidc !== 'not_configured'
    ? '<a class="btn secondary block" href="/auth/oidc/start?returnTo=' + encodeURIComponent(currentTarget()) + '">' + t('Zaloguj przez firmowe SSO', 'Sign in with corporate SSO') + '</a>'
    : '';
  if (pending) {
    every(2000, pollStatus);
    every(1000, tickResend);
    setTimeout(tickResend, 0);
    return participantPage('<section class="panel center-card stack" aria-labelledby="signin-h">' + lotRef +
      '<h1 class="serif" id="signin-h" tabindex="-1">' + t('Sprawdź pocztę', 'Check your mailbox') + '</h1>' +
      '<p>' + t('Wysłaliśmy link i kod na adres ', 'We sent a link and a code to ') + '<strong>' + esc(pending.email) + '</strong>. ' +
      t('Logujesz się na telefonie? Kliknij link w wiadomości na służbowym laptopie i potwierdź — ta strona zaloguje się sama. Nie zamykaj jej.', 'Signing in on your phone? Click the link in the email on your work laptop and confirm — this page will sign in by itself. Keep it open.') + '</p>' +
      '<p class="small muted" role="status" aria-live="polite" id="poll-status">' + t('Czekamy na potwierdzenie… Ważne do ', 'Waiting for confirmation… Valid until ') + timeOnly(pending.expiresAt) + '</p>' +
      '<form data-form="code" class="stack tight" novalidate><label for="code">' + t('Albo wpisz 6-cyfrowy kod z wiadomości', 'Or enter the 6-digit code from the message') + '</label>' +
      '<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required data-autofocus>' + submit(t('Zaloguj kodem', 'Sign in with code')) + '</form>' +
      '<button type="button" class="btn secondary" data-action="resend-login" id="resend-btn" disabled>' + t('Wyślij ponownie', 'Send again') + '</button>' +
      '<p class="small muted" id="resend-note" aria-live="off"></p>' +
      '<button type="button" class="btn ghost" data-action="cancel-login">' + t('Użyj innego adresu', 'Use a different address') + '</button></section>');
  }
  return participantPage('<section class="panel center-card stack" aria-labelledby="signin-h">' + lotRef +
    '<h1 class="serif" id="signin-h" tabindex="-1">' + t('Zaloguj się', 'Sign in') + '</h1>' +
    '<p class="muted">' + t('Aukcja jest tylko dla pracowników. Podaj służbowy adres @', 'The auction is for employees only. Enter your corporate @') + esc(domain) + t(' — wyślemy link i kod.', ' address — we will send a link and a code.') + '</p>' +
    '<form data-form="sign-in" class="stack" novalidate><label for="email">' + t('Służbowy e-mail', 'Corporate email') + '</label>' +
    '<input id="email" name="email" type="email" autocomplete="email" inputmode="email" required data-autofocus placeholder="imie.nazwisko@' + esc(domain) + '">' +
    submit(t('Wyślij link i kod', 'Send link and code')) +
    '<p class="small muted">' + t('Link i kod działają przez ' + ttl + ' minut i można ich użyć jeden raz.', 'The link and the code work for ' + ttl + ' minutes and can be used once.') + '</p></form>' +
    '<p class="note"><strong>' + t('Wskazówka:', 'Tip:') + '</strong> ' +
    t('możesz zalogować się na prywatnym telefonie. Wpisz na nim służbowy adres, a potem na służbowym laptopie kliknij link z wiadomości albo przepisz z niej kod na telefon. Nie zamykaj strony logowania na telefonie.',
      'you can sign in on your personal phone. Enter your work email on the phone, then on your work laptop either click the link in the email or copy the code from it to your phone. Keep the sign-in page open on the phone.') + '</p>' +
    sso + organizerPassword() + '</section>');
}

/** Organizer shortcut: shared password instead of an email (shown only when ORGANIZER_PASSWORD is set). */
function organizerPassword() {
  if (!app.config?.providers?.password) return '';
  return '<details><summary class="small muted">' + t('Logowanie organizatora hasłem', 'Organizer sign-in with password') + '</summary>' +
    '<form data-form="password-sign-in" class="stack tight" novalidate>' +
    '<label for="pw-email">' + t('Służbowy e-mail', 'Corporate email') + '</label><input id="pw-email" name="email" type="email" autocomplete="username" required>' +
    '<label for="pw-password">' + t('Hasło organizatora', 'Organizer password') + '</label><input id="pw-password" name="password" type="password" autocomplete="current-password" required>' +
    submit(t('Zaloguj', 'Sign in')) + '</form></details>';
}
onForm('password-sign-in', async (form, data) => {
  const r = await post('/api/auth/password', { email: String(data.get('email') ?? '').trim(), password: String(data.get('password') ?? ''), returnTo: currentTarget() });
  if (!r.ok) return formError(form, errorText(r.data), 'password');
  await finish(r.data.returnTo);
});

/** Enables "Send again" once the server-side cooldown is over; until then shows the seconds left. */
function tickResend() {
  const btn = document.getElementById('resend-btn');
  const msg = document.getElementById('resend-note');
  if (!btn || !pending) return;
  const left = Math.max(0, Math.ceil(((pending.resendAt ?? 0) - Date.now()) / 1000));
  btn.disabled = left > 0;
  if (msg) msg.textContent = left > 0 ? t('Nie dotarło? Możesz wysłać ponownie za ' + left + ' s.', "Didn't arrive? You can send again in " + left + ' s.') : t('Sprawdź też folder spam.', 'Also check your spam folder.');
}

async function pollStatus() {
  const r = await get('/api/auth/email/status', { allow401: true });
  if (!r.ok) return;
  if (r.data.state === 'signed_in') return finish(r.data.returnTo);
  if (r.data.state === 'expired' || r.data.state === 'none' || r.data.state === 'used') {
    savePending(null);
    app.notice = { pl: 'Logowanie wygasło lub zostało zakończone. Zacznij od nowa.', en: 'The sign-in expired or was completed elsewhere. Start again.', type: 'pending' };
    render();
  }
}

onForm('sign-in', async (form, data) => {
  const email = String(data.get('email') ?? '').trim();
  const r = await post('/api/auth/email/start', { email, returnTo: currentTarget(), locale: app.lang });
  if (!r.ok) return formError(form, errorText(r.data), 'email');
  savePending({ email, expiresAt: r.data.expiresAt, resendAt: Date.now() + (r.data.resendAfterSec ?? 60) * 1000 });
  render();
});
onAction('resend-login', async () => {
  if (!pending) return;
  const btn = document.getElementById('resend-btn');
  if (btn) btn.disabled = true;
  const r = await post('/api/auth/email/start', { email: pending.email, returnTo: currentTarget(), locale: app.lang });
  if (!r.ok) {
    if (r.data?.error === 'resend_wait') savePending({ ...pending, resendAt: Date.now() + (r.data.retryAfterSec ?? 60) * 1000 });
    const msg = document.getElementById('resend-note');
    if (msg) msg.textContent = errorText(r.data);
    return;
  }
  savePending({ email: pending.email, expiresAt: r.data.expiresAt, resendAt: Date.now() + (r.data.resendAfterSec ?? 60) * 1000 });
  render();
});
onForm('code', async (form, data) => {
  const r = await post('/api/auth/email/code', { code: String(data.get('code') ?? '') });
  if (!r.ok) {
    if (['code_locked', 'code_expired', 'code_used', 'no_pending_login'].includes(r.data.error)) savePending(null);
    if (!pending) { app.notice = { pl: errorText(r.data), en: errorText(r.data), type: 'error' }; return render(); }
    return formError(form, errorText(r.data), 'code');
  }
  await finish(r.data.returnTo);
});
onAction('cancel-login', () => { savePending(null); render(); });

// ---- /auth/verify?t=... (opened from the email, often on another device) ----
async function verifyPage() {
  const token = new URLSearchParams(location.search).get('t') ?? '';
  const r = await get('/api/auth/link?t=' + encodeURIComponent(token), { allow401: true });
  const s = r.data?.state;
  const box = (h, body) => participantPage('<section class="panel center-card stack">' + '<h1 class="serif" tabindex="-1">' + h + '</h1>' + body + '</section>');
  if (s === 'used') return box(t('Link został już użyty', 'This link was already used'), '<p>' + t('Każdy link działa raz. Jeśli nie jesteś zalogowany, poproś o nowy.', 'Each link works once. If you are not signed in, request a new one.') + '</p><a class="btn primary" href="/">' + t('Przejdź do aukcji', 'Go to the auction') + '</a>');
  if (s === 'expired') return box(t('Link wygasł', 'This link expired'), '<p>' + t('Poproś o nowy link na stronie logowania.', 'Request a new link on the sign-in page.') + '</p><a class="btn primary" href="/">' + t('Zaloguj się ponownie', 'Sign in again') + '</a>');
  if (s !== 'valid') return box(t('Nieprawidłowy link', 'Invalid link'), '<p>' + t('Skopiuj cały link z wiadomości albo użyj kodu.', 'Copy the whole link from the message, or use the code.') + '</p>');
  return box(t('Potwierdź logowanie', 'Confirm sign-in'),
    '<p>' + t('Logowanie dla ', 'Sign-in for ') + '<strong>' + esc(r.data.email) + '</strong>, ' + t('zażądane ', 'requested ') + dateTime(r.data.requestedAt) + '.</p>' +
    (r.data.sameDevice ? '' : note(t('Logowanie rozpoczęto w innej przeglądarce lub na innym urządzeniu (np. telefonie). Po potwierdzeniu tamto urządzenie zaloguje się samo. Potwierdź tylko, jeśli to Ty.', 'The sign-in was started in another browser or device (for example your phone). After you confirm, that device signs in by itself. Confirm only if it was you.'), 'pending')) +
    '<form data-form="confirm-link" class="stack"><input type="hidden" name="token" value="' + esc(token) + '">' + submit(t('Potwierdzam, to ja', 'Yes, it was me')) + '</form>');
}
onForm('confirm-link', async (form, data) => {
  const r = await post('/api/auth/link/confirm', { token: String(data.get('token') ?? '') });
  if (!r.ok) return formError(form, errorText(r.data));
  await loadMe();
  if (r.data.sameDevice) return finish(r.data.returnTo);
  const main = document.getElementById('main');
  main.innerHTML = '<section class="panel center-card stack"><h1 class="serif" tabindex="-1">' + t('Gotowe', 'Done') + '</h1>' +
    note(t('Potwierdzono. Wróć do urządzenia, na którym zaczęto logowanie — zaloguje się samo w ciągu kilku sekund.', 'Confirmed. Go back to the device where you started — it will sign in within a few seconds.'), 'success') +
    '<p>' + t('Ta przeglądarka też jest zalogowana.', 'This browser is signed in too.') + '</p><a class="btn secondary" href="' + esc(r.data.returnTo) + '" data-action="leave-verify">' + t('Otwórz aukcję tutaj', 'Open the auction here') + '</a></section>';
  main.querySelector('h1').focus();
});
onAction('leave-verify', (_v, el) => { history.replaceState(null, '', el.getAttribute('href')); render(); });

registerRoute('sign-in', signInPage, { auth: 'public' });
registerRoute('verify', verifyPage, { auth: 'public' });
