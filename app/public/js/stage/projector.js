// Stage display. Ported from mock app.js:1594-1643. Polls /api/projector every second with ETag.
import { app, t, tr, esc, amount, photo, rulesLine, registerRoute, every, render } from '../core.js';

const text = (v) => (typeof v === 'string' ? v : v ? v[app.lang] || v.pl || v.name || v.title || '' : '');

function causeName() {
  const c = app.content?.cause;
  return (c && typeof c === 'object' && (c.name || c.title)) || text(c) || t('Beneficjent aukcji', 'Auction beneficiary');
}
function causeText() {
  const c = app.content?.cause;
  if (!c || typeof c !== 'object') return '';
  return c[app.lang] || c.summary || c.pl || '';
}

function stageHtml(d) {
  const lot = d.lot;
  const charity = d.charity ?? {};
  const closed = (d.auction?.canteenPhase ?? d.auction?.phase) === 'closed';
  const online = lot && (closed ? lot.handoffSource === 'online' : lot.highGrosz !== null && lot.highGrosz !== undefined);
  const shown = lot ? (closed ? lot.handoffGrosz : lot.highGrosz ?? lot.openingGrosz) : null;
  const shortLink = charity.shortUrl || charity.benevityUrl || '';
  const shortText = shortLink.replace(/^https?:\/\//, '');
  const image = lot ? photo(lot, 'stage-image') : '';
  const header = '<header class="row between"><span>' + t('Aukcja charytatywna · Licytacja na scenie', 'Charity auction · Live stage') + '</span>' +
    (lot ? '<span class="lot-number">' + t('Przedmiot ', 'Lot ') + '#' + esc(lot.number) + '</span>' : '') +
    '<span class="stage-offline" id="stage-offline" role="status" hidden></span></header>';
  const body = lot
    ? '<div class="stage-body' + (image ? '' : ' no-media') + '"><div class="stage-copy' + (tr(lot.title).length > 58 ? ' long-title' : '') + '"><div>' +
      '<h1>' + esc(tr(lot.title)) + '</h1>' +
      (tr(lot.fulfillment) ? '<p class="stage-terms">' + esc(tr(lot.fulfillment)) + '</p>' : '') +
      '</div><div><p class="stage-label">' + (online ? t('Najwyższa oferta online', 'Highest online bid') : t('Cena wywoławcza', 'Opening price')) + '</p>' +
      '<strong class="big-amount money">' + amount(shown) + '</strong>' +
      (online ? '<p class="stage-terms">' + t('Cena wywoławcza ', 'Opening price ') + amount(lot.openingGrosz) + '</p>' : '') +
      '</div></div>' + image + '</div>'
    : '<div class="stage-body no-media"><div class="stage-copy"><div><h1>' + t('Aukcja charytatywna', 'Charity auction') + '</h1>' +
      '<p class="stage-terms">' + esc(causeName()) + '</p>' + (causeText() ? '<p class="stage-terms">' + esc(causeText()) + '</p>' : '') + '</div>' +
      '<p class="stage-label">' + t('Oczekiwanie na przedmiot', 'Waiting for the next lot') + '</p></div></div>';
  const footer = '<footer class="stage-footer"><p>' + esc(rulesLine()) + '</p><div class="row"><div><strong>' + esc(causeName()) + '</strong><br>' +
    t('Wesprzyj: ', 'Support: ') + '<span class="stage-link">' + esc(shortText) + '</span></div>' +
    (charity.qrUrl ? '<img class="qr" src="' + esc(charity.qrUrl) + '" alt="' + t('Kod QR do wpłaty na cel charytatywny', 'QR code to support the charity') + '">' : '') + '</div></footer>';
  return '<main class="stage" id="main">' + header + body + footer + '</main>';
}

const clock = (d) => new Intl.DateTimeFormat(t('pl-PL', 'en-GB'), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Warsaw' }).format(d);
let version = null;
let data = null;
let lastOk = null;

async function poll() {
  let res;
  try {
    res = await fetch('/api/projector', { headers: { accept: 'application/json', ...(version ? { 'if-none-match': '"' + version + '"' } : {}) }, credentials: 'same-origin', cache: 'no-cache' });
  } catch { return offline(); }
  if (res.status === 401) { app.me = { signedIn: false }; return render(); }
  if (res.status === 304) { lastOk = new Date(); return online(); }
  if (!res.ok) return offline();
  let d;
  try { d = await res.json(); } catch { return offline(); }
  lastOk = new Date();
  if (String(d.version) !== version) {
    version = String(d.version);
    data = d;
    const root = document.getElementById('app');
    if (root && location.hash.startsWith('#projector')) root.innerHTML = stageHtml(d);
  }
  online();
}
function online() { const el = document.getElementById('stage-offline'); if (el) el.hidden = true; }
function offline() {
  const el = document.getElementById('stage-offline');
  if (!el) return;
  el.hidden = false;
  el.textContent = t('offline – ostatnia aktualizacja ', 'offline – last update ') + (lastOk ? clock(lastOk) : '—');
}

registerRoute('projector', async () => {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'en' || q === 'pl') { app.lang = q; document.documentElement.lang = q; }
  version = null;
  let first;
  try {
    const res = await fetch('/api/projector', { headers: { accept: 'application/json' }, credentials: 'same-origin', cache: 'no-cache' });
    if (res.status === 401) { app.me = { signedIn: false }; return '<main class="stage" id="main"><div class="stage-body no-media"><div class="stage-copy"><h1>' + t('Zaloguj się, aby uruchomić projektor', 'Sign in to start the projector') + '</h1></div></div></main>'; }
    first = await res.json();
    version = String(first.version);
    lastOk = new Date();
  } catch {
    return '<main class="stage" id="main"><div class="stage-body no-media"><div class="stage-copy"><h1>' + t('Brak połączenia', 'No connection') + '</h1></div></div><p class="stage-offline" id="stage-offline" role="status">' + t('offline', 'offline') + '</p></main>';
  }
  data = first;
  every(1000, poll);
  return stageHtml(first);
}, { auth: 'user', bare: true });
