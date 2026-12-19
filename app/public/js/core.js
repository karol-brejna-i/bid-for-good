// Shared front-end core (owned by the lead engineer). Surfaces import from here and keep
// their own copy inline as t(pl, en) pairs.
export const LANGUAGE_KEY = 'auction-language';
export const app = {
  me: null, // { signedIn, user, roles, csrf }
  config: null,
  content: null,
  lang: localStorage.getItem(LANGUAGE_KEY) === 'en' ? 'en' : 'pl',
  notice: null,
  filters: { category: 'all', status: 'all' },
  lastLots: null, // last participant catalog selection, for prev/next
  version: undefined, // undefined = pending, null = unavailable, else { tag, commit, dirty }
};

export const t = (pl, en) => (app.lang === 'pl' ? pl : en);
export const tr = (o) => (o ? o[app.lang] || o.pl || '' : '');
export const locale = () => t('pl-PL', 'en-GB');
const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (s) => escapeMap[s]);
export const isOrganizer = () => !!app.me?.roles?.includes('organizer');
export const isOwner = () => !!app.me?.roles?.includes('owner');
export const route = () => location.hash.slice(1).split('/').filter(Boolean).map(decodeURIComponent);

export function amount(grosz) {
  if (grosz === null || grosz === undefined) return '—';
  return new Intl.NumberFormat(locale(), { style: 'currency', currency: 'PLN', minimumFractionDigits: grosz % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(grosz / 100);
}
export function inputAmount(grosz) {
  const n = String(grosz / 100);
  return t(n.replace('.', ','), n);
}
/** "70", "70,00", "70.5" -> grosz; null when not a valid amount. */
export function parseAmount(input) {
  const v = String(input ?? '').trim().replace(/\s/g, '');
  if (!/^\d{1,6}(?:[.,]\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v.replace(',', '.')) * 100);
}
const TZ = 'Europe/Warsaw';
export function dateTime(iso, opts = {}) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ, ...opts }).format(new Date(iso));
}
export const timeOnly = (iso) => dateTime(iso, { day: undefined, month: undefined });
/** ISO -> "YYYY-MM-DDTHH:MM" in Warsaw time, for datetime-local inputs. */
export function toWarsawInput(iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute;
}
/** "YYYY-MM-DDTHH:MM" in Warsaw time -> ISO with the right offset (handles CET/CEST). */
export function fromWarsawInput(local) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const guess = new Date(local + ':00Z');
  for (const off of [60, 120, 0]) {
    const cand = new Date(guess.getTime() - off * 60000);
    if (toWarsawInput(cand.toISOString()) === local) return cand.toISOString();
  }
  return null;
}

// ---- API ------------------------------------------------------------------
export async function api(method, path, body, opts = {}) {
  const headers = { accept: 'application/json' };
  if (app.me?.csrf) headers['x-csrf-token'] = app.me.csrf;
  let payload;
  if (body instanceof Blob) { payload = body; headers['content-type'] = body.type || 'application/octet-stream'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  let res;
  try {
    res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin', signal: opts.signal });
  } catch (e) {
    return { ok: false, status: 0, data: { error: 'network_error' }, networkError: true };
  }
  let data = null;
  try { data = await res.json(); } catch { data = {}; }
  if (res.status === 401 && app.me?.signedIn && !opts.allow401) { app.me = { signedIn: false }; }
  return { ok: res.ok, status: res.status, data };
}
export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b = {}) => api('POST', p, b);

export async function loadMe() {
  const r = await get('/api/me', { allow401: true });
  app.me = r.ok ? r.data : { signedIn: false };
  return app.me;
}

/** Human text for API error codes. Surfaces may add their own before falling back to this. */
export function errorText(data) {
  const code = data?.error;
  const m = {
    network_error: t('Brak połączenia. Sprawdź sieć i spróbuj ponownie.', 'No connection. Check the network and try again.'),
    bid_too_low: t('Oferta jest za niska. Minimalna oferta to ' + amount(data?.minimumGrosz) + '.', 'The bid is too low. The minimum bid is ' + amount(data?.minimumGrosz) + '.'),
    whole_pln_only: t('Podaj pełne złote, bez groszy.', 'Enter whole złoty, without grosz.'),
    invalid_amount: t('Podaj kwotę w PLN, np. 70.', 'Enter an amount in PLN, e.g. 70.'),
    bid_too_high: t('Kwota jest zbyt wysoka. Sprawdź, czy nie ma literówki.', 'The amount is too high. Check for a typo.'),
    window_closed: t('Licytacja online jest zamknięta. Oferta nie została przyjęta.', 'Online bidding is closed. The bid was not accepted.'),
    window_paused: t('Licytacja online jest wstrzymana. Oferta nie została przyjęta.', 'Online bidding is paused. The bid was not accepted.'),
    window_before_open: t('Licytacja online jeszcze się nie rozpoczęła.', 'Online bidding has not started yet.'),
    lot_unavailable: t('Ten fant nie przyjmuje już ofert online.', 'This lot no longer takes online bids.'),
    idempotency_conflict: t('Ta próba została już użyta dla innej kwoty. Wyślij ofertę ponownie.', 'This attempt was already used for a different amount. Submit the bid again.'),
    sign_in_required: t('Zaloguj się, aby kontynuować.', 'Sign in to continue.'),
    organizer_only: t('Tylko dla organizatorów.', 'Organizers only.'),
    owner_only: t('Tylko dla właścicieli systemu.', 'System owners only.'),
    csrf_token_invalid: t('Sesja wygasła. Odśwież stronę.', 'Your session expired. Refresh the page.'),
    stale_version: t('Ktoś inny zmienił te dane. Odśwież i spróbuj ponownie.', 'Someone else changed this. Refresh and try again.'),
    email_domain_not_allowed: t('Użyj służbowego adresu w domenie @' + (app.config?.allowedEmailDomain ?? '') + '.', 'Use your corporate address in the @' + (app.config?.allowedEmailDomain ?? '') + ' domain.'),
    invalid_email: t('Podaj poprawny adres e-mail.', 'Enter a valid email address.'),
    mail_unavailable: t('Nie udało się teraz wysłać e-maila z kodem. Spróbuj ponownie za kilka minut albo zgłoś się do organizatorów.', 'The sign-in email could not be sent right now. Try again in a few minutes or ask the organizers.'),
    resend_wait: t('Link został już wysłany. Sprawdź pocztę (także spam). Kolejny możesz poprosić za ' + (data?.retryAfterSec ?? 60) + ' s.', 'A link was just sent. Check your inbox (and spam). You can request another in ' + (data?.retryAfterSec ?? 60) + ' s.'),
    too_many_requests: t('Zbyt wiele prób. Odczekaj kilka minut.', 'Too many attempts. Wait a few minutes.'),
    password_invalid: t('Nieprawidłowy e-mail lub hasło organizatora.', 'Wrong email or organizer password.'),
    code_invalid: t('Nieprawidłowy kod. Pozostało prób: ' + (data?.remaining ?? 0) + '.', 'Wrong code. Attempts left: ' + (data?.remaining ?? 0) + '.'),
    code_locked: t('Zbyt wiele błędnych kodów. Wyślij nowy kod.', 'Too many wrong codes. Request a new code.'),
    code_expired: t('Kod wygasł. Wyślij nowy.', 'The code expired. Request a new one.'),
    code_used: t('Ten kod został już użyty.', 'This code was already used.'),
    link_expired: t('Link wygasł. Poproś o nowy.', 'The link expired. Request a new one.'),
    link_used: t('Link został już użyty.', 'The link was already used.'),
    no_pending_login: t('Brak aktywnego logowania w tej przeglądarce. Zacznij od nowa.', 'No sign-in is in progress in this browser. Start again.'),
    window_already_closed: t('Licytacja online jest już zamknięta.', 'Online bidding is already closed.'),
    confirmation_required: t('Potwierdź zamknięcie.', 'Confirm the close.'),
    pricing_locked_after_first_bid: t('Ceny są zablokowane po pierwszej ofercie.', 'Prices are locked after the first bid.'),
    price_locked_after_first_bid: t('Cena wywoławcza jest zablokowana po pierwszej ofercie.', 'The opening price is locked after the first bid.'),
    price_locked_after_close: t('Cena wywoławcza jest zablokowana po zamknięciu licytacji online.', 'The opening price is locked after online bidding closes.'),
    lot_online_only: t('Ten fant jest tylko online, nie bierze udziału w licytacji w kantynie.', 'This lot is online-only and is not part of the canteen auction.'),
    canteen_closed: t('Licytacja online fantów z kantyny jest już zamknięta.', 'Online bidding for canteen lots is already closed.'),
    lot_closed: t('Licytacja online tego fantu jest już zamknięta.', 'Online bidding for this lot is already closed.'),
    canteen_already_closed: t('Fanty z kantyny są już zamknięte.', 'Canteen lots are already closed.'),
    canteen_close_after_online_close: t('Zamknięcie fantów z kantyny nie może być późniejsze niż zamknięcie online.', 'The canteen close cannot be later than the online close.'),
    invalid_scope: t('Nieprawidłowy zakres zamknięcia.', 'Invalid close scope.'),
    invalid_channel: t('Nieprawidłowy tryb fantu.', 'Invalid lot mode.'),
    invalid_lots: t('Nieprawidłowa lista fantów.', 'Invalid list of lots.'),
    at_least_two_owners: t('Muszą pozostać co najmniej dwie osoby z rolą właściciela systemu.', 'At least two system owners must remain.'),
  };
  return m[code] ?? t('Coś poszło nie tak (' + (code ?? 'error') + ').', 'Something went wrong (' + (code ?? 'error') + ').');
}

// ---- notices and building blocks (mock app.js:111-200) -------------------
export function message(pl, en, type = 'success') { app.notice = { pl, en, type }; }
export function note(text, type = '', id = '') {
  return '<p class="note ' + type + '"' + (id ? ' id="' + id + '"' : '') + ' role="' + (type === 'error' ? 'alert' : 'status') + '">' + esc(text) + '</p>';
}
export function flash() {
  const n = app.notice;
  app.notice = null;
  return n ? note(t(n.pl, n.en), n.type) : '';
}
export function heading(label, supporting = '', serif = false) {
  return '<div class="heading"><h1' + (serif ? ' class="serif"' : '') + ' tabindex="-1">' + esc(label) + '</h1>' + (supporting ? '<p class="muted">' + esc(supporting) + '</p>' : '') + '</div>';
}
export const badge = (label, type = '') => '<span class="badge ' + type + '">' + esc(label) + '</span>';
export const button = (label, action, value = '', variant = '') =>
  '<button type="button" class="btn ' + variant + '" data-action="' + action + '" data-value="' + esc(value) + '">' + esc(label) + '</button>';
export function link(label, destination, variant = '', newTab = false) {
  const href = destination.startsWith('/') || destination.startsWith('http') ? destination : '#' + destination;
  return '<a class="btn ' + variant + '" href="' + esc(href) + '"' + (newTab ? ' target="_blank" rel="noopener"' : '') + '>' + esc(label) + '</a>';
}
export const submit = (label, variant = 'primary') => '<button class="btn ' + variant + '" type="submit">' + esc(label) + '</button>';
export const selectOptions = (options, current) =>
  options.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === current ? ' selected' : '') + '>' + esc(l) + '</option>').join('');
export function table(headers, rows, caption = '') {
  return '<div class="scroll-table" tabindex="0"><table>' + (caption ? '<caption class="small muted">' + esc(caption) + '</caption>' : '') +
    '<thead><tr>' + headers.map((h) => '<th scope="col">' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' +
    rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}
export function categoryName(key) {
  const c = (app.content?.categories ?? []).find((x) => x.key === key);
  if (c) return t(c.pl, c.en);
  return { item: t('Przedmiot', 'Item'), service: t('Usługa / doświadczenie', 'Service / experience') }[key] ?? key;
}
export const rulesLine = () => t('Dobrowolna aukcja charytatywna. Wygrywa najwyższa oferta.', 'Voluntary charity auction. The highest bid wins.');
export function photo(lot, className = '') {
  if (!lot.imageUrl) return '';
  const label = tr(lot.title);
  return '<img class="' + className + '" src="' + esc(lot.imageUrl) + '" alt="' + esc(lot.sample ? t('Ilustracja: ', 'Illustration: ') + label : label) + '">';
}
export function phaseLabel(phase) {
  return { open: t('Otwarta', 'Open'), paused: t('Wstrzymana', 'Paused'), closed: t('Zamknięta', 'Closed'), before_open: t('Jeszcze nieotwarta', 'Not open yet') }[phase] ?? phase;
}

// ---- page chrome (mock app.js:268-370) ----------------------------------
function languagePicker() {
  return '<div class="language" role="group" aria-label="' + t('Język', 'Language') + '">' +
    ['pl', 'en'].map((c) => '<button type="button" data-action="language" data-value="' + c + '" lang="' + c + '" aria-label="' + (c === 'pl' ? 'Polski' : 'English') + '" aria-pressed="' + (c === app.lang) + '">' + c.toUpperCase() + '</button>').join('') + '</div>';
}
export function chrome(parts) {
  const admin = parts[0] === 'admin';
  const items = admin
    ? [['admin/bidding', t('Panel organizatora', 'Organizer')], ['catalog', t('Widok uczestnika', 'Participant view')]]
    : [['catalog', t('Katalog', 'Catalog')], ['wins', t('Moje wygrane', 'My wins')], ['cause', t('Cel aukcji', 'The cause')], ['rules', t('Zasady', 'Rules')]];
  if (!admin && isOrganizer()) items.push(['admin/bidding', t('Organizator', 'Organizer')]);
  const current = (href) => {
    const [h] = href.split('/');
    if (admin) return h === 'admin';
    return parts[0] === h || (h === 'catalog' && (parts.length === 0 || ['lot', 'donor'].includes(parts[0])));
  };
  const nav = '<nav aria-label="' + t('Aukcja', 'Auction') + '">' + items.map(([href, label]) => '<a href="#' + href + '"' + (current(href) ? ' aria-current="page"' : '') + '>' + esc(label) + '</a>').join('') + '</nav>';
  const account = app.me?.signedIn
    ? '<div class="account small"><span class="muted">' + esc(app.me.user.name || app.me.user.email) + '</span> ' + '<button type="button" class="link-button" data-action="sign-out">' + t('Wyloguj', 'Sign out') + '</button></div>'
    : '';
  const env = app.config?.devTools ? '<div class="demo-bar"><div class="wrap"><span class="demo-title">' + t('Środowisko testowe · dane syntetyczne', 'Test environment · synthetic data') + '</span><nav aria-label="' + t('Narzędzia testowe', 'Test tools') + '"><a href="/dev/outbox" target="_blank" rel="noopener">' + t('Skrzynka testowa ↗', 'Test outbox ↗') + '</a></nav></div></div>' : '';
  return '<a class="skip" href="#main" data-action="skip">' + t('Przejdź do treści', 'Skip to content') + '</a>' + env +
    '<header class="site-head"><div class="wrap"><a class="wordmark" href="#catalog">' + t('Aukcja charytatywna', 'Charity auction') + '</a>' + (app.me?.signedIn ? nav : '') + languagePicker() + account + '</div></header>';
}
/** Footer version text: '' while pending, 'unavailable' text for any failure or invalid payload. */
export function versionLabel(v) {
  if (v === undefined) return '';
  const unavailable = t('Wersja niedostępna', 'Version unavailable');
  if (!v || typeof v !== 'object') return unavailable;
  const { tag, commit, dirty } = v;
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) return unavailable;
  if (tag !== null && !(typeof tag === 'string' && /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag))) return unavailable;
  if (typeof dirty !== 'boolean') return unavailable;
  const short = commit.slice(0, 12);
  return t('Wersja ', 'Version ') + (tag ? tag + ' \u00b7 ' + short : 'git-' + short) + (dirty ? '+dirty' : '');
}
/** Fetches /api/version once per page load; updates footer nodes in place (no re-render). Never throws. */
export async function loadVersion() {
  try {
    const r = await get('/api/version', { allow401: true });
    app.version = r.ok && r.data && typeof r.data === 'object' ? r.data : null;
  } catch { app.version = null; }
  const label = versionLabel(app.version);
  document.querySelectorAll('[data-app-version]').forEach((n) => { n.textContent = label; });
}
export function foot() {
  return '<footer class="footer"><div class="wrap"><span>' + rulesLine() + '</span><a href="#rules">' + t('Zasady aukcji', 'Auction rules') + '</a><span class="app-version" data-app-version>' + esc(versionLabel(app.version)) + '</span></div></footer>';
}
export const participantPage = (content, className = '') => '<main tabindex="-1" id="main" class="wrap main ' + className + '">' + content + '</main>' + foot();

// ---- routing and event registries ----------------------------------------
const routes = new Map(); // first hash segment -> { render, auth: 'public'|'user'|'organizer', bare }
const actions = new Map();
const forms = new Map();
const cleanups = [];
export function registerRoute(name, render, opts = {}) { routes.set(name, { render, auth: opts.auth ?? 'user', bare: !!opts.bare }); }
export function onAction(name, fn) { actions.set(name, fn); }
export function onForm(name, fn) { forms.set(name, fn); }
/** Timers/listeners for the current page; cleared on the next render. */
export function onLeave(fn) { cleanups.push(fn); }
export function every(ms, fn) { const id = setInterval(fn, ms); onLeave(() => clearInterval(id)); }

export function go(destination) {
  if (location.hash === '#' + destination) render();
  else location.hash = destination;
}

let renderSeq = 0;
let lastRouteKey = null;
export async function render() {
  const seq = ++renderSeq;
  while (cleanups.length) { try { cleanups.pop()(); } catch { /* ignore */ } }
  document.documentElement.lang = app.lang;
  const root = document.getElementById('app');
  let parts = route();
  if (location.pathname === '/auth/verify') parts = ['verify'];
  const name = parts[0] ?? 'catalog';
  const r = routes.get(name) ?? routes.get('catalog');
  let html;
  try {
    if (r.auth !== 'public' && !app.me?.signedIn) html = await routes.get('sign-in').render(parts);
    else if (r.auth === 'organizer' && !isOrganizer()) html = participantPage(heading(t('Brak dostępu', 'No access'), t('Ta część jest tylko dla organizatorów.', 'This area is for organizers only.')));
    else html = await r.render(parts);
  } catch (e) {
    console.error(e);
    html = participantPage(heading(t('Nie udało się wczytać strony', 'The page could not be loaded')) + note(t('Odśwież stronę albo spróbuj za chwilę.', 'Refresh the page or try again shortly.'), 'error'));
  }
  if (seq !== renderSeq) return; // a newer render started
  if (!app.me?.signedIn && r.auth !== 'public' && !html.includes('<main')) html = participantPage(html);
  root.innerHTML = (r.bare ? '' : chrome(parts)) + html;
  const key = parts.join('/');
  const firstRender = lastRouteKey === null;
  if (key !== lastRouteKey) {
    lastRouteKey = key;
    if (firstRender) return; // keep the natural tab order on first load (skip link first)
    const h1 = root.querySelector('h1');
    if (h1 && document.activeElement === document.body) h1.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  const autofocus = root.querySelector('[data-autofocus]');
  if (autofocus) autofocus.focus();
}

/** Re-renders only if the user is not typing in a form on this page. */
export function softRefresh() {
  const a = document.activeElement;
  if (a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) && a.value) return;
  render();
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const fn = actions.get(el.dataset.action);
  if (!fn) return;
  e.preventDefault();
  await fn(el.dataset.value, el, e);
});
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  const fn = forms.get(form.dataset.form);
  if (!fn) return;
  e.preventDefault();
  const btn = form.querySelector('[type=submit]');
  if (btn) btn.disabled = true;
  try { await fn(form, new FormData(form), e); } finally { if (btn && btn.isConnected) btn.disabled = false; }
});
document.addEventListener('change', (e) => {
  const sel = e.target.closest('[data-filter]');
  if (sel) { app.filters[sel.dataset.filter] = sel.value; render(); }
});

onAction('language', (code) => { app.lang = code === 'en' ? 'en' : 'pl'; localStorage.setItem(LANGUAGE_KEY, app.lang); render(); });
onAction('skip', () => document.getElementById('main')?.focus());
onAction('sign-out', async () => { await post('/api/auth/logout'); app.me = { signedIn: false }; go('catalog'); });

/** Inline form error helpers (keep user input; link the message with aria-describedby). */
export function formError(form, text, fieldName) {
  let box = form.querySelector('.form-error');
  if (!box) { box = document.createElement('p'); box.className = 'note error form-error'; box.setAttribute('role', 'alert'); box.id = 'err-' + Math.random().toString(36).slice(2); form.prepend(box); }
  box.textContent = text;
  if (fieldName) {
    const f = form.elements[fieldName];
    if (f && f.setAttribute) { f.setAttribute('aria-invalid', 'true'); f.setAttribute('aria-describedby', ((f.getAttribute('aria-describedby') || '') + ' ' + box.id).trim()); f.focus(); }
  }
}
