// Participant catalog and lot detail with the online bid form. Ported from mock app.js:368-617.
import { app, t, tr, esc, amount, inputAmount, parseAmount, dateTime, note, flash, heading, badge, link, submit, selectOptions,
  categoryName, photo, participantPage, registerRoute, onForm, onAction, get, post, errorText, render, every, softRefresh, message } from '../core.js';

let auction = null;
export const getAuction = () => auction;

/** "pt 18.12, 16:00" in Warsaw time. */
export function shortDay(iso) {
  if (!iso) return '—';
  const p = Object.fromEntries(new Intl.DateTimeFormat(app.lang === 'en' ? 'en-GB' : 'pl-PL', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Warsaw' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return String(p.weekday).replace(/\.$/, '') + ' ' + p.day + '.' + p.month + ', ' + p.hour + ':' + p.minute;
}
const isCanteen = (lot) => lot.mode === 'stage' || lot.mode === 'paper';

/** The close that applies to one lot, as one line. */
export function lotCloseLine(lot) {
  const canteen = isCanteen(lot);
  if (lot.closed) return canteen ? t('Licytacja online zamknięta — dalej na stołówce', 'Online bidding closed — continues at the canteen') : t('Licytacja zakończona', 'Bidding has ended');
  const when = shortDay(lot.closesAt);
  return canteen ? t('Online do ' + when + ', potem licytacja na stołówce', 'Online until ' + when + ', then bidding at the canteen') : t('Licytacja online do ' + when, 'Online bidding until ' + when);
}

export function phaseNotice(a = auction) {
  if (!a) return '';
  const cp = a.canteenPhase ?? a.phase;
  const tz = ' · ' + t('czas Warszawy', 'Warsaw time');
  if (a.phase === 'closed') return note(t('Licytacja online jest zamknięta. Fanty ze stołówki licytujemy dalej na miejscu, od najwyższej oferty online.',
    'Online bidding is closed. Canteen lots continue in person, starting from the highest online bid.'));
  if (a.phase === 'before_open') return note(t('Licytacja online zacznie się ', 'Online bidding starts ') + dateTime(a.opensAt) + tz, 'pending');
  if (a.phase === 'paused') return note(t('Licytacja online jest chwilowo wstrzymana. Oferty wrócą po wznowieniu.', 'Online bidding is temporarily paused. Bidding resumes when organizers reopen it.'), 'pending');
  if (cp === 'closed') return note(t('Fanty na stołówkę: licytacja online zamknięta, dalej na stołówce. Fanty tylko online: licytacja do ' + shortDay(a.closesAt) + '.',
    'Canteen lots: online bidding closed, continuing at the canteen. Online-only lots: bidding until ' + shortDay(a.closesAt) + '.'), 'success');
  // Normal open state: no banner. Per-lot close times are shown on each lot (lotCloseLine).
  return '';
}

/** Quick-bid amounts for the lot page: [{ label, grosz, opening }], capped at maxGrosz. */
export function quickBidAmounts(lot, incrementGrosz, maxGrosz) {
  const list = lot.highGrosz !== null && lot.highGrosz !== undefined
    ? [1, 2, 5].map((k) => ({ label: '+' + (incrementGrosz * k) / 100, grosz: lot.highGrosz + incrementGrosz * k, opening: false }))
    : [{ label: t('Cena wywoławcza', 'Opening price'), grosz: lot.openingGrosz, opening: true },
      ...[1, 2].map((k) => ({ label: '+' + (incrementGrosz * k) / 100, grosz: lot.openingGrosz + incrementGrosz * k, opening: false }))];
  return list.filter((q) => q.grosz <= maxGrosz);
}

function statusOf(lot) { return lot.outcome ?? 'available'; }
function outcomeLabel(lot) {
  if (lot.outcome) return lot.outcome === 'sold' ? t('Sprzedano', 'Sold') : t('Nie sprzedano', 'Unsold');
  if (lot.closed) return isCanteen(lot) ? t('Dalsza licytacja w stołówce', 'Bidding continues in the canteen') : t('Licytacja zakończona', 'Bidding has ended');
  if (auction?.phase === 'open') return t('Licytacja online', 'Online bidding');
  if (auction?.phase === 'before_open') return t('Licytacja jeszcze nie ruszyła', 'Bidding not open yet');
  return t('Licytacja wstrzymana', 'Bidding paused');
}
function mainAmount(lot) {
  if (lot.outcome === 'sold') return [t('Wygrana oferta', 'Winning bid'), lot.pledgeGrosz];
  if (lot.highGrosz !== null) return [t('Najwyższa oferta online', 'Highest online bid'), lot.highGrosz];
  return [t('Cena wywoławcza', 'Opening price'), lot.openingGrosz];
}

export function filteredLots(lots) {
  const f = app.filters;
  return lots.filter((l) => (f.category === 'all' || l.category === f.category) && (f.status === 'all' || f.status === statusOf(l)));
}

export function causeSummary() {
  const c = app.content?.cause;
  if (!c) return '';
  return '<section class="panel cause-card row between" aria-labelledby="cause-title"><div class="row"><img class="cause-logo" src="/assets/auction-icon.svg" alt="" width="56" height="56"><div><p class="small muted">' +
    t('Cel aukcji', 'The cause') + '</p><h2 id="cause-title">' + esc(c.name) + '</h2><p class="small">' + esc(app.lang === 'en' ? c.summary_en : c.summary_pl) + '</p></div></div>' + link(t('Poznaj cel', 'About the cause'), 'cause', 'secondary') + '</section>';
}

// ---- one-button bid on catalog cards ----------------------------------------
let cardBid = null; // { number, grosz, expiresAt, sending }
const cardResults = new Map(); // number -> { kind: 'accepted'|'too_low'|'unknown'|'error'|'changed', text, grosz }
let cardTimer = null;
const CARD_CONFIRM_MS = 8000;

function clearCardTimer() { if (cardTimer) { clearTimeout(cardTimer); cardTimer = null; } }
function dropCardBid() { clearCardTimer(); cardBid = null; }
const onCatalog = () => !!document.querySelector('.lot-card');

function cardOffer(lot) {
  return lot.biddable && !lot.you.highest && !lot.outcome && auction && lot.minimumGrosz <= auction.maxBidGrosz;
}

/** Re-applies card state against fresh lot data. Never touches a bid in flight. */
function reconcileCards(lots) {
  if (!cardBid || cardBid.sending) return;
  const lot = lots.find((l) => l.number === cardBid.number);
  if (!lot || !cardOffer(lot)) return dropCardBid();
  if (lot.minimumGrosz !== cardBid.grosz) {
    cardResults.set(lot.number, { kind: 'changed', text: t('Cena się zmieniła', 'The price changed') });
    dropCardBid();
  } else if (cardBid.expired) dropCardBid();
}

function cardActions(lot) {
  const confirming = cardBid?.number === lot.number;
  const res = cardResults.get(lot.number);
  const open = cardOffer(lot) && !confirming && !(res && (res.kind === 'unknown' || res.kind === 'error'));
  const view = link(t('Zobacz przedmiot', 'View lot'), 'lot/' + lot.number, 'ghost');
  const num = esc(lot.number);
  if (confirming) {
    const dis = cardBid.sending ? ' disabled' : '';
    return '<div class="card-actions">' + view + '</div><div class="card-confirm">' +
      '<button type="button" class="btn secondary" data-action="card-bid-cancel" data-value="' + num + '"' + dis + '>' + t('Anuluj', 'Cancel') + '</button>' +
      '<button type="button" class="btn primary" data-action="card-bid-confirm" data-value="' + num + '"' + dis + '>' + t('Potwierdź: ', 'Confirm: ') + amount(cardBid.grosz) + '</button></div>';
  }
  return '<div class="card-actions">' + view + (open ? '<button type="button" class="btn primary card-bid" data-action="card-bid" data-value="' + num + '">' + t('Licytuj ', 'Bid ') + amount(lot.minimumGrosz) + '</button>' : '') + '</div>';
}

function cardStatus(lot) {
  const res = cardResults.get(lot.number);
  let inner = '';
  if (cardBid?.number === lot.number) {
    inner = cardBid.sending ? t('Wysyłamy ofertę…', 'Sending your bid…') : t('Potwierdź ofertę ', 'Confirm your bid of ') + amount(cardBid.grosz) + t(' albo anuluj.', ' or cancel.');
  } else if (res) {
    inner = esc(res.text) + (res.kind === 'unknown' ? ' <a href="#lot/' + encodeURIComponent(lot.number) + '">' + esc(t('Sprawdź na stronie fantu', 'Check on the lot page')) + '</a>' : '');
  }
  const cls = res && cardBid?.number !== lot.number && (res.kind === 'too_low' || res.kind === 'error' || res.kind === 'unknown') ? ' card-status-error' : '';
  return '<p class="small card-status' + cls + '" role="status" data-testid="card-status-' + esc(lot.number) + '">' + inner + '</p>';
}

function lotCard(lot) {
  const [label, value] = mainAmount(lot);
  const desc = tr(lot.description);
  const href = '#lot/' + encodeURIComponent(lot.number);
  return '<article class="lot-card">' + (lot.imageUrl ? '<a class="lot-card-image" href="' + esc(href) + '" tabindex="-1" aria-hidden="true">' + photo(lot) + '</a>' : '') + '<div class="copy"><p class="lot-number">#' + esc(lot.number) + ' · ' + esc(categoryName(lot.category)) + '</p><h2><a class="lot-card-title" href="' + esc(href) + '">' + esc(tr(lot.title)) + '</a></h2>' +
    (desc ? '<p class="small muted lot-excerpt">' + esc(desc) + '</p>' : '') +
    badge(outcomeLabel(lot), lot.outcome === 'sold' ? 'success' : '') + (lot.outcome ? '' : '<p class="small muted lot-close">' + esc(lotCloseLine(lot)) + '</p>') + (lot.outcome ? '' : lot.you.highest ? ' ' + badge(t('Prowadzisz', 'You lead'), 'success') : lot.you.lastBidGrosz !== null ? ' ' + badge(t('Przebita', 'Outbid'), 'pending') : '') +
    '<div class="row between"><div><div class="small muted">' + label + '</div><strong class="amount money">' + amount(value) + '</strong></div>' +
    cardActions(lot) + '</div>' + cardStatus(lot) + '</div></article>';
}

async function catalog() {
  const r = await get('/api/lots');
  if (!r.ok) return participantPage(note(errorText(r.data), 'error'));
  auction = r.data.auction;
  app.lastLots = r.data.lots;
  reconcileCards(r.data.lots);
  every(15000, refreshCatalog);
  const cats = [['all', t('Wszystkie', 'All')], ...(app.content?.categories ?? [{ key: 'item' }, { key: 'service' }]).map((c) => [c.key, categoryName(c.key)])];
  const statuses = [['all', t('Wszystkie', 'All')], ['available', t('Bez wyniku', 'Awaiting result')], ['sold', t('Sprzedano', 'Sold')], ['unsold', t('Nie sprzedano', 'Unsold')]];
  const lots = filteredLots(r.data.lots);
  return participantPage(
    '<div class="row between catalog-heading">' + heading(t('Katalog aukcji', 'Auction catalog'), '', true) + '</div>' +
    flash() + causeSummary() + phaseNotice() +
    '<div class="filters" role="group" aria-label="' + t('Filtry', 'Filters') + '"><label>' + t('Kategoria', 'Category') + '<select data-filter="category">' + selectOptions(cats, app.filters.category) + '</select></label><label>' +
    t('Status', 'Status') + '<select data-filter="status">' + selectOptions(statuses, app.filters.status) + '</select></label></div>' +
    '<p class="small muted" role="status">' + t('Widoczne fanty: ', 'Lots shown: ') + lots.length + ' / ' + r.data.lots.length + '</p>' +
    (lots.length ? '<div class="cards">' + lots.map(lotCard).join('') + '</div>' : note(t('Brak przedmiotów pasujących do filtrów.', 'No lots match the selected filters.'))),
  );
}

function lotNavigation(lot) {
  // Prev/next follow the current catalog selection; a lot outside it uses the full catalog.
  const all = app.lastLots ?? [lot];
  const filtered = filteredLots(all);
  const lots = filtered.some((l) => l.number === lot.number) ? filtered : all;
  const i = lots.findIndex((l) => l.number === lot.number);
  const prev = lots[i - 1], next = lots[i + 1];
  return '<nav class="lot-navigation" aria-label="' + t('Przeglądaj fanty', 'Browse lots') + '">' +
    (prev ? link(t('← Poprzedni', '← Previous'), 'lot/' + prev.number, 'secondary') : '<span></span>') +
    '<span class="small muted">' + (i + 1) + ' / ' + lots.length + '</span>' +
    (next ? link(t('Następny →', 'Next →'), 'lot/' + next.number, 'secondary') : '<span></span>') + '</nav>';
}

// ---- bid intent: one key per intended bid, reused for safe retries ----------
const INTENT_KEY = 'auction-bid-intent';
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '');
function readIntent() { try { return JSON.parse(sessionStorage.getItem(INTENT_KEY) || 'null'); } catch { return null; } }
function writeIntent(i) { if (i) sessionStorage.setItem(INTENT_KEY, JSON.stringify(i)); else sessionStorage.removeItem(INTENT_KEY); }
let bidDraft = null; // { number, value }
let bidNotice = null; // { text, type }

async function lotPage(parts) {
  const number = parts[1];
  const r = await get('/api/lots/' + encodeURIComponent(number));
  if (r.status === 404) return unavailable();
  if (!r.ok) return participantPage(note(errorText(r.data), 'error'));
  if (!app.lastLots) { const l = await get('/api/lots'); if (l.ok) app.lastLots = l.data.lots; }
  else app.lastLots = app.lastLots.map((x) => (x.number === r.data.lot.number ? r.data.lot : x));
  auction = r.data.auction;
  const lot = r.data.lot;
  every(10000, softRefresh);
  const intent = readIntent();
  const pending = intent && intent.number === lot.number ? intent : null;
  const [label, value] = mainAmount(lot);
  const desc = tr(lot.description), terms = tr(lot.fulfillment);
  const current = bidDraft?.number === lot.number ? bidDraft.value : '';
  const n = bidNotice; bidNotice = null;
  const draftGrosz = parseAmount(current);
  const quick = lot.biddable ? quickBidAmounts(lot, auction.incrementGrosz, auction.maxBidGrosz) : [];
  const hint = lot.biddable && draftGrosz !== null && draftGrosz < lot.minimumGrosz;
  const form = lot.biddable
    ? '<form class="stack tight" data-form="bid" data-number="' + esc(lot.number) + '" novalidate><label for="bid-amount">' + t('Twoja oferta', 'Your bid') + '</label>' +
      '<div class="money-input"><input id="bid-amount" name="bid" inputmode="numeric" autocomplete="off" required aria-describedby="bid-minimum' + (hint ? ' bid-hint' : '') + ' bid-flash" placeholder="' + esc(inputAmount(lot.minimumGrosz)) + '" value="' + esc(current) + '"' + (n?.type === 'error' ? ' aria-invalid="true"' : '') + '><span>PLN</span></div>' +
      '<p class="small muted" id="bid-minimum">' + t('Minimalna oferta ', 'Minimum bid ') + '<strong class="money">' + amount(lot.minimumGrosz) + '</strong>' +
      (lot.highGrosz !== null ? ' · ' + t('najwyższa + ', 'highest + ') + amount(auction.incrementGrosz) : '') + '</p>' +
      (hint ? '<p class="small bid-hint" id="bid-hint" role="status">' + t('Ktoś podbił — minimalna oferta to ', 'Someone outbid you — the minimum bid is now ') + amount(lot.minimumGrosz) + '.</p>' : '') +
      (quick.length ? '<div class="quick-bids" role="group" aria-label="' + esc(t('Szybki wybór kwoty', 'Quick amount')) + '">' + quick.map((q) =>
        '<button type="button" class="quick-bid" data-action="quick-amount" data-value="' + q.grosz + '" aria-pressed="' + (draftGrosz === q.grosz) + '"><span class="quick-step">' + esc(q.label) + '</span> <strong class="money">' + amount(q.grosz) + '</strong></button>').join('') + '</div>' : '') +
      submit(submitLabel(current)) + '</form>' +
      (pending ? '<div class="note pending" role="status"><p>' + t('Nie mamy potwierdzenia oferty ', 'We have no confirmation for your bid of ') + amount(pending.amountGrosz) + t('. Ponowienie jest bezpieczne — nie złożysz oferty dwa razy.', '. Retrying is safe — it will not bid twice.') + '</p>' +
        '<button type="button" class="btn secondary" data-action="retry-bid">' + t('Sprawdź i ponów', 'Check and retry') + '</button></div>' : '') +
      '<p class="small muted" data-testid="lot-close">' + esc(lotCloseLine(lot)) + ' · ' + t('czas Warszawy', 'Warsaw time') + '</p>'
    : lot.closed && !lot.outcome
      ? note(isCanteen(lot) ? t('Licytacja online zamknięta. Fant przechodzi do licytacji w stołówce od kwoty ', 'Online bidding is closed. The lot continues in the canteen from ') + amount(lot.handoffGrosz) + '.' : t('Licytacja zakończona.', 'Bidding has ended.'), '')
      : note(outcomeLabel(lot), auction.phase === 'paused' || auction.phase === 'before_open' ? 'pending' : '');
  return participantPage(
    '<div class="stack"><a class="small strong back-link" href="#catalog">← ' + t('Katalog', 'Catalog') + '</a>' + lotNavigation(lot) +
    '<div class="lot-layout"><div class="lot-info">' + photo(lot, 'lot-photo') +
    (lot.sample ? '<p class="small muted">' + t('Ilustracja i opis przykładowe', 'Example illustration and description') + '</p>' : '') +
    '<p class="lot-number">#' + esc(lot.number) + ' · ' + esc(categoryName(lot.category)) + '</p><h1 class="serif" tabindex="-1">' + esc(tr(lot.title)) + '</h1>' +
    (desc ? '<p>' + esc(desc) + '</p>' : '') +
    (terms ? '<div><h2>' + t('Warunki odbioru lub realizacji', 'Pickup or fulfillment terms') + '</h2><p class="muted">' + esc(terms) + '</p></div>' : '') +
    '</div><aside class="panel bid-panel" aria-labelledby="bid-heading"><h2 id="bid-heading">' + t('Licytacja', 'Bidding') + '</h2>' + phaseNotice() +
    '<div class="bid-amounts"><p class="small muted">' + label + '<strong class="amount money" data-testid="main-amount">' + amount(value) + '</strong></p>' +
    (lot.highGrosz !== null || lot.outcome === 'sold' ? '<p class="small muted">' + t('Cena wywoławcza', 'Opening price') + '<br><strong class="money">' + amount(lot.openingGrosz) + '</strong></p>' : '') +
    '<p class="small muted">' + t('Liczba ofert online', 'Online bids') + '<br><strong>' + lot.bidCount + '</strong></p></div>' +
    note(n?.text ?? '', n?.type ?? '', 'bid-flash') +
    (lot.you.lastBidGrosz !== null ? '<p class="small">' + t('Twoja ostatnia oferta ', 'Your latest bid ') + '<strong class="money">' + amount(lot.you.lastBidGrosz) + '</strong></p>' : '') +
    (lot.you.lastBidGrosz !== null && !lot.outcome
      ? (lot.you.highest
        ? note(t('Prowadzisz — najwyższa oferta jest Twoja. Nie musisz licytować ponownie.', 'You lead — the highest bid is yours. No need to bid again.'), 'success', 'bid-leading')
        : note(t('Przebita — ktoś zaoferował więcej. Złóż wyższą ofertę, jeśli chcesz prowadzić.', 'Outbid — someone bid more. Place a higher bid to lead.'), 'pending', 'bid-outbid'))
      : '') +
    (lot.you.won ? note(t('Wygrałeś ten fant. Instrukcje wpłaty znajdziesz w „Moje wygrane”.', 'You won this lot. Donation instructions are under “My wins”.'), 'success') : '') +
    form + '</aside></div></div>',
  );
}

function unavailable() {
  return participantPage(heading(t('Przedmiot niedostępny', 'Lot unavailable'), '', true) + '<p class="muted">' + t('Sprawdź aktualny katalog aukcji.', 'Check the current auction catalog.') + '</p><div class="gap-top">' + link(t('Otwórz katalog', 'Open catalog'), 'catalog') + '</div>');
}

/** The stored intent key when it is for the same lot and amount, else a fresh one. */
export function intentKeyFor(number, grosz) {
  const intent = readIntent();
  return intent && intent.number === number && intent.amountGrosz === grosz ? intent.key : newKey();
}

/** Shared sending core: intent, idempotent POST, result. No rendering. */
export async function postBid(number, amountGrosz, key) {
  writeIntent({ number, amountGrosz, key });
  const r = await post('/api/lots/' + encodeURIComponent(number) + '/bids', { amountGrosz, idempotencyKey: key });
  if (r.networkError || r.status >= 500) return { status: 'unknown' };
  writeIntent(null);
  if (!r.ok) return { status: 'rejected', data: r.data, error: r.data.error };
  return { status: r.data.replayed ? 'replayed' : 'accepted', data: r.data, error: r.data.error };
}

async function sendBid(number, amountGrosz, key) {
  const res = await postBid(number, amountGrosz, key);
  if (res.status === 'unknown') {
    bidNotice = { text: t('Nie wiemy, czy oferta dotarła. Użyj „Sprawdź i ponów” — to bezpieczne.', 'We do not know whether the bid arrived. Use “Check and retry” — it is safe.'), type: 'error' };
    await render();
    return document.querySelector('[data-action="retry-bid"]')?.focus();
  }
  const r = res.data;
  if (res.status !== 'rejected') {
    bidDraft = null;
    bidNotice = { text: (res.status === 'replayed' ? t('Oferta była już przyjęta: ', 'Your bid was already accepted: ') : t('Oferta przyjęta: ', 'Bid accepted: ')) + amount(r.bid.amountGrosz) + ' · ' + dateTime(r.bid.at) + '. ' + t('Następna minimalna oferta: ', 'Next minimum bid: ') + amount(r.lot.minimumGrosz) + '.', type: 'success' };
  } else {
    bidNotice = { text: errorText(r) + (r.error === 'bid_too_low' ? ' ' + t('Ktoś mógł właśnie podbić cenę.', 'Someone may have just raised the price.') : ''), type: 'error' };
  }
  await render();
  // Keep the keyboard user's place after the page re-renders.
  document.getElementById('bid-amount')?.focus();
}

const submitLabel = (raw) => {
  const g = parseAmount(raw);
  return g !== null && g > 0 ? t('Złóż ofertę: ', 'Place bid: ') + amount(g) : t('Złóż ofertę', 'Place bid');
};
function syncBidForm(raw) {
  const g = parseAmount(raw);
  document.querySelectorAll('[data-action="quick-amount"]').forEach((b) => b.setAttribute('aria-pressed', String(g !== null && Number(b.dataset.value) === g)));
  const btn = document.querySelector('form[data-form="bid"] button[type="submit"]');
  if (btn) btn.textContent = submitLabel(raw);
}
onAction('quick-amount', (value) => {
  const input = document.getElementById('bid-amount');
  if (!input) return;
  input.value = inputAmount(Number(value));
  bidDraft = { number: input.form?.dataset.number, value: input.value };
  syncBidForm(input.value);
  document.getElementById('bid-hint')?.remove();
});
document.addEventListener('input', (e) => {
  if (e.target?.id !== 'bid-amount') return;
  bidDraft = { number: e.target.form?.dataset.number, value: e.target.value };
  syncBidForm(e.target.value);
});

onForm('bid', async (form, data) => {
  const number = form.dataset.number;
  const raw = String(data.get('bid') ?? '');
  bidDraft = { number, value: raw };
  const grosz = parseAmount(raw);
  if (grosz === null || grosz <= 0) { bidNotice = { text: t('Podaj kwotę w PLN, np. 70.', 'Enter an amount in PLN, e.g. 70.'), type: 'error' }; await render(); return document.getElementById('bid-amount')?.focus(); }
  await sendBid(number, grosz, intentKeyFor(number, grosz));
});
onAction('retry-bid', async () => {
  const i = readIntent();
  if (i) await sendBid(i.number, i.amountGrosz, i.key);
});

/** Soft refresh that keeps keyboard focus on a card's confirm button. */
async function refreshCatalog() {
  const a = document.activeElement;
  if (a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) && a.value) return;
  const had = a?.dataset?.action === 'card-bid-confirm' ? a.dataset.value : null;
  await render();
  if (had && cardBid?.number === had) document.querySelector('[data-action="card-bid-confirm"]')?.focus();
}

function armCardTimer() {
  clearCardTimer();
  cardTimer = setTimeout(() => {
    cardTimer = null;
    if (!cardBid || cardBid.sending) return;
    // Expire via reconcileCards so a price change since the tap is still reported.
    if (onCatalog()) { cardBid.expired = true; render(); } else cardBid = null;
  }, CARD_CONFIRM_MS);
}

onAction('card-bid', async (value) => {
  const lot = app.lastLots?.find((l) => l.number === value);
  if (!lot || !cardOffer(lot) || cardBid?.sending) return;
  cardResults.delete(value);
  cardBid = { number: value, grosz: lot.minimumGrosz, expiresAt: Date.now() + CARD_CONFIRM_MS, sending: false };
  armCardTimer();
  await render();
  document.querySelector('[data-action="card-bid-confirm"]')?.focus();
});
onAction('card-bid-cancel', async (value) => {
  if (!cardBid || cardBid.number !== value || cardBid.sending) return;
  dropCardBid();
  await render();
  document.querySelector('[data-action="card-bid"][data-value="' + CSS.escape(value) + '"]')?.focus();
});
onAction('card-bid-confirm', async (value) => {
  if (!cardBid || cardBid.number !== value || cardBid.sending) return;
  const { grosz } = cardBid;
  clearCardTimer();
  cardBid.sending = true;
  document.querySelectorAll('[data-action="card-bid-confirm"],[data-action="card-bid-cancel"]').forEach((b) => { b.disabled = true; });
  const res = await postBid(value, grosz, intentKeyFor(value, grosz));
  cardBid = null;
  if (res.status === 'unknown') {
    cardResults.set(value, { kind: 'unknown', text: t('Nie wiemy, czy oferta dotarła.', 'We do not know whether the bid arrived.'), grosz });
  } else if (res.status === 'rejected') {
    const e = res.data;
    cardResults.set(value, e?.error === 'bid_too_low'
      ? { kind: 'too_low', text: errorText(e) + ' ' + t('Ktoś mógł właśnie podbić cenę.', 'Someone may have just raised the price.'), grosz }
      : { kind: 'error', text: errorText(e), grosz });
  } else {
    if (res.data?.lot && app.lastLots) app.lastLots = app.lastLots.map((x) => (x.number === res.data.lot.number ? res.data.lot : x));
    cardResults.set(value, { kind: 'accepted', text: t('Oferta przyjęta: ', 'Bid accepted: ') + amount(grosz), grosz });
  }
  if (location.hash === '' || location.hash === '#catalog' || onCatalog()) await render();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !cardBid || cardBid.sending) return;
  const n = cardBid.number;
  dropCardBid();
  render().then(() => document.querySelector('[data-action="card-bid"][data-value="' + CSS.escape(n) + '"]')?.focus());
});
window.addEventListener('hashchange', () => {
  if (!cardBid?.sending) dropCardBid();
  for (const [n, r] of cardResults) if (r.kind !== 'accepted') cardResults.delete(n);
});

registerRoute('catalog', catalog);
registerRoute('lot', lotPage);
void message;
