// Organizer section "Projector and print": pick the lot on stage, print links, fallback exports.
import { t, tr, esc, note, heading, badge, button, link, table, get, post, errorText, render, message, every, softRefresh, onAction } from '../core.js';
import { registerAdminSection } from '../organizer/shell.js';

async function show() {
  const [h, p, all] = await Promise.all([get('/api/admin/handoff'), get('/api/projector'), get('/api/admin/lots')]);
  if (!h.ok) return note(errorText(h.data), 'error');
  if (!all.ok) return note(errorText(all.data), 'error');
  every(5000, softRefresh);
  const current = p.ok ? p.data.lot?.number ?? null : null;
  const lots = h.data.lots.filter((l) => (l.status === 'confirmed' || l.status === undefined) && l.mode !== 'online');
  const rows = lots.map((l) => [
    '<div class="table-lot"><span class="lot-number">#' + esc(l.number) + '</span><strong>' + esc(l.title_pl) + '</strong></div>',
    l.mode === 'stage' ? badge(t('Scena ', 'Stage ') + (l.stageOrder ?? ''), 'success') : badge(t('Arkusz', 'Paper')),
    l.number === current ? badge(t('Na ekranie', 'On screen'), 'success')
      : button(t('Pokaż na ekranie', 'Show on screen'), 'stage-show', l.number, 'secondary'),
    '<div class="actions">' + link(t('Arkusz A4', 'A4 sheet'), 'print/lot/' + l.number, 'ghost', true) + link(t('Bon', 'Voucher'), 'voucher/' + l.number, 'ghost', true) + '</div>',
  ]);
  // Online-only lots are not in the handoff list, but a lot flagged for a voucher can print one whatever its channel.
  const onlineVouchers = all.data.lots.filter((l) => l.status === 'confirmed' && l.channel === 'online' && l.voucher)
    .sort((a, b) => a.number.localeCompare(b.number)).map((l) => [
      '<div class="table-lot"><span class="lot-number">#' + esc(l.number) + '</span><strong>' + esc(l.title_pl) + '</strong></div>',
      '<div class="actions">' + link(t('Bon', 'Voucher'), 'voucher/' + l.number, 'ghost', true) + '</div>',
    ]);
  return heading(t('Projektor i druk', 'Projector and print'), t('Ekran sceny, arkusze A4 i zapasowe eksporty.', 'Stage display, A4 sheets and fallback exports.')) +
    '<div class="stack"><section class="panel stack"><h2>' + t('Ekran sceny', 'Stage display') + '</h2>' +
    '<p>' + (current ? t('Na ekranie: przedmiot #', 'On screen: lot #') + esc(current) : t('Na ekranie: ekran powitalny (brak wybranego przedmiotu).', 'On screen: welcome screen (no lot selected).')) + '</p>' +
    '<div class="actions">' + link(t('Otwórz projektor', 'Open projector'), '/#projector', 'primary', true) +
    (current ? button(t('Wyczyść ekran', 'Clear the screen'), 'stage-show', '', 'secondary') : '') + '</div>' +
    table([t('Fant', 'Lot'), t('Droga', 'Route'), t('Ekran', 'Screen'), t('Druk', 'Print')], rows, t('Przedmioty sceny w kolejności, potem arkusze.', 'Stage lots in lineup order, then paper lots.')) + '</section>' +
    '<section class="panel stack"><h2>' + t('Druk', 'Print') + '</h2><div class="actions">' +
    link(t('Wszystkie arkusze A4', 'All A4 sheets'), 'print/all', 'secondary', true) + link(t('Kolejność sceny', 'Run of show'), 'print/run', 'secondary', true) +
    link(t('Wszystkie bony', 'All vouchers'), 'voucher', 'secondary', true) + link(t('Bony do druku czarno-białego', 'Vouchers for B&W printing'), 'voucher/compact', 'secondary', true) + '</div>' +
    (onlineVouchers.length ? '<h3>' + t('Bony online', 'Online vouchers') + '</h3>' +
      table([t('Fant', 'Lot'), t('Druk', 'Print')], onlineVouchers, t('Fanty tylko online z bonem.', 'Online-only lots with a voucher.')) : '') +
    '<p class="small muted">' + t('Bony dostają przedmioty oznaczone w katalogu (domyślnie usługi). Można je drukować w każdej chwili; po zapisaniu wyniku bon zawiera imię zwycięzcy, wcześniej jest puste pole do wpisania.', 'Vouchers cover lots marked in the catalog (services by default). Print them at any time: after a result is recorded the winner’s name is filled in, before that there is a blank line to write it.') + '</p></section>' +
    '<section class="panel stack"><h2>' + t('Zapasowe eksporty', 'Fallback exports') + '</h2><div class="actions">' +
    link(t('Lista na salę (CSV)', 'Handoff list (CSV)'), '/api/admin/exports/handoff.csv') +
    link(t('Wyniki (CSV)', 'Results (CSV)'), '/api/admin/exports/results.csv') +
    link(t('Pełna kopia (JSON)', 'Full snapshot (JSON)'), '/api/admin/exports/snapshot.json') + '</div>' +
    note(t('Procedura awaryjna: przed wydarzeniem wydrukuj wszystkie arkusze i listę na salę (CSV). Jeśli zniknie Wi-Fi, korzystaj z ostatnich wydrukowanych kwot startowych, a rozbieżności uzgodnij później.',
      'Offline procedure: before the event print all sheets and the handoff CSV. If Wi-Fi drops, use the last printed handoff amounts and reconcile later.')) + '</section></div>';
}

registerAdminSection('show', () => t('Projektor i druk', 'Projector and print'), show, 35);

onAction('stage-show', async (value) => {
  const r = await post('/api/admin/projector', { number: value || null });
  if (!r.ok) message(errorText(r.data), errorText(r.data), 'error');
  else message(value ? 'Przedmiot #' + value + ' jest na ekranie.' : 'Ekran wyczyszczony.', value ? 'Lot #' + value + ' is on screen.' : 'Screen cleared.');
  render();
});
void tr;
