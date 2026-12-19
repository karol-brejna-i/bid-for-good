// Organizer: online bidding window (pause is reversible, close is final) and live online amounts.
import { t, esc, amount, inputAmount, dateTime, note, heading, badge, button, link, submit, table, phaseLabel, get, post, api, errorText, render, every, softRefresh, message, toWarsawInput, fromWarsawInput, formError, onAction, onForm, tr } from '../core.js';
import { registerAdminSection } from './shell.js';

const MODE = { online: 'Online', stage: 'Scena', paper: 'Arkusz' };
const modeLabel = (m) => ({ online: t('Online', 'Online'), stage: t('Scena', 'Stage'), paper: t('Arkusz', 'Paper') }[m] ?? MODE[m] ?? m);

function closeState(phase, closedAt, closedReason, closesAt) {
  if (phase === 'closed') return (closedReason === 'manual' ? t('zamknięte ręcznie ', 'closed manually ') : t('zamknięte o czasie ', 'closed on schedule ')) + dateTime(closedAt ?? closesAt);
  return t('zamknięcie ', 'closes ') + dateTime(closesAt);
}
const phaseType = (p) => (p === 'open' ? 'success' : p === 'paused' || p === 'before_open' ? 'pending' : '');

function phaseBar(a) {
  const cp = a.canteenPhase ?? a.phase;
  return '<div class="panel phase-bar"><div><h2>' + t('Licytacja online', 'Online bidding') + '</h2>' +
    '<p class="muted small">' + t('Otwarcie ', 'Opens ') + dateTime(a.opensAt) + ' · ' + t('czas Warszawy', 'Warsaw time') + '</p>' +
    (a.phase === 'closed' ? '<p class="small strong">' + (a.closedReason === 'manual' ? t('Zamknięta ręcznie ', 'Closed manually ') : t('Zamknięta o czasie ', 'Closed on schedule ')) + dateTime(a.closedAt) + '</p>' : '') +
    '<p class="small" data-testid="phase-canteen">' + t('Fanty na stołówkę: ', 'Canteen lots: ') + closeState(cp, a.canteenClosedAt, a.canteenClosedReason, a.canteenClosesAt) + ' ' + badge(phaseLabel(cp), phaseType(cp)) + '</p>' +
    '<p class="small" data-testid="phase-online">' + t('Fanty tylko online: ', 'Online-only lots: ') + closeState(a.phase, a.closedAt, a.closedReason, a.closesAt) + ' ' + badge(phaseLabel(a.phase), phaseType(a.phase)) + '</p></div></div>';
}

const field = (name, label, value, type = 'text', extra = '') =>
  '<label>' + esc(label) + '<input name="' + name + '" type="' + type + '" value="' + esc(value) + '" ' + extra + '></label>';

let confirmClose = false;
let pendingChannel = false;
function channelToggle(l, canteenClosed) {
  if (l.handoff?.frozen) return '';
  const toCanteen = l.channel !== 'canteen';
  if (toCanteen && canteenClosed) return '';
  return '<button type="button" class="btn ghost" data-action="lot-channel" data-value="' + esc(l.number + ':' + (toCanteen ? 'canteen' : 'online')) + '" data-testid="channel-' + esc(l.number) + '">' +
    esc(toCanteen ? t('→ stołówka', '→ canteen') : t('→ online', '→ online')) + '</button> ';
}

function mailPanel(m) {
  if (!m) return '';
  const name = (p) => p === 'primary' ? t('główny (Resend)', 'primary (Resend)') : p === 'fallback' ? t('zapasowy', 'fallback') : p;
  const rows = m.providers.map((p) => name(p.name) + ': <strong data-testid="mail-sent-' + esc(p.name) + '">' + p.sent + '</strong>' + (p.limit ? ' / ' + p.limit : '') +
    (p.failed ? ' · ' + t('błędy ', 'failures ') + p.failed : '')).join(' · ');
  const warn = m.warning
    ? '<p class="note error small" role="status">' + (m.fallbackConfigured
      ? t('Dzienny limit głównego dostawcy jest prawie wyczerpany. Kolejne e-maile pójdą przez zapasowego.', 'The primary daily limit is nearly used up. Further emails go through the fallback.')
      : t('Dzienny limit e-maili jest prawie wyczerpany i nie ma zapasowego dostawcy. Część osób może nie dostać kodu do północy.', 'The daily email limit is nearly used up and there is no fallback. Some people may not get a code until midnight.')) + '</p>'
    : '';
  return '<div class="panel stack tight" data-testid="mail-stats"><h2>' + t('E-maile logowania dziś', 'Sign-in emails today') + '</h2><p class="small">' + rows + '</p>' + warn + '</div>';
}

async function manageBidding() {
  const r = await get('/api/admin/lots');
  if (!r.ok) return note(errorText(r.data), 'error');
  const a = r.data.auction;
  every(5000, softRefresh);
  const lots = r.data.lots.filter((l) => l.status === 'confirmed');
  const closed = a.phase === 'closed';
  const anyBids = r.data.lots.some((l) => l.bidCount > 0);
  const canteenClosed = (a.canteenPhase ?? a.phase) === 'closed';
  const closeWarn = canteenClosed
    ? t('Zamknięcie jest ostateczne. Licytacja online zostanie zamknięta dla wszystkich fantów i nie da się jej ponownie otworzyć.', 'Closing is final. Online bidding closes for all lots and cannot be reopened.')
    : t('Zamknij fanty na stołówkę: kwoty fantów ze stołówki zostaną zamrożone, a fanty tylko online licytują dalej. Zamknij wszystko: zamykają się wszystkie fanty i nie da się ich ponownie otworzyć.',
      'Close canteen lots: canteen lot amounts freeze while online-only lots continue. Close everything: all lots close and cannot be reopened.');
  const scopeBtn = (label, scope, aria) => '<button type="button" class="btn danger" data-action="window-close-confirm" data-value="' + scope + '" data-testid="close-scope-' + (scope === 'all' ? 'all' : 'canteen') + '"' + (aria ? ' aria-label="' + esc(aria) + '"' : '') + '>' + esc(label) + '</button>';
  const controls = closed
    ? link(t('Przejdź do listy na salę', 'Open the canteen handoff'), 'admin/handoff', 'primary')
    : '<div class="actions">' + (a.paused ? button(t('Wznów', 'Resume'), 'window-resume', '', 'primary') : button(t('Wstrzymaj (odwracalne)', 'Pause (reversible)'), 'window-pause')) +
      (confirmClose
        ? '<div class="note error stack tight" role="alert"><p>' + closeWarn + '</p><div class="actions">' +
          (canteenClosed ? '' : scopeBtn(t('Zamknij fanty na stołówkę', 'Close canteen lots'), 'canteen')) +
          scopeBtn(t('Zamknij wszystko', 'Close everything'), 'all') +
          button(t('Anuluj', 'Cancel'), 'window-close-cancel', '', 'ghost') + '</div></div>'
        : button(t('Zamknij teraz…', 'Close now…'), 'window-close', '', 'danger')) + '</div>';
  const settings = closed ? '' :
    '<form class="panel stack" data-form="window-settings" novalidate><h2>' + t('Termin i ceny', 'Schedule and prices') + '</h2><div class="fields">' +
    field('opensAt', t('Otwarcie · czas Warszawy', 'Opens · Warsaw time'), toWarsawInput(a.opensAt), 'datetime-local', 'required') +
    field('canteenClosesAt', t('Zamknięcie fantów na stołówkę · czas Warszawy', 'Canteen lots close · Warsaw time'), toWarsawInput(a.canteenClosesAt), 'datetime-local', 'required' + (a.canteenClosedAt ? ' disabled' : '')) +
    field('closesAt', t('Zamknięcie fantów tylko online · czas Warszawy', 'Online-only lots close · Warsaw time'), toWarsawInput(a.closesAt), 'datetime-local', 'required') +
    field('openingPricePln', t('Domyślna cena wywoławcza (PLN)', 'Default opening price (PLN)'), inputAmount(a.openingGrosz), 'text', 'inputmode="numeric"' + (anyBids ? ' disabled' : '')) +
    field('incrementPln', t('Minimalne podbicie (PLN)', 'Minimum increment (PLN)'), inputAmount(a.incrementGrosz), 'text', 'inputmode="numeric"' + (anyBids ? ' disabled' : '')) +
    '</div>' + (anyBids ? '<p class="small muted">' + t('Ceny są zablokowane po pierwszej ofercie.', 'Prices are locked after the first bid.') + '</p>' : '') +
    '<div>' + submit(t('Zapisz ustawienia', 'Save settings')) + '</div></form>';
  const rows = lots.map((l) => [
    '<div class="table-lot"><span class="lot-number">#' + esc(l.number) + '</span><strong>' + esc(l.title_pl) + '</strong></div>',
    badge(modeLabel(l.mode), l.mode === 'online' ? '' : 'success').replace('<span ', '<span data-testid="mode-' + esc(l.number) + '" '),
    '<span class="money">' + amount(l.openingGrosz) + '</span>',
    l.highGrosz !== null ? '<strong class="money">' + amount(l.highGrosz) + '</strong>' : '—',
    l.highBidder ? esc(l.highBidder.name) + '<br><span class="small muted">' + esc(l.highBidder.email) + '</span>' : '—',
    String(l.bidCount),
    '<strong class="money" data-testid="handoff-' + esc(l.number) + '">' + amount(l.handoff.amountGrosz) + '</strong> ' + (l.handoff.frozen ? badge(t('zamrożona', 'frozen'), 'success') : badge(t('wstępna', 'provisional'))),
    channelToggle(l, canteenClosed) + link(t('Oferty', 'Bids'), 'admin/bids/' + l.number, 'ghost'),
  ]);
  return heading(t('Licytacja online', 'Online bidding controls')) + '<div class="stack">' + phaseBar(a) + mailPanel(r.data.mail) + controls + settings +
    (closed ? '<div class="panel stack tight"><p>' + t('Po zamknięciu online możesz zapisać zwycięzców fantów tylko online (najwyższa oferta online).', 'After the online close you can record the winners of online-only lots (highest online bid).') + '</p><div>' +
      button(t('Zapisz zwycięzców online', 'Record online winners'), 'online-winners', '', 'primary') + '</div></div>' : '') +
    '<section class="stack"><h2>' + t('Kwoty online', 'Online amounts') + '</h2>' +
    table([t('Fant', 'Lot'), t('Tryb', 'Mode'), t('Cena wywoławcza', 'Opening'), t('Najwyższa online', 'Highest online'), t('Prowadzi', 'Leader'), t('Oferty', 'Bids'), t('Kwota na salę', 'Canteen start'), t('Akcje', 'Actions')], rows) + '</section></div>';
}

async function lotBids(parts) {
  const r = await get('/api/admin/lots/' + encodeURIComponent(parts[2]));
  if (!r.ok) return note(errorText(r.data), 'error');
  const l = r.data.lot;
  return '<a class="small strong" href="#admin/bidding">← ' + t('Licytacja online', 'Online bidding') + '</a>' +
    heading('#' + l.number + ' · ' + l.title_pl, t('Historia ofert online (tylko organizatorzy)', 'Online bid history (organizers only)')) +
    (r.data.bids.length ? table([t('Kwota', 'Amount'), t('Osoba', 'Person'), t('Czas serwera', 'Server time')],
      r.data.bids.map((b) => ['<strong class="money">' + amount(b.amountGrosz) + '</strong>', esc(b.name) + '<br><span class="small muted">' + esc(b.email) + '</span>', esc(dateTime(b.at, { second: '2-digit' }))]))
      : note(t('Brak ofert online.', 'No online bids.')));
}

async function windowAction(path, body) {
  const done = body?.scope === 'canteen';
  const r = await post('/api/admin/window/' + path, body);
  if (!r.ok) message(errorText(r.data), errorText(r.data), 'error');
  else message(
    { pause: 'Licytacja wstrzymana.', resume: 'Licytacja wznowiona.', close: done ? 'Fanty na stołówkę zamknięte. Kwoty zamrożone.' : 'Licytacja online zamknięta. Kwoty zamrożone.' }[path],
    { pause: 'Bidding paused.', resume: 'Bidding resumed.', close: done ? 'Canteen lots closed. Amounts frozen.' : 'Online bidding closed. Amounts frozen.' }[path]);
  confirmClose = false;
  render();
}
onAction('window-pause', () => windowAction('pause'));
onAction('window-resume', () => windowAction('resume'));
onAction('window-close', () => { confirmClose = true; render(); });
onAction('window-close-cancel', () => { confirmClose = false; render(); });
onAction('window-close-confirm', (scope) => windowAction('close', { confirm: 'CLOSE', scope: scope === 'canteen' ? 'canteen' : 'all' }));
onAction('lot-channel', async (v) => {
  const [number, channel] = String(v).split(':');
  const r = await post('/api/admin/lots/channel', { numbers: [number], channel });
  if (!r.ok) message(errorText(r.data), errorText(r.data), 'error');
  else message('Zmieniono tryb fantu #' + number + '.', 'Lot #' + number + ' mode changed.');
  render();
});
onAction('online-winners', async () => {
  const r = await post('/api/admin/results/online-winners', {});
  if (!r.ok) message(errorText(r.data), errorText(r.data), 'error');
  else {
    const n = (k) => (r.data[k] ?? []).length;
    message('Zapisano zwycięzców online: ' + n('recorded') + ' · bez ofert: ' + n('noBids') + ' · pominięto: ' + n('skipped') + '.',
      'Online winners recorded: ' + n('recorded') + ' · no bids: ' + n('noBids') + ' · skipped: ' + n('skipped') + '.');
  }
  render();
});
onForm('window-settings', async (form, data) => {
  const body = {};
  const opensAt = fromWarsawInput(String(data.get('opensAt') ?? ''));
  const closesAt = fromWarsawInput(String(data.get('closesAt') ?? ''));
  const canteenRaw = data.get('canteenClosesAt'); // absent when the field is disabled (canteen already closed)
  const canteenClosesAt = canteenRaw === null ? undefined : fromWarsawInput(String(canteenRaw));
  if (!opensAt || !closesAt || canteenClosesAt === null || (canteenRaw !== null && !canteenClosesAt)) return formError(form, t('Podaj poprawne daty.', 'Enter valid dates.'));
  body.opensAt = opensAt; body.closesAt = closesAt;
  if (canteenClosesAt) body.canteenClosesAt = canteenClosesAt;
  for (const k of ['openingPricePln', 'incrementPln']) {
    const v = data.get(k);
    if (v !== null) { const n = Number(String(v).replace(',', '.')); if (!Number.isInteger(n) || n < 1) return formError(form, t('Ceny podaj w pełnych złotych.', 'Enter prices in whole złoty.'), k); body[k] = n; }
  }
  const r = await api('PUT', '/api/admin/window', body);
  if (!r.ok) return formError(form, errorText(r.data));
  message('Zapisano ustawienia.', 'Settings saved.');
  render();
});

registerAdminSection('bidding', () => t('Licytacja online', 'Online bidding'), manageBidding, 20);
registerAdminSection('bids', null, lotBids, 21);
void tr;
