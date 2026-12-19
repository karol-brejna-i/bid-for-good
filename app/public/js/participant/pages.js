// Participant pages: My wins, The cause, Rules.
import { app, t, tr, esc, amount, dateTime, note, heading, badge, participantPage, registerRoute, onAction, get, errorText, categoryName } from '../core.js';

const qrAlt = () => t('Kod QR do profilu darowizn', 'QR code for the donation profile');

function benevityUrl(charity) {
  return charity?.benevityUrl || app.content?.charity?.benevityUrl || app.content?.cause?.benevity_url || '';
}
function charityLink(url, label = t('Otwórz profil w Benevity ↗', 'Open the Benevity profile ↗')) {
  return url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(label) + '</a>' : '';
}
// The Benevity QR, tappable: on a phone showing this page there is nothing to scan it with.
function qr(src, href = '') {
  const img = '<img class="qr" src="' + esc(src) + '" width="88" height="88" alt="' + esc(qrAlt()) + '">';
  return href ? '<a class="qr-link" href="' + esc(href) + '" target="_blank" rel="noopener">' + img + '</a>' : img;
}
// The URL the charity QR encodes (/qr/charity.svg): the short link when set, otherwise the Benevity profile.
const qrTarget = (charity) => (charity ?? app.content?.charity)?.shortUrl || benevityUrl(charity);
const donationText = () => t('Zachowaj potwierdzenie darowizny.', 'Keep your donation confirmation.');
const directTransferOn = (charity) => !!(charity ?? app.content?.charity)?.directTransfer;

// Amount for a bank form: "1234,50" (no currency sign or thousands separator, so it pastes cleanly).
const plainAmount = (grosz) => Math.floor(grosz / 100) + ',' + String(grosz % 100).padStart(2, '0');
function copyField(label, value, display, key) {
  return '<div class="transfer-field"><dt>' + esc(label) + '</dt><dd><span class="copy-value" data-transfer="' + key + '">' + esc(display ?? value) + '</span>' +
    (key === 'recipient' ? '' : ' <button type="button" class="btn ghost" data-action="copy-transfer" data-value="' + esc(value) + '" aria-label="' + esc(t('Kopiuj: ', 'Copy: ') + label) + '">' + t('Kopiuj', 'Copy') + '</button>') +
    '</dd></div>';
}
function transferBlock(a) {
  const x = a.transfer;
  if (!x) return '';
  return '<details class="transfer stack tight" data-testid="transfer-' + esc(a.number) + '"><summary>' + t('Inna możliwość: przelew bankowy', 'Alternative: bank transfer') + '</summary>' +
    '<p class="small">' + t('Jeśli nie możesz wpłacić przez Benevity, zrób przelew bezpośrednio na konto stowarzyszenia. Wpisz dokładnie podany tytuł: dzięki niemu organizatorzy rozpoznają, za który fant jest wpłata.',
      'If you cannot donate through Benevity, transfer directly to the association’s account. Use the exact title below: it tells the organizers which lot the payment is for.') + '</p>' +
    '<div class="payment-instructions"><dl class="copy transfer-fields">' +
    copyField(t('Odbiorca', 'Recipient'), x.recipient, null, 'recipient') +
    copyField(t('Numer konta', 'Account number'), x.account, x.accountDisplay, 'account') +
    copyField(t('Kwota (PLN)', 'Amount (PLN)'), plainAmount(x.amountGrosz), plainAmount(x.amountGrosz) + ' PLN', 'amount') +
    copyField(t('Tytuł przelewu', 'Transfer title'), x.title, null, 'title') +
    '</dl>' +
    (x.qrUrl ? '<figure class="transfer-qr"><img class="qr" src="' + esc(x.qrUrl) + '" width="132" height="132" alt="' + esc(t('Kod QR przelewu: odbiorca, numer konta, kwota i tytuł jak obok', 'Transfer QR code: recipient, account number, amount and title as shown')) + '"><figcaption class="small">' + t('Zeskanuj w aplikacji banku', 'Scan in your banking app') + '</figcaption></figure>' : '') +
    '</div>' +
    '<p class="small muted" role="status" data-copy-status></p>' +
    '<p class="small muted">' + t('Na telefonie skopiuj dane i wklej je w aplikacji banku. Sprawdź je przed zatwierdzeniem przelewu.',
      'On a phone, copy the details and paste them into your banking app. Check them before you confirm the transfer.') + '</p>' +
    '</details>';
}
onAction('copy-transfer', async (value, el) => {
  let ok = false;
  try { await navigator.clipboard.writeText(value); ok = true; } catch { ok = false; }
  const box = el.closest('details, section')?.querySelector('[data-copy-status]');
  if (box) box.textContent = ok ? t('Skopiowano.', 'Copied.') : t('Nie udało się skopiować. Zaznacz tekst i skopiuj ręcznie.', 'Copy failed. Select the text and copy it manually.');
});

function settlementBadge(s) {
  if (s?.status === 'handed_over') return badge(t('Przekazano', 'Handed over'), 'success');
  if (s?.status === 'verified') return badge(t('Wpłata potwierdzona', 'Payment verified'), 'success');
  return badge(t('Oczekuje na weryfikację organizatora', 'Awaiting organizer verification'), 'pending');
}

function pickupText(a) {
  const s = a.settlement;
  const service = a.category === 'service';
  if (s?.status === 'handed_over') {
    const kind = s.handoverKind === 'service_intro' || service
      ? t('Kontakt przekazany', 'Introduction sent')
      : t('Przedmiot wydany', 'Collected');
    return kind + (s.handoverAt ? ' · ' + dateTime(s.handoverAt) : '');
  }
  if (s?.status === 'verified') {
    return service
      ? t('Organizator przekaże kontakt w sprawie realizacji.', 'The organizer will arrange an introduction for fulfillment.')
      : t('Gotowe do odbioru u organizatora.', 'Ready for pickup from the organizer.');
  }
  return t('Organizator odblokuje odbiór lub kontakt po potwierdzeniu wpłaty.', 'The organizer will unlock pickup or the introduction after verifying the donation.');
}

function award(a, charity) {
  const url = benevityUrl(charity);
  const paid = a.settlement && a.settlement.status !== 'pending';
  const title = tr(a.title);
  const fulfil = tr(a.fulfillment);
  return '<article class="panel stack" aria-labelledby="win-' + esc(a.number) + '">' +
    '<div class="row between"><div><p class="lot-number">#' + esc(a.number) + ' · ' + esc(categoryName(a.category)) + '</p><h2 id="win-' + esc(a.number) + '">' + esc(title) + '</h2></div>' + settlementBadge(a.settlement) + '</div>' +
    (a.imageUrl ? '<img class="win-photo" src="' + esc(a.imageUrl) + '" alt="' + esc(title) + '" loading="lazy">' : '') +
    '<div class="bid-amounts"><p class="small muted">' + t('Kwota wygranej oferty', 'Winning pledge') + '<strong class="amount money">' + amount(a.pledgeGrosz) + '</strong></p></div>' +
    (!paid
      ? '<div class="stack tight"><div class="payment-instructions"><div class="copy stack tight"><h3>' + t('Wpłać przez Benevity (zalecane)', 'Donate through Benevity (recommended)') + '</h3>' +
        '<p>' + t('Kwota do wpłaty: ', 'Amount to donate: ') + '<strong class="money">' + amount(a.pledgeGrosz) + '</strong></p>' +
        '<p class="small">' +
        t('Aplikacja tylko zapisuje Twoją ofertę. Wpłać wylicytowaną kwotę na rzecz beneficjenta. Organizator potwierdzi wpłatę.',
          'This app only records your pledge. Donate the winning amount to the beneficiary. An organizer verifies the donation.') + ' ' + donationText() +
        '</p>' + (url ? '<p><a class="btn primary" href="' + esc(url) + '" target="_blank" rel="noopener">' + t('Wpłać przez Benevity ↗', 'Donate through Benevity ↗') + '</a></p>' : '') +
        (charity?.shortUrl ? '<p class="small muted">' + t('Krótki link: ', 'Short link: ') + '<a href="' + esc(charity.shortUrl) + '" target="_blank" rel="noopener">' + esc(charity.shortUrl) + '</a></p>' : '') +
        '</div>' + qr(charity?.qrUrl || '/qr/charity.svg', qrTarget(charity)) + '</div>' + transferBlock(a) + '</div>'
      : '') +
    '<div><h3>' + (a.category === 'service' ? t('Realizacja usługi', 'Service fulfillment') : t('Odbiór przedmiotu', 'Pickup')) + '</h3><p class="muted">' + esc(pickupText(a)) + '</p>' +
    (fulfil ? '<p class="small"><span class="muted">' + t('Warunki: ', 'Terms: ') + '</span>' + esc(fulfil) + '</p>' : '') + '</div>' +
    '<p class="small muted">' + t('Zapisano: ', 'Recorded: ') + dateTime(a.recordedAt) + '</p></article>';
}

async function wins() {
  const r = await get('/api/me/awards');
  if (!r.ok) return participantPage(heading(t('Moje wygrane', 'My wins'), '', true) + note(errorText(r.data), 'error'), 'wins');
  const { awards, charity } = r.data;
  return participantPage(heading(t('Moje wygrane', 'My wins'), '', true) + '<div class="stack">' +
    (awards.length ? awards.map((a) => award(a, charity)).join('') : note(t('Brak wygranych przedmiotów na tym koncie.', 'This account has no winning lots.'))) + '</div>', 'wins');
}

// Public account details on the cause page. No QR here: the QR needs the winner's amount and lot title.
function causeTransfer() {
  const x = app.content?.charity?.transferAccount;
  if (!x) return '';
  return '<section class="transfer stack tight" data-testid="cause-transfer"><h2>' + t('Przelew bankowy', 'Bank transfer') + '</h2>' +
    '<p class="small">' + t('Możliwy jest też przelew bezpośredni.', 'A direct transfer is also possible.') + '</p>' +
    '<dl class="transfer-fields">' + copyField(t('Odbiorca', 'Recipient'), x.recipient, null, 'recipient') + copyField(t('Numer konta', 'Account number'), x.account, x.accountDisplay, 'account') + '</dl>' +
    '<p class="small muted" role="status" data-copy-status></p>' +
    '<p class="small">' + t('Kwotę, dokładny tytuł przelewu i kod QR dla banku znajdziesz w zakładce ', 'The amount, exact transfer title and bank QR code are under ') +
    '<a href="#wins">' + t('Moje wygrane', 'My wins') + '</a>. ' + t('Tytuł pozwala organizatorom rozpoznać, za który fant jest wpłata.', 'The title tells the organizers which lot the payment is for.') + '</p></section>';
}

function cause() {
  const c = app.content?.cause ?? {};
  const website = typeof c.website === 'string' && /^https:\/\/[^/\s]+/i.test(c.website) ? c.website : '';
  const registry = [['KRS', c.krs], ['NIP', c.nip], ['REGON', c.regon]].filter(([, value]) => typeof value === 'string' && value);
  const summary = app.lang === 'en' ? c.summary_en : c.summary_pl;
  return participantPage(heading(c.name || '', t('Beneficjent aukcji charytatywnej', 'Charity auction beneficiary'), true) +
    '<div class="panel stack"><div class="cause-intro"><img class="cause-logo" src="/assets/auction-icon.svg" width="64" height="64" alt="">' +
    '<div class="stack tight"><p class="strong">' + esc(summary) + '</p>' + (c.city ? '<p class="small muted">' + esc(c.city) + '</p>' : '') +
    (website ? '<p><a href="' + esc(website) + '" target="_blank" rel="noopener">' + t('Strona beneficjenta ↗', 'Beneficiary website ↗') + '</a></p>' : '') +
    (registry.length ? '<dl class="cause-registry small">' + registry.map(([k, v]) => '<div><dt>' + k + '</dt><dd>' + esc(v) + '</dd></div>').join('') + '</dl>' : '') + '</div></div>' +
    '<h2>' + t('Wpłaty przez Benevity', 'Donations through Benevity') + '</h2>' +
    '<div class="payment-instructions"><div class="copy stack tight"><p>' +
    esc(donationText()) +
    '</p><p>' + charityLink(qrTarget()) + '</p>' +
    '</div>' + qr('/qr/charity.svg', qrTarget()) + '</div>' + causeTransfer() + '</div>', 'rules');
}

const steps = () => [
  t('Sprawdź potwierdzone fanty i ich warunki w katalogu.', 'Check the confirmed lots and their terms in the catalog.'),
  t('Licytuj online do zamknięcia. Aktualne minimum jest widoczne przy przedmiocie.', 'Bid online until the cutoff. Each lot shows the current minimum.'),
  t('Po zamknięciu online licytacja może być kontynuowana na scenie lub na papierowych kartach od ostatniej najwyższej oferty online. Gdy nie było ofert, obowiązuje cena wywoławcza.',
    'After the cutoff, bidding may continue on stage or on paper sheets from the last online high bid. A lot without bids opens at the starting price.'),
  t('Na scenie prowadzący wywołuje najwyższą ofertę trzy razy i ogłasza zwycięzcę. Wygrywa najwyższa prawidłowa oferta.',
    'On stage, the MC calls the highest bid three times and announces the winner. The highest valid offer wins.'),
  directTransferOn()
    ? t('Jeśli wygrasz, przekaż wylicytowaną kwotę przez Benevity lub przelewem. Kwotę, link i dane do przelewu znajdziesz w zakładce [[Moje wygrane]]. Organizator zweryfikuje wpłatę przed wydaniem fantu lub ustaleniem realizacji usługi.',
      'If you win, donate your winning pledge through Benevity or by bank transfer. The amount, link and transfer details are under [[My wins]]. An organizer verifies the donation before handover or arranging the service.')
    : t('Jeśli wygrasz, przekaż wylicytowaną kwotę przez Benevity. Kwotę i link znajdziesz w zakładce [[Moje wygrane]]. Organizator zweryfikuje wpłatę przed wydaniem fantu lub ustaleniem realizacji usługi.',
      'If you win, donate your winning pledge through Benevity. The amount and link are under [[My wins]]. An organizer verifies the donation before handover or arranging the service.'),
  t('Organizatorzy raportują udział licytujących, darczyńców i organizatorów na potrzeby wolontariatu.',
    'Organizers report bidders, donors and organizers for volunteer participation recognition.'),
];

async function rules() {
  const list = app.content?.rules?.[app.lang] ?? [];
  const url = benevityUrl();
  const none = t('Dane kontaktowe zostaną podane przed wydarzeniem.', 'Contact details will be given before the event.');
  let contact = '<p>' + t('Zaloguj się, aby zobaczyć dane kontaktowe organizatorów.', "Sign in to see the organizers' contact details.") + ' <a href="#sign-in">' + t('Zaloguj się', 'Sign in') + '</a></p>';
  if (app.me?.signedIn) {
    const cr = await get('/api/contacts');
    const cs = cr.ok ? cr.data.contacts ?? [] : [];
    contact = cs.length ? '<ul>' + cs.map((p) => '<li>' + esc(p.name) + ' — <a href="mailto:' + esc(p.email) + '">' + esc(p.email) + '</a></li>').join('') + '</ul>' : '<p>' + none + '</p>';
  }
  return participantPage(heading(t('Zasady i regulamin', 'Auction rules'), '', true) + '<div class="stack">' +
    '<section class="panel stack"><p class="strong">' + t('Dobrowolna aukcja charytatywna. Wygrywa najwyższa oferta.', 'Voluntary charity auction. The highest bid wins.') + '</p><p><a href="#cause">' + esc(app.content?.cause?.name ?? '') + '</a>' + (url ? ' · ' + charityLink(url) : '') + '</p></section>' +
    '<section class="panel stack"><h2>' + t('Jak wziąć udział', 'How to take part') + '</h2><ol>' + steps().map((s) => '<li>' + esc(s).replace(/\[\[(.+?)\]\]/g, '<a href="#wins">$1</a>') + '</li>').join('') + '</ol></section>' +
    (list.length ? '<section class="panel stack"><h2>' + t('Pełny regulamin', 'Full rules') + '</h2><ol class="rule-list">' + list.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></section>' : '') +
    '<section class="panel stack" id="contact"><h2>' + t('Kontakt', 'Contact') + '</h2>' + contact + '</section>' +
    '</div>', 'rules');
}

registerRoute('wins', wins);
registerRoute('cause', cause, { auth: 'public' });
registerRoute('rules', rules, { auth: 'public' });
