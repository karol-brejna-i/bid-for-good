// A4 bid sheets and run of show. Data from GET /api/admin/print.
import { app, t, tr, esc, amount, dateTime, note, heading, button, link, table, rulesLine, categoryName, registerRoute, onAction, get, errorText } from '../core.js';

const ROWS = 14;
const startIsOnline = (lot) => lot.handoffSource === 'online' || (lot.handoffGrosz == null && lot.highGrosz != null);

function top() {
  return '<header class="row between print-top"><strong>' + t('Aukcja charytatywna', 'Charity auction') + '</strong></header>';
}
function foot(d) {
  const a = d.auction;
  return '<footer class="small print-foot"><p>' + esc(rulesLine()) + '</p><p>' + t('Wygenerowano ', 'Generated ') + dateTime(d.generatedAt, { second: '2-digit' }) + ' · ' +
    ((a.canteenPhase ?? a.phase) === 'closed' ? t('licytacja online fantów na stołówkę zamknięta ', 'online bidding for canteen lots closed ') + dateTime(a.canteenClosedAt ?? a.closedAt) + ' · ' : '') + t('czas Warszawy', 'Warsaw time') + '</p></footer>';
}

function bidSheet(lot, d) {
  const online = startIsOnline(lot);
  const label = online ? t('Najwyższa oferta online', 'Highest online bid') : t('Cena wywoławcza', 'Opening price');
  const terms = [tr(lot.fulfillment), categoryName(lot.category)].filter(Boolean);
  return '<section class="print-page print-sheet" aria-label="' + t('Arkusz licytacji #', 'Bidding sheet #') + esc(lot.number) + '">' + top() +
    '<div class="print-lot-head"><div><div class="lot-number">#' + esc(lot.number) + ' · ' + t('Arkusz licytacji', 'Bidding sheet') + '</div><h1>' + esc(tr(lot.title)) + '</h1></div>' +
    '<img class="qr" src="' + esc(lot.qrUrl) + '" alt="' + t('Kod QR do szczegółów przedmiotu', 'QR code for lot details') + '"></div>' +
    '<p>' + terms.map(esc).join('<br>') + '</p>' +
    '<p class="small print-link">' + t('Szczegóły przedmiotu: ', 'Lot details: ') + '<span class="lot-url">' + esc(lot.lotUrl) + '</span></p>' +
    '<div class="print-amounts"><p>' + t('Kwota na start licytacji na sali', 'Starting amount for the in-person bidding') + '<strong class="money">' + amount(lot.startGrosz) + '</strong></p>' +
    '<p>' + t('Źródło kwoty', 'Amount source') + '<strong>' + esc(label) + '</strong></p></div>' +
    '<p>' + t('Każda kolejna oferta musi być wyższa od poprzedniej. Dobrowolna aukcja charytatywna. Wygrywa najwyższa oferta.', 'Each offer must be higher than the previous one. Voluntary charity auction. The highest bid wins.') + '</p>' +
    '<table><thead><tr>' + [t('Lp.', 'No.'), t('Imię i nazwisko', 'Name'), t('E-mail służbowy lub ID pracownika', 'Corporate email or employee ID'), t('Kwota (PLN)', 'Amount (PLN)'), t('Podpis', 'Signature')].map((h) => '<th scope="col">' + h + '</th>').join('') + '</tr></thead><tbody>' +
    Array.from({ length: ROWS }, (_, i) => '<tr><td>' + (i + 1) + '</td><td></td><td></td><td></td><td></td></tr>').join('') + '</tbody></table>' +
    '<div class="print-amounts"><p>' + t('Wynik: □ sprzedano  □ nie sprzedano', 'Outcome: □ Sold  □ Unsold') + '</p><p>' + t('Zwycięzca / kwota ', 'Winner / amount ') + '__________ / ______ PLN</p></div>' +
    foot(d) + '</section>';
}

function runSheet(d) {
  const lots = d.lots.filter((l) => l.mode === 'stage').sort((a, b) => (a.stageOrder ?? 0) - (b.stageOrder ?? 0) || a.number.localeCompare(b.number));
  return '<section class="print-page print-sheet">' + top() + '<h1>' + t('Kolejność sceny', 'Stage run of show') + '</h1>' +
    (lots.length
      ? table([t('Pozycja', 'Order'), t('Przedmiot', 'Lot'), t('Kwota na start', 'Starting amount'), t('Warunki', 'Terms')], lots.map((l) => [
        esc(l.stageOrder ?? '—'), '<span class="lot-number">#' + esc(l.number) + '</span> ' + esc(tr(l.title)),
        '<strong class="money">' + amount(l.startGrosz) + '</strong><br><span class="small">' + (startIsOnline(l) ? t('najwyższa oferta online', 'highest online bid') : t('cena wywoławcza', 'opening price')) + '</span>',
        esc(tr(l.fulfillment)) || '—']))
      : '<p>' + t('Nie wybrano przedmiotów na scenę.', 'No lots assigned to the stage.') + '</p>') +
    '<p class="small">' + t('Prowadzący wywołuje najwyższą ofertę trzy razy. Zachowaj zapis zwycięzcy i pozostałych licytujących.', 'The MC calls the highest bid three times. Keep a record of the winner and the other bidders.') + '</p>' +
    foot(d) + '</section>';
}

registerRoute('print', async (parts) => {
  const r = await get('/api/admin/print');
  if (!r.ok) return '<main id="main" class="wrap main">' + note(errorText(r.data), 'error') + '</main>';
  const d = r.data;
  const kind = parts[1] ?? 'all';
  let sheets;
  if (kind === 'run') sheets = runSheet(d);
  else if (kind === 'lot') {
    const lot = d.lots.find((l) => l.number === parts[2]);
    sheets = lot ? bidSheet(lot, d) : '<section class="print-page">' + note(t('Nie znaleziono przedmiotu.', 'Lot not found.'), 'error') + '</section>';
  } else {
    const rank = { stage: 0, paper: 1, online: 2 };
    const ordered = [...d.lots].sort((a, b) => (a.mode === b.mode ? (a.stageOrder ?? 0) - (b.stageOrder ?? 0) || a.number.localeCompare(b.number) : rank[a.mode] - rank[b.mode]));
    sheets = ordered.map((l) => bidSheet(l, d)).join('') || '<section class="print-page"><p>' + t('Brak fantów.', 'No lots.') + '</p></section>';
  }
  return '<div class="print-toolbar">' + link(t('← Projektor i druk', '← Projector and print'), 'admin/show', 'secondary') +
    button(t('Drukuj', 'Print'), 'stage-print', '', 'primary') + '</div><main id="main" tabindex="-1">' + sheets + '</main>';
}, { auth: 'organizer', bare: true });

onAction('stage-print', () => window.print());
void app;
