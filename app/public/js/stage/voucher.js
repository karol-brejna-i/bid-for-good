// Printable vouchers for lots fulfilled later: A5 landscape cards, two per A4 portrait sheet, with a
// tear-off stub the donor keeps on redemption. Always bilingual (Polish first). Data from POST /api/admin/vouchers.
// Compact style: A6 landscape, four per A4 landscape sheet, black on white, nothing that needs background graphics.
// Routes: #voucher (every lot flagged for a voucher), #voucher/03 or #voucher/03,09 (given lots); the same under
// #voucher/compact for the compact style.
import { esc, note, button, link, registerRoute, onAction, post, errorText, t } from '../core.js';

const en = (s) => (s ? '<span class="v-en">' + esc(s) + '</span>' : '');
const pair = (o) => ({ pl: o?.pl || '', en: o?.en && o.en !== o.pl ? o.en : '' });

function voucher(v, cause) {
  const title = pair(v.title);
  const desc = pair(v.description);
  const terms = pair(v.fulfillment);
  const who = v.winnerName ? '<dd>' + esc(v.winnerName) + '</dd>' : '<dd class="v-blank" aria-label="' + t('do wpisania', 'to fill in') + '"></dd>';
  const art = v.imageUrl ? '<img src="' + esc(v.imageUrl) + '" alt="">' : '<span class="v-art-empty" aria-hidden="true">❄</span>';
  return '<article class="voucher" data-testid="voucher-' + esc(v.number) + '" aria-label="' + t('Bon #', 'Voucher #') + esc(v.number) + '">' +
    '<div class="v-main">' +
      '<header class="v-top"><span>Aukcja charytatywna</span>' + en('Charity auction') + '</header>' +
      '<div class="v-body">' +
        '<figure class="v-art">' + art + '</figure>' +
        '<div class="v-text">' +
          '<p class="v-kicker">Bon podarunkowy <strong>#' + esc(v.number) + '</strong>' + en('Gift voucher') + '</p>' +
          '<h2 class="v-title">' + esc(title.pl) + '</h2>' + (title.en ? '<p class="v-title-en">' + esc(title.en) + '</p>' : '') +
          '<dl class="v-people"><div><dt>Dla' + en('For') + '</dt>' + who + '</div>' +
            '<div><dt>Od' + en('From') + '</dt><dd>' + esc(v.donorName || '—') + '</dd></div></dl>' +
        '</div>' +
      '</div>' +
      (desc.pl ? '<p class="v-desc">' + esc(desc.pl) + (desc.en ? '<br>' + en(desc.en) : '') + '</p>' : '') +
      (terms.pl ? '<p class="v-terms">' + esc(terms.pl) + (terms.en ? '<br>' + en(terms.en) : '') + '</p>' : '') +
      '<footer class="v-foot"><p class="v-thanks">Dziękujemy za wsparcie' + (cause.name ? ': <strong>' + esc(cause.name) + '</strong>' : '') + ' ♥' + en('Thank you for supporting the cause') + '</p>' +
        '<div class="v-sign"><span class="v-line"></span>Organizator' + en('Organizer') + '</div></footer>' +
    '</div>' +
    '<aside class="v-stub">' +
      '<p class="v-stub-no">Bon #' + esc(v.number) + '</p>' +
      '<p class="v-code-label">Kod' + en('Code') + '</p><p class="v-code">' + esc(v.code) + '</p>' +
      '<div class="v-field"><span class="v-line"></span>Zrealizowano (data)' + en('Redeemed (date)') + '</div>' +
      '<div class="v-field"><span class="v-line"></span>Podpis darczyńcy' + en('Donor’s signature') + '</div>' +
      '<p class="v-stub-hint">Odcinek zatrzymuje darczyńca' + en('The donor keeps this stub') + '</p>' +
    '</aside>' +
  '</article>';
}

// Compact: the same facts, no illustration, no colour fills; the English description is dropped to save space.
function compact(v, cause) {
  const title = pair(v.title);
  const terms = pair(v.fulfillment);
  const who = v.winnerName ? '<dd>' + esc(v.winnerName) + '</dd>' : '<dd class="vc-blank"></dd>';
  return '<article class="vc" data-testid="voucher-' + esc(v.number) + '" aria-label="' + t('Bon #', 'Voucher #') + esc(v.number) + '">' +
    '<div class="vc-main">' +
      '<p class="vc-top">Aukcja charytatywna' + en('Charity auction') + '</p>' +
      '<p class="vc-kicker">Bon podarunkowy <strong>#' + esc(v.number) + '</strong> · <span>Gift voucher</span></p>' +
      '<h2 class="vc-title">' + esc(title.pl) + '</h2>' + (title.en ? '<p class="vc-title-en">' + esc(title.en) + '</p>' : '') +
      '<dl class="vc-people"><div><dt>Dla' + en('For') + '</dt>' + who + '</div>' +
        '<div><dt>Od' + en('From') + '</dt><dd>' + esc(v.donorName || '—') + '</dd></div></dl>' +
      (v.description?.pl ? '<p class="vc-desc">' + esc(v.description.pl) + '</p>' : '') +
      (terms.pl ? '<p class="vc-terms">' + esc(terms.pl) + (terms.en ? ' ' + en(terms.en) : '') + '</p>' : '') +
      '<p class="vc-thanks">Dziękujemy za wsparcie' + (cause.name ? ': <strong>' + esc(cause.name) + '</strong>' : '') + en('Thank you for supporting the cause') + '</p>' +
    '</div>' +
    '<aside class="vc-stub">' +
      '<p class="vc-stub-no">#' + esc(v.number) + '</p>' +
      '<p class="vc-label">Kod' + en('Code') + '</p><p class="vc-code">' + esc(v.code) + '</p>' +
      '<div class="vc-field"><span class="vc-line"></span>Zrealizowano' + en('Redeemed') + '</div>' +
      '<div class="vc-field"><span class="vc-line"></span>Podpis darczyńcy' + en('Donor’s signature') + '</div>' +
      '<div class="vc-field"><span class="vc-line"></span>Organizator' + en('Organizer') + '</div>' +
    '</aside>' +
  '</article>';
}

const STYLES = {
  festive: { per: 2, sheet: 'voucher-sheet', card: voucher },
  compact: { per: 4, sheet: 'voucher-sheet-compact', card: compact },
};
function sheets(list, cause, style) {
  const { per, sheet, card } = STYLES[style];
  const out = [];
  for (let i = 0; i < list.length; i += per) out.push('<section class="' + sheet + '">' + list.slice(i, i + per).map((v) => card(v, cause)).join('') + '</section>');
  return out.join('');
}

registerRoute('voucher', async (parts) => {
  const style = parts[1] === 'compact' ? 'compact' : 'festive';
  const sel = style === 'compact' ? parts[2] : parts[1];
  const numbers = sel ? sel.split(',').filter(Boolean) : undefined;
  const r = await post('/api/admin/vouchers', numbers ? { numbers } : {});
  const back = link(t('← Wpłaty i odbiór', '← Settlement and pickup'), 'admin/settlement', 'secondary');
  if (!r.ok) return '<div class="print-toolbar">' + back + '</div><main id="main" class="wrap main">' + note(errorText(r.data), 'error') + '</main>';
  const list = r.data.vouchers;
  const other = style === 'compact' ? 'voucher' + (sel ? '/' + sel : '') : 'voucher/compact' + (sel ? '/' + sel : '');
  const switcher = link(style === 'compact' ? t('Wersja ozdobna', 'Festive version') : t('Wersja czarno-biała', 'Black-and-white version'), other, 'ghost');
  const hint = style === 'compact'
    ? t('A4 poziomo, cztery bony na arkusz; tnij wzdłuż przerywanych linii. Drukarka czarno-biała wystarczy.', 'A4 landscape, four vouchers per sheet; cut along the dashed lines. A black-and-white printer is fine.')
    : t('A4 pionowo, marginesy: brak, grafika tła: włączona. Dwa bony na arkusz; tnij wzdłuż linii.', 'A4 portrait, margins: none, background graphics: on. Two vouchers per sheet; cut along the line.');
  const body = list.length ? sheets(list, r.data.cause, style) : '<section class="wrap main">' + note(t('Żaden potwierdzony przedmiot nie jest oznaczony do bonu.', 'No confirmed lot is marked for a voucher.')) + '</section>';
  return '<div class="print-toolbar">' + back + button(t('Drukuj', 'Print'), 'voucher-print', '', 'primary') + switcher +
    '<span class="small muted">' + hint + '</span></div>' +
    '<main id="main" tabindex="-1" class="voucher-print' + (style === 'compact' ? ' is-compact' : '') + '">' + body + '</main>';
}, { auth: 'organizer', bare: true });

onAction('voucher-print', () => window.print());
