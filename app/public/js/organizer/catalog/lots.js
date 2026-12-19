// Organizer: catalog table of all lots. Ported from mock app.js:1030-1056 (manageCatalog).
import { t, esc, amount, note, heading, badge, link, table, categoryName, get, errorText, softRefresh, every } from '../../core.js';
import { registerAdminSection } from '../shell.js';

export function statusBadge(status) {
  const label = { draft: t('Szkic', 'Draft'), confirmed: t('Potwierdzony', 'Confirmed'), withdrawn: t('Wycofany', 'Withdrawn') }[status] ?? status;
  return badge(label, status === 'confirmed' ? 'success' : status === 'draft' ? 'pending' : '');
}

async function manageCatalog() {
  const r = await get('/api/admin/lots');
  if (!r.ok) return note(errorText(r.data), 'error');
  every(15000, softRefresh);
  const rows = r.data.lots.map((l) => [
    '<div class="table-lot"><span class="lot-number">#' + esc(l.number) + '</span><strong>' + esc(l.title_pl) + '</strong></div><span class="small muted">' + esc(categoryName(l.category)) + '</span>',
    statusBadge(l.status) + (l.outcome ? ' ' + badge(l.outcome === 'sold' ? t('Sprzedany', 'Sold') : t('Niesprzedany', 'Unsold')) : ''),
    '<span class="money">' + amount(l.openingGrosz) + '</span>' + (l.opening_price_grosz === null ? '<br><span class="small muted">' + t('cena domyślna', 'default price') + '</span>' : '<br><span class="small muted">' + t('nadpisana', 'overridden') + '</span>'),
    l.suggested_price_grosz !== null ? '<span class="money">' + amount(l.suggested_price_grosz) + '</span>' : '—',
    l.donor_name ? esc(l.donor_name) + (l.donor_email ? '<br><span class="small muted">' + esc(l.donor_email) + '</span>' : '') : '—',
    link(t('Edytuj', 'Edit'), 'admin/edit/' + l.number, 'ghost'),
  ]);
  return '<div class="row between">' + heading(t('Katalog i darczyńcy', 'Catalog and donors'), t('Status publikacji jest niezależny od okna licytacji i od wyniku (sprzedany / niesprzedany). Dane darczyńców widzą tylko organizatorzy.', 'Publication status is separate from the bidding window and from the result (sold / unsold). Donor details are visible to organizers only.')) +
    link(t('Dodaj przedmiot', 'Add lot'), 'admin/edit/new', 'primary') + '</div>' +
    table([t('Przedmiot', 'Lot'), t('Publikacja', 'Publication'), t('Cena wywoławcza', 'Opening price'), t('Cena sugerowana', 'Suggested price'), t('Darczyńca (tylko organizatorzy)', 'Donor (organizers only)'), t('Akcja', 'Action')], rows);
}
registerAdminSection('catalog', () => t('Katalog i darczyńcy', 'Catalog and donors'), manageCatalog, 10);
