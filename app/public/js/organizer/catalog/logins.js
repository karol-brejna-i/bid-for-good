// Organizer: report of every sign-in email sent. Sorting and filtering happen in the browser on the loaded rows.
import { t, esc, note, heading, badge, table, get, errorText, dateTime, onAction } from '../../core.js';
import { registerAdminSection } from '../shell.js';

let rows = [];
const view = { q: '', status: '', who: '', key: 'at', dir: 'desc' };

const STATUS = {
  signed_in: () => t('Zalogowano', 'Signed in'),
  pending: () => t('Oczekuje', 'Pending'),
  expired: () => t('Wygasło', 'Expired'),
};
const COLUMNS = [
  ['at', () => t('Wysłano', 'Sent')],
  ['email', () => t('E-mail', 'Email')],
  ['name', () => t('Osoba', 'Person')],
  ['who', () => t('Konto', 'Account')],
  ['status', () => t('Status', 'Status')],
  ['method', () => t('Metoda', 'Method')],
  ['provider', () => t('Dostawca poczty', 'Mail provider')],
];
const whoOf = (r) => (r.newUser === null ? '' : r.newUser ? 'new' : 'returning');
const val = (r, key) => (key === 'who' ? whoOf(r) : r[key] ?? '');

function visible() {
  const q = view.q.trim().toLowerCase();
  const out = rows.filter((r) =>
    (!view.status || r.status === view.status) && (!view.who || whoOf(r) === view.who) &&
    (!q || (r.email + ' ' + r.name).toLowerCase().includes(q)));
  const sign = view.dir === 'asc' ? 1 : -1;
  return out.sort((a, b) => sign * String(val(a, view.key)).localeCompare(String(val(b, view.key)), undefined, { numeric: true }));
}

function tableHtml() {
  const list = visible();
  const sorters = '<div class="actions" role="group" aria-label="' + esc(t('Sortuj według', 'Sort by')) + '">' + COLUMNS.map(([k, label]) =>
    '<button type="button" class="btn ghost" data-action="logins-sort" data-value="' + k + '"' +
    (view.key === k ? ' aria-pressed="true"' : '') + '>' + esc(label() + (view.key === k ? (view.dir === 'asc' ? ' ▲' : ' ▼') : '')) + '</button>').join('') + '</div>';
  const body = list.map((r) => [
    esc(dateTime(r.at, { second: '2-digit' })),
    esc(r.email),
    esc(r.name),
    r.newUser === null ? '<span class="muted">—</span>' : r.newUser ? badge(t('Nowe', 'New'), 'success') : badge(t('Powracające', 'Returning')),
    badge(STATUS[r.status]?.() ?? r.status, r.status === 'signed_in' ? 'success' : ''),
    esc(r.method ? (r.method === 'link' ? t('link', 'link') : t('kod', 'code')) : '—'),
    esc(r.provider ?? '—'),
  ]);
  const counts = t('Pokazano ' + list.length + ' z ' + rows.length + '.', 'Showing ' + list.length + ' of ' + rows.length + '.');
  return sorters + '<p class="small muted" role="status">' + esc(counts) + '</p>' +
    table(COLUMNS.map(([, label]) => label()), body, t('Wysłane e-maile z logowaniem, od najnowszych.', 'Sign-in emails sent.'));
}

async function logins() {
  const r = await get('/api/admin/logins');
  if (!r.ok) return note(errorText(r.data), 'error');
  rows = r.data.logins;
  const opt = (v, label, cur) => '<option value="' + v + '"' + (cur === v ? ' selected' : '') + '>' + esc(label) + '</option>';
  return heading(t('Logowania', 'Logins'), t('Każdy wysłany e-mail z logowaniem. „Nowe” oznacza adres bez konta w chwili wysłania.', 'Every sign-in email sent. “New” means the address had no account when the email went out.')) +
    '<div class="stack"><div class="panel stack"><div class="fields">' +
    '<label>' + t('Szukaj (e-mail lub osoba)', 'Search (email or person)') + '<input type="search" data-logins="q" value="' + esc(view.q) + '" autocomplete="off"></label>' +
    '<label>' + t('Status', 'Status') + '<select data-logins="status">' + opt('', t('Wszystkie', 'All'), view.status) +
    Object.keys(STATUS).map((k) => opt(k, STATUS[k](), view.status)).join('') + '</select></label>' +
    '<label>' + t('Konto', 'Account') + '<select data-logins="who">' + opt('', t('Wszystkie', 'All'), view.who) +
    opt('new', t('Nowe', 'New'), view.who) + opt('returning', t('Powracające', 'Returning'), view.who) + '</select></label>' +
    '</div></div><div id="logins-table" class="stack">' + tableHtml() + '</div></div>';
}

const redraw = () => { const el = document.getElementById('logins-table'); if (el) el.innerHTML = tableHtml(); };
document.addEventListener('input', (e) => {
  const f = e.target.closest?.('[data-logins]');
  if (!f) return;
  view[f.dataset.logins] = f.value;
  redraw();
});
document.addEventListener('change', (e) => {
  const f = e.target.closest?.('[data-logins]');
  if (!f) return;
  view[f.dataset.logins] = f.value;
  redraw();
});
onAction('logins-sort', (key) => {
  view.dir = view.key === key && view.dir === 'asc' ? 'desc' : 'asc';
  view.key = key;
  redraw();
});

registerAdminSection('logins', () => t('Logowania', 'Logins'), logins, 80);
