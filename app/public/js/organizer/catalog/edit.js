// Organizer: create and edit a lot, photo upload, price override, publication. Ported from mock app.js:1057-1197 (editLot).
import { t, esc, inputAmount, note, heading, link, button, submit, selectOptions, categoryName, photo, get, api, post, errorText, render, go, message, formError, onAction, onForm } from '../../core.js';
import { registerAdminSection } from '../shell.js';
import { statusBadge } from './lots.js';

let current = null; // the lot as last loaded (carries the version)

const field = (name, label, value, type = 'text', extra = '') =>
  '<label>' + esc(label) + '<input name="' + name + '" type="' + type + '" value="' + esc(value ?? '') + '" ' + extra + '></label>';
const area = (name, label, value, max) =>
  '<label>' + esc(label) + '<textarea name="' + name + '" maxlength="' + max + '">' + esc(value ?? '') + '</textarea></label>';

async function editLot(parts) {
  const id = parts[2] ?? 'new';
  const isNew = id === 'new';
  current = null;
  if (!isNew) {
    const r = await get('/api/admin/lots/' + encodeURIComponent(id));
    if (!r.ok) return note(r.status === 404 ? t('Nie znaleziono przedmiotu.', 'Lot not found.') : errorText(r.data), 'error') + link(t('Wróć do katalogu', 'Back to catalog'), 'admin/catalog', 'ghost');
    current = r.data.lot;
  }
  const l = current ?? { number: '', status: 'draft', category: 'item', version: 0 };
  const cats = (['item', 'service']).map((k) => [k, categoryName(k)]);
  const img = l.imageUrl ? '<div class="lot-photo-preview">' + photo({ imageUrl: l.imageUrl, title: { pl: l.title_pl, en: l.title_en || l.title_pl }, sample: l.sample }, 'organizer-photo') + '</div>' : '<p class="small muted">' + t('Brak zdjęcia.', 'No photo yet.') + '</p>';
  const publication = isNew ? note(t('Nowy przedmiot zapisze się jako szkic. Publikacja jest możliwa po zapisaniu.', 'A new lot is saved as a draft. You can publish it after saving.')) :
    '<section class="panel stack" aria-labelledby="pub-h"><h2 id="pub-h">' + t('Publikacja', 'Publication') + '</h2><p>' + t('Obecny status: ', 'Current status: ') + statusBadge(l.status) + '</p>' +
    '<p class="small muted">' + t('Tylko potwierdzone przedmioty widzą uczestnicy. Zapisz zmiany w formularzu przed zmianą statusu.', 'Participants see confirmed lots only. Save form changes before changing the status.') + '</p><div class="actions">' +
    (l.status !== 'confirmed' ? button(t('Potwierdź i opublikuj', 'Confirm and publish'), 'lot-status', 'confirmed', 'primary') : '') +
    (l.status !== 'withdrawn' ? button(t('Wycofaj', 'Withdraw'), 'lot-status', 'withdrawn') : '') +
    (l.status !== 'draft' ? button(t('Wróć do szkicu', 'Back to draft'), 'lot-status', 'draft', 'ghost') : '') + '</div></section>';
  return link('← ' + t('Katalog', 'Catalog'), 'admin/catalog', 'ghost') +
    heading(isNew ? t('Dodaj przedmiot', 'Add lot') : '#' + l.number + ' · ' + l.title_pl) +
    '<div class="stack">' + publication +
    '<form class="stack" data-form="lot" data-id="' + esc(id) + '" novalidate>' +
    '<section class="panel fields"><h2 class="span-full">' + t('Dane katalogu', 'Catalog details') + '</h2>' +
    (isNew ? field('number', t('Numer fantu (2–3 cyfry)', 'Lot number (2–3 digits)'), '', 'text', 'required inputmode="numeric" pattern="\\d{2,3}" maxlength="3"') : '') +
    field('title_pl', t('Tytuł po polsku', 'Polish title'), l.title_pl, 'text', 'required maxlength="200"') +
    field('title_en', t('Tytuł po angielsku', 'English title'), l.title_en, 'text', 'maxlength="200"') +
    area('description_pl', t('Opis po polsku', 'Polish description'), l.description_pl, 4000) +
    area('description_en', t('Opis po angielsku', 'English description'), l.description_en, 4000) +
    field('fulfillment_pl', t('Warunki realizacji po polsku', 'Polish fulfillment terms'), l.fulfillment_pl, 'text', 'maxlength="500"') +
    field('fulfillment_en', t('Warunki realizacji po angielsku', 'English fulfillment terms'), l.fulfillment_en, 'text', 'maxlength="500"') +
    '<label>' + t('Kategoria', 'Category') + '<select name="category">' + selectOptions(cats, l.category) + '</select></label>' +
    '<label class="check"><input type="checkbox" name="voucher"' + ((l.voucher ?? l.category === 'service') ? ' checked' : '') + '> ' + t('Drukuj bon dla zwycięzcy (usługi i rzeczy na zamówienie)', 'Print a voucher for the winner (services and made-to-order items)') + '</label>' +
    '<div class="span-full stack tight"><label>' + t('Zdjęcie (JPEG, PNG lub WebP, do 6 MB)', 'Photo (JPEG, PNG or WebP, up to 6 MB)') + '<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label>' + img + '</div>' +
    '</section><section class="panel fields"><h2 class="span-full">' + t('Dla organizatorów', 'Organizer only') + '</h2>' +
    '<p class="small muted span-full">' + t('Dane darczyńcy i ceny poniżej widzą tylko organizatorzy (tylko dla organizatorów).', 'Donor details and the prices below are visible to organizers only.') + '</p>' +
    field('donor_name', t('Darczyńca – imię i nazwisko (tylko organizatorzy)', 'Donor name (organizer only)'), l.donor_name, 'text', 'maxlength="500"') +
    field('donor_email', t('Darczyńca – e-mail (tylko organizatorzy)', 'Donor email (organizer only)'), l.donor_email, 'email', 'maxlength="500"') +
    area('donor_notes', t('Notatki o darczyńcy (tylko organizatorzy)', 'Donor notes (organizer only)'), l.donor_notes, 4000) +
    field('suggested_price_pln', t('Proponowana cena wywoławcza (PLN)', 'Suggested opening price (PLN)'), l.suggested_price_grosz === null || l.suggested_price_grosz === undefined ? '' : inputAmount(l.suggested_price_grosz), 'text', 'inputmode="numeric"') +
    field('opening_price_pln', t('Nadpisz cenę wywoławczą (PLN)', 'Override opening price (PLN)'), l.opening_price_grosz === null || l.opening_price_grosz === undefined ? '' : inputAmount(l.opening_price_grosz), 'text', 'inputmode="numeric"' + (l.bidCount > 0 ? ' aria-describedby="price-lock"' : '')) +
    '<p class="small muted span-full" id="price-lock">' + t('Puste pole oznacza domyślną cenę wywoławczą aukcji. Ceny blokują się po pierwszej ofercie.', 'Empty means the auction default opening price. Prices lock after the first bid.') + (l.bidCount > 0 ? ' ' + t('Ten przedmiot ma już oferty – ceny są zablokowane.', 'This lot already has bids; prices are locked.') : '') + '</p>' +
    '</section><div class="actions">' + submit(t('Zapisz przedmiot', 'Save lot')) + link(t('Wróć do katalogu', 'Back to catalog'), 'admin/catalog', 'ghost') + '</div></form></div>';
}

const wholePln = (v) => {
  const s = String(v ?? '').trim();
  if (s === '') return { ok: true, value: null };
  if (!/^\d{1,6}$/.test(s)) return { ok: false };
  return { ok: true, value: Number(s) };
};

function conflictPrompt(form) {
  const box = form.querySelector('.form-error');
  if (!box || box.querySelector('[data-action="edit-reload"]')) return;
  box.insertAdjacentHTML('beforeend', ' ' + button(t('Wczytaj ponownie', 'Reload the lot'), 'edit-reload', '', 'ghost'));
}

function showError(form, data, field) {
  const code = data?.error;
  const own = {
    stale_version: t('Ktoś inny zmienił ten przedmiot. Wczytaj go ponownie i wprowadź zmiany jeszcze raz.', 'Someone else changed this lot. Reload it and apply your changes again.'),
    price_locked_after_first_bid: t('Ceny są zablokowane po pierwszej ofercie.', 'Prices are locked after the first bid.'),
    price_locked_after_close: t('Ceny są zablokowane po zamknięciu licytacji online.', 'Prices are locked after online bidding closed.'),
    lot_number_taken: t('Ten numer jest już zajęty.', 'This lot number is already taken.'),
    invalid_lot_number: t('Numer musi mieć 2 lub 3 cyfry.', 'The number must have 2 or 3 digits.'),
    title_required: t('Podaj tytuł po polsku.', 'Enter a Polish title.'),
    lot_has_result: t('Ten przedmiot ma już wynik i nie można go zmienić.', 'This lot has a result and can no longer be changed.'),
    lot_has_bids: t('Przedmiot ma oferty. Wycofaj go zamiast cofać do szkicu.', 'This lot has bids. Withdraw it instead of returning it to draft.'),
    invalid_transition: t('Ta zmiana statusu jest niedozwolona.', 'That status change is not allowed.'),
    unsupported_image: t('Nieobsługiwany format zdjęcia. Użyj JPEG, PNG lub WebP.', 'Unsupported image format. Use JPEG, PNG or WebP.'),
    invalid_amount: t('Podaj cenę w pełnych złotych.', 'Enter the price in whole złoty.'),
  }[code];
  formError(form, own ?? errorText(data), field);
  if (code === 'stale_version') conflictPrompt(form);
}

onAction('edit-reload', () => render());

onForm('lot', async (form, data) => {
  const isNew = form.dataset.id === 'new';
  const s = (k) => String(data.get(k) ?? '').trim();
  const body = {
    title_pl: s('title_pl'), title_en: s('title_en'), description_pl: s('description_pl'), description_en: s('description_en'),
    fulfillment_pl: s('fulfillment_pl'), fulfillment_en: s('fulfillment_en'), category: s('category'),
    donor_name: s('donor_name'), donor_email: s('donor_email'), donor_notes: s('donor_notes'),
    voucher: data.get('voucher') === 'on',
  };
  if (!body.title_pl) return formError(form, t('Podaj tytuł po polsku.', 'Enter a Polish title.'), 'title_pl');
  for (const k of ['suggested_price_pln', 'opening_price_pln']) {
    const p = wholePln(data.get(k));
    if (!p.ok) return formError(form, t('Podaj cenę w pełnych złotych.', 'Enter the price in whole złoty.'), k);
    body[k] = p.value;
  }
  if (isNew) {
    body.number = s('number');
    if (!/^\d{2,3}$/.test(body.number)) return formError(form, t('Numer musi mieć 2 lub 3 cyfry.', 'The number must have 2 or 3 digits.'), 'number');
  }
  const file = form.elements.photo?.files?.[0];
  if (file) {
    if (file.size > 6 * 1024 * 1024) return formError(form, t('Zdjęcie jest większe niż 6 MB.', 'The photo is larger than 6 MB.'), 'photo');
    const up = await api('POST', '/api/admin/uploads', file);
    if (!up.ok) return showError(form, up.data, 'photo');
    body.image = up.data.image;
  }
  const r = isNew ? await post('/api/admin/lots', body) : await api('PATCH', '/api/admin/lots/' + encodeURIComponent(form.dataset.id), { ...body, version: current?.version });
  if (!r.ok) return showError(form, r.data);
  message('Zapisano przedmiot #' + r.data.lot.number + '.', 'Lot #' + r.data.lot.number + ' saved.');
  if (isNew) go('admin/edit/' + r.data.lot.number); else render();
});

onAction('lot-status', async (status) => {
  if (!current) return;
  const r = await post('/api/admin/lots/' + encodeURIComponent(current.number) + '/status', { status, version: current.version });
  if (!r.ok) {
    const form = document.querySelector('form[data-form="lot"]');
    if (form) showError(form, r.data);
    return;
  }
  message(
    { confirmed: 'Przedmiot opublikowany.', withdrawn: 'Przedmiot wycofany.', draft: 'Przedmiot wrócił do szkicu.' }[status],
    { confirmed: 'Lot published.', withdrawn: 'Lot withdrawn.', draft: 'Lot returned to draft.' }[status]);
  render();
});

registerAdminSection('edit', null, editLot, 11);
