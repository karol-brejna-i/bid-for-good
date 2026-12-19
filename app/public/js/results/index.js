// Results surface: result entry and correction, settlement and pickup, reports and CSV exports.
// Ported from the mock (app.js handoff, resultForm, settlement, report) onto the frozen M3 API.
import { app, t, tr, esc, amount, dateTime, note, heading, badge, button, link, submit, table, selectOptions, get, post, api, errorText, render, go, message, formError, parseAmount, onAction, onForm } from '../core.js';
import { registerAdminSection } from '../organizer/shell.js';

const enc = encodeURIComponent;
const SOURCE = () => ({ stage: t('Scena', 'Stage'), paper: t('Kartki', 'Paper'), online: t('Oferta online bez przebicia', 'Unbeaten online bid') });
const START_SOURCE = (s) => (s === 'online' ? t('najwyższa oferta online', 'highest online bid') : t('cena wywoławcza', 'opening price'));
const ROLE = () => ({
  online_bidder: t('Licytujący online', 'Online bidder'), in_person_bidder: t('Licytujący na miejscu', 'In-person bidder'),
  winner: t('Zwycięzca', 'Winner'), donor: t('Darczyńca', 'Donor'), organizer: t('Organizator', 'Organizer'),
});
const STATUS = (s) => ({
  pending: [t('Oczekuje na wpłatę', 'Awaiting payment'), 'pending'],
  verified: [t('Wpłata potwierdzona', 'Payment verified'), 'success'],
  handed_over: [t('Przekazano', 'Handed over'), 'success'],
}[s] ?? [s, '']);

/** Extra error texts for the result and settlement endpoints; falls back to core.errorText. */
function errText(d) {
  const e = d?.error;
  const m = {
    window_not_closed: t('Wyniki można wpisać dopiero po zamknięciu licytacji online.', 'Results can only be entered after online bidding has closed.'),
    pledge_below_start: t('Deklaracja jest poniżej kwoty startowej. Minimum to ' + amount(d?.minimumGrosz) + '.', 'The pledge is below the starting amount. The minimum is ' + amount(d?.minimumGrosz) + '.'),
    settlement_in_progress: t('Wpłata została już potwierdzona lub przekazana. Najpierw cofnij potwierdzenie w sekcji „Wpłaty i odbiór”, potem popraw wynik.', 'Payment is already verified or handed over. Undo the verification under “Settlement and pickup” first, then correct the result.'),
    stale_version: t('Ktoś inny zmienił ten wynik. Odśwież stronę i spróbuj ponownie.', 'Someone else changed this result. Refresh the page and try again.'),
    reconciliation_note_required: t('Kwota startowa użyta na sali (' + amount(d?.usedGrosz) + ') różni się od ustalonej (' + amount(d?.authoritativeGrosz) + '). Opisz różnicę w polu wyjaśnienia.', 'The starting amount used in the room (' + amount(d?.usedGrosz) + ') differs from the authoritative one (' + amount(d?.authoritativeGrosz) + '). Explain the difference in the reconciliation note.'),
    online_winner_mismatch: t('Przy źródle „oferta online” zwycięzcą musi być osoba prowadząca online.', 'With the “unbeaten online bid” source the winner must be the online leader.'),
    online_pledge_mismatch: t('Przy źródle „oferta online” deklaracja musi wynosić ' + amount(d?.expectedGrosz) + '.', 'With the “unbeaten online bid” source the pledge must be ' + amount(d?.expectedGrosz) + '.'),
    no_online_bid: t('Ten fant nie ma oferty online, więc źródło „oferta online” jest niemożliwe.', 'This lot has no online bid, so the “unbeaten online bid” source is not possible.'),
    person_email_not_allowed: t('Użyj służbowego adresu w domenie @' + (d?.domain ?? '') + '.', 'Use a corporate address in the @' + (d?.domain ?? '') + ' domain.'),
    correction_note_required: t('Korekta wymaga notatki z powodem zmiany.', 'A correction needs a note explaining the change.'),
    payment_not_verified: t('Najpierw potwierdź wpłatę. Przekazanie jest możliwe dopiero po potwierdzeniu.', 'Verify the payment first. Handover is only possible after verification.'),
    evidence_required: t('Podaj potwierdzenie lub numer referencyjny.', 'Enter a confirmation note or reference.'),
    reason_required: t('Podaj powód cofnięcia potwierdzenia.', 'Enter a reason for undoing the verification.'),
    already_verified: t('Wpłata jest już potwierdzona.', 'The payment is already verified.'),
    already_handed_over: t('Ten fant został już przekazany.', 'This lot was already handed over.'),
    not_verified: t('Wpłata nie jest w stanie „potwierdzona”.', 'The payment is not in the “verified” state.'),
    no_pledge: t('Brak deklaracji dla tego fantu.', 'There is no pledge for this lot.'),
    lot_not_confirmed: t('Ten fant nie jest opublikowany.', 'This lot is not published.'),
    invalid_source: t('Wybierz źródło wyniku.', 'Choose the result source.'),
    invalid_field: t('Nieprawidłowa wartość pola.', 'Invalid field value.'),
    field_too_long: t('Tekst jest za długi.', 'The text is too long.'),
  };
  return m[e] ?? errorText(d);
}
const errField = { pledge_below_start: 'pledgePln', online_pledge_mismatch: 'pledgePln', invalid_amount: 'pledgePln', whole_pln_only: 'pledgePln', reconciliation_note_required: 'reconciliationNote', online_winner_mismatch: 'winnerEmail', person_email_not_allowed: 'winnerEmail', correction_note_required: 'note', no_online_bid: 'source', invalid_source: 'source' };

const lotName = (l) => '<div class="table-lot"><span class="lot-number">#' + esc(l.number) + '</span><strong>' + esc(tr({ pl: l.title_pl, en: l.title_en || l.title_pl })) + '</strong></div>';
const route = (l) => (l.mode === 'stage' ? t('Scena', 'Stage') + ' · ' + (l.stageOrder ?? '—') : l.mode === 'online' ? t('Tylko online', 'Online only') : t('Kartki', 'Paper'));
const outcomeBadge = (l) => (!l.result ? badge(t('Brak wyniku', 'No result'), 'pending') : l.result.outcome === 'sold' ? badge(t('Sprzedano', 'Sold'), 'success') : badge(t('Nie sprzedano', 'Unsold')));
const sortLots = (lots) => lots.slice().sort((a, b) => {
  if (a.mode !== b.mode) return a.mode === 'stage' ? -1 : 1;
  return a.mode === 'stage' ? (a.stageOrder ?? 1e9) - (b.stageOrder ?? 1e9) || a.number.localeCompare(b.number) : a.number.localeCompare(b.number);
});
const person = (p) => (p ? esc(p.name || p.email) + '<br><span class="small muted">' + esc(p.email) + '</span>' : '—');
const startLine = (l) => '<strong class="money">' + amount(l.startGrosz) + '</strong> <span class="small muted">(' + esc(START_SOURCE(l.startSource)) + ')</span>';
const backLink = (to, label) => '<a class="small strong" href="#' + to + '">← ' + esc(label) + '</a>';
const closedNote = () => note(t('Wyniki wpisujemy po zamknięciu licytacji online. Do tego czasu kwoty startowe mogą się jeszcze zmienić.', 'Results are entered after online bidding closes. Until then the starting amounts may still change.'), 'pending');

// ---- results list (mock handoff 1282-1356) --------------------------------
async function resultsList() {
  const r = await get('/api/admin/results');
  if (!r.ok) return note(errText(r.data), 'error');
  const anyClosed = r.data.lots.some((l) => l.closed);
  const lots = sortLots(r.data.lots);
  const done = lots.filter((l) => l.result).length;
  const rows = lots.map((l) => [
    lotName(l), esc(route(l)), startLine(l), l.result?.outcome === 'sold' ? person(l.result.winner) : '—', outcomeBadge(l) + (l.result?.outcome === 'sold' ? '<br><span class="small money">' + amount(l.result.pledgeGrosz) + '</span>' : ''),
    l.closed ? link(l.result ? t('Popraw wynik', 'Correct result') : t('Wpisz wynik', 'Record result'), 'admin/result/' + l.number, 'ghost') : '—',
  ]);
  return heading(t('Wyniki', 'Results'), t('Wpisz wyniki licytacji na sali albo oznacz fant jako niesprzedany.', 'Enter the in-person bidding results, or mark a lot unsold.')) +
    '<div class="stack">' + (anyClosed ? '<p class="small muted" data-testid="results-progress">' + t('Wyniki wpisane: ', 'Results recorded: ') + done + ' / ' + lots.length + '</p>' : closedNote() + '<div>' + link(t('Ustawienia licytacji', 'Bidding controls'), 'admin/bidding', 'ghost') + '</div>') +
    table([t('Fant', 'Lot'), t('Tryb na sali', 'In-person route'), t('Kwota startowa', 'Starting amount'), t('Zwycięzca', 'Winner'), t('Wynik', 'Result'), t('Akcje', 'Actions')], rows) +
    '<p class="small muted">' + t('Kwota startowa to najwyższa oferta online albo cena wywoławcza, gdy nikt nie licytował online.', 'The starting amount is the highest online bid, or the opening price if nobody bid online.') + '</p></div>';
}

// ---- result form (mock resultForm 1357-1449) ------------------------------
const participantRow = () =>
  '<div class="participant-row"><label>' + t('E-mail licytującego', 'Bidder email') + '<input type="email" name="pEmail" autocomplete="off" list="people-list" data-person-lookup></label>' +
  '<label>' + t('Imię i nazwisko licytującego (opcjonalnie)', 'Bidder name (optional)') + '<input type="text" name="pName" autocomplete="off"></label>' +
  '<button type="button" class="btn ghost" data-action="remove-row">' + t('Usuń wiersz', 'Remove row') + '</button></div>';

function resultForm(l, auction) {
  const res = l.result;
  const locked = l.settlement && l.settlement.status !== 'pending';
  const head = backLink('admin/results', t('Wyniki', 'Results')) + heading('#' + l.number + ' · ' + tr({ pl: l.title_pl, en: l.title_en || l.title_pl }), route(l));
  if (!l.closed) return head + closedNote();
  const sold = res ? res.outcome === 'sold' : true;
  const parts = l.participants.length
    ? '<ul class="stack tight plain-list" data-testid="participants">' + l.participants.map((p) => '<li class="row"><span>' + esc(p.name || p.email) + ' <span class="small muted">' + esc(p.email) + '</span></span>' +
      (locked ? '' : '<button type="button" class="btn ghost" data-action="remove-participant" data-value="' + esc(l.number + '/' + p.id) + '" aria-label="' + esc(t('Usuń uczestnika ', 'Remove participant ') + (p.name || p.email)) + '">' + t('Usuń', 'Remove') + '</button>') + '</li>').join('') + '</ul>'
    : '<p class="small muted">' + t('Nie dodano jeszcze innych licytujących.', 'No other bidders added yet.') + '</p>';
  const summary = res
    ? '<div class="panel stack tight" data-testid="current-result">' + '<div class="row">' + outcomeBadge(l) + (res.outcome === 'sold' ? '<strong class="money">' + amount(res.pledgeGrosz) + '</strong><span>' + person(res.winner).replace('<br>', ' ') + '</span><span class="small muted">' + esc(SOURCE()[res.source] ?? '') + '</span>' : '') + '</div>' +
      '<p class="small muted">' + t('Zapisał(a) ', 'Recorded by ') + esc(res.recordedBy?.name || res.recordedBy?.email || '—') + ' · ' + dateTime(res.recordedAt) + ' · v' + res.version + (res.note ? ' · ' + esc(res.note) : '') + '</p></div>'
    : '';
  if (locked) {
    return head + '<div class="stack">' + summary + note(errText({ error: 'settlement_in_progress' }), 'pending') + link(t('Przejdź do wpłat i odbioru', 'Open settlement and pickup'), 'admin/settlement', 'primary') +
      '<section class="stack tight"><h2>' + t('Pozostali licytujący', 'Other bidders') + '</h2>' + parts + '</section></div>';
  }
  const leader = l.onlineLeader;
  return head + '<div class="stack">' + summary +
    '<form class="panel tinted stack result-form" data-form="result" data-number="' + esc(l.number) + '" data-version="' + (res ? res.version : '') + '" data-start-pln="' + l.startGrosz / 100 + '"' +
    ' data-leader-email="' + esc(leader?.email ?? '') + '" data-leader-name="' + esc(leader?.name ?? '') + '" novalidate>' +
    '<h2>' + (res ? t('Popraw wynik', 'Correct the result') : t('Wpisz wynik', 'Record result')) + '</h2>' +
    '<p class="note" data-testid="start-info">' + t('Kwota startowa: ', 'Starting amount: ') + '<strong class="money">' + amount(l.startGrosz) + '</strong> (' + esc(START_SOURCE(l.startSource)) + '). ' + t('Deklaracja nie może być niższa.', 'The pledge cannot be lower.') +
    (leader ? ' ' + t('Prowadzi online: ', 'Online leader: ') + esc(leader.name || leader.email) + ' (' + esc(leader.email) + ').' : '') + '</p>' +
    '<label>' + t('Wynik', 'Outcome') + '<select name="outcome" data-result-type>' + selectOptions([['sold', t('Sprzedano', 'Sold')], ['unsold', t('Nie sprzedano', 'Unsold')]], sold ? 'sold' : 'unsold') + '</select></label>' +
    '<fieldset class="stack" data-sold-fields' + (sold ? '' : ' disabled hidden') + '><legend>' + t('Zwycięzca i deklaracja', 'Winner and pledge') + '</legend>' +
    '<label>' + t('Źródło wyniku', 'Result source') + '<select name="source" data-source>' + selectOptions([['stage', SOURCE().stage], ['paper', SOURCE().paper], ...(leader ? [['online', SOURCE().online]] : [])], res?.source ?? 'stage') + '</select></label>' +
    '<div class="fields"><label>' + t('E-mail służbowy zwycięzcy', 'Winner corporate email') + '<input type="email" name="winnerEmail" required autocomplete="off" list="people-list" data-person-lookup data-name-field="winnerName" value="' + esc(res?.winner?.email ?? '') + '"></label>' +
    '<label>' + t('Imię i nazwisko zwycięzcy (opcjonalnie)', 'Winner name (optional)') + '<input type="text" name="winnerName" autocomplete="off" value="' + esc(res?.winner?.name ?? '') + '"></label>' +
    '<label>' + t('Deklarowana kwota (PLN)', 'Pledged amount (PLN)') + '<input type="text" name="pledgePln" inputmode="numeric" required value="' + (res?.pledgeGrosz ? res.pledgeGrosz / 100 : '') + '"></label></div>' +
    '<details' + (res?.startGroszUsed || res?.reconciliationNote ? ' open' : '') + '><summary class="small strong">' + t('Kwota startowa na sali była inna?', 'Did the room start from a different amount?') + '</summary><div class="fields">' +
    '<label>' + t('Kwota startowa faktycznie użyta (PLN)', 'Starting amount actually used (PLN)') + '<input type="text" name="startPlnUsed" inputmode="numeric" value="' + (res?.startGroszUsed ? res.startGroszUsed / 100 : '') + '"></label>' +
    '<label>' + t('Wyjaśnienie różnicy kwoty startowej', 'Reconciliation note for the starting amount') + '<input type="text" name="reconciliationNote" maxlength="1000" value="' + esc(res?.reconciliationNote ?? '') + '"></label></div></details></fieldset>' +
    '<section class="stack tight"><h2>' + t('Pozostali licytujący na sali', 'Other in-person bidders') + '</h2><p class="small muted">' + t('Osoby, które licytowały, ale nie wygrały. Zwycięzca jest dodawany automatycznie.', 'People who bid but did not win. The winner is added automatically.') + '</p>' + parts +
    '<div class="stack tight" data-rows></div><div>' + button(t('Dodaj licytującego', 'Add a bidder'), 'add-row', '', 'ghost') + '</div></section>' +
    '<label>' + (res ? t('Powód korekty (wymagany)', 'Reason for correction (required)') : t('Notatka (opcjonalnie)', 'Note (optional)')) + '<textarea name="note" rows="2" maxlength="1000"' + (res ? ' required' : '') + '></textarea></label>' +
    '<div class="actions">' + submit(res ? t('Zapisz korektę', 'Save correction') : t('Zapisz wynik', 'Save result')) + link(t('Anuluj', 'Cancel'), 'admin/results', 'ghost') + '</div></form></div>' +
    '<datalist id="people-list"></datalist>';
}

async function resultPage(number) {
  const [r, a] = await Promise.all([get('/api/admin/results/' + enc(number)), get('/api/auction', { allow401: true })]);
  if (!r.ok) return note(errText(r.data), 'error');
  return resultForm(r.data.lot, a.data);
}

// People lookup: suggestions for email inputs, name autofill when a known email is picked.
const known = new Map();
let lookupTimer;
document.addEventListener('input', (e) => {
  const el = e.target.closest?.('[data-person-lookup]');
  if (!el) return;
  clearTimeout(lookupTimer);
  const q = el.value.trim();
  if (q.length < 2) return;
  lookupTimer = setTimeout(async () => {
    const r = await get('/api/admin/people?q=' + enc(q));
    const list = document.getElementById('people-list');
    if (!r.ok || !list) return;
    for (const p of r.data.people) known.set(p.email.toLowerCase(), p);
    list.innerHTML = r.data.people.map((p) => '<option value="' + esc(p.email) + '" label="' + esc(p.name) + '"></option>').join('');
  }, 200);
});
document.addEventListener('change', (e) => {
  const el = e.target;
  const form = el.closest?.('form[data-form="result"]');
  if (!form) return;
  if (el.matches('[data-result-type]')) {
    const fs = form.querySelector('[data-sold-fields]');
    const sold = el.value === 'sold';
    fs.hidden = !sold;
    fs.disabled = !sold;
  } else if (el.matches('[data-source]') && el.value === 'online') {
    form.elements.winnerEmail.value = form.dataset.leaderEmail;
    if (!form.elements.winnerName.value) form.elements.winnerName.value = form.dataset.leaderName;
    form.elements.pledgePln.value = form.dataset.startPln;
  } else if (el.matches('[data-person-lookup]')) {
    const p = known.get(el.value.trim().toLowerCase());
    const nameInput = el.dataset.nameField ? form.elements[el.dataset.nameField] : el.closest('.participant-row')?.querySelector('[name=pName]');
    if (p && nameInput && !nameInput.value) nameInput.value = p.name;
  }
});

onAction('add-row', (v, el) => {
  const box = el.closest('form').querySelector('[data-rows]');
  box.insertAdjacentHTML('beforeend', participantRow());
  box.lastElementChild.querySelector('input').focus();
});
onAction('remove-row', (v, el) => el.closest('.participant-row').remove());
onAction('remove-participant', async (v) => {
  const [number, id] = v.split('/');
  const r = await api('DELETE', '/api/admin/results/' + enc(number) + '/participants/' + enc(id));
  message(r.ok ? 'Uczestnik usunięty z listy.' : errText(r.data), r.ok ? 'Participant removed from the list.' : errText(r.data), r.ok ? 'success' : 'error');
  render();
});

onForm('result', async (form, fd) => {
  form.querySelectorAll('[aria-invalid]').forEach((f) => f.removeAttribute('aria-invalid'));
  const body = { outcome: fd.get('outcome'), note: String(fd.get('note') ?? '').trim() };
  if (form.dataset.version) body.version = Number(form.dataset.version);
  if (body.outcome === 'sold') {
    body.source = fd.get('source');
    body.winnerEmail = String(fd.get('winnerEmail') ?? '').trim();
    body.winnerName = String(fd.get('winnerName') ?? '').trim();
    const g = parseAmount(fd.get('pledgePln'));
    if (g === null || g === 0) return formError(form, errorText({ error: 'invalid_amount' }), 'pledgePln');
    if (g % 100) return formError(form, errorText({ error: 'whole_pln_only' }), 'pledgePln');
    body.pledgePln = g / 100;
    const used = String(fd.get('startPlnUsed') ?? '').trim();
    if (used) {
      const u = parseAmount(used);
      if (u === null || u === 0 || u % 100) return formError(form, errorText({ error: 'whole_pln_only' }), 'startPlnUsed');
      body.startPlnUsed = u / 100;
    }
    body.reconciliationNote = String(fd.get('reconciliationNote') ?? '').trim();
  }
  const emails = fd.getAll('pEmail'), names = fd.getAll('pName');
  body.participants = emails.map((email, i) => ({ email: String(email).trim(), name: String(names[i] ?? '').trim() })).filter((p) => p.email);
  const r = await api('PUT', '/api/admin/results/' + enc(form.dataset.number), body);
  if (!r.ok) return formError(form, errText(r.data), errField[r.data?.error]);
  message(r.data.unchanged ? 'Brak zmian. Wynik był już zapisany.' : 'Wynik fantu #' + form.dataset.number + ' zapisany.', r.data.unchanged ? 'No changes. The result was already saved.' : 'Result for lot #' + form.dataset.number + ' saved.');
  go('admin/results');
});

// ---- settlement (mock 1450-1518) ------------------------------------------
function settlementCard(l) {
  const s = l.settlement ?? { status: 'pending' };
  const [label, type] = STATUS(s.status);
  const service = l.category === 'service';
  const n = esc(l.number);
  const verifyPart = s.status === 'pending'
    ? '<form class="stack tight" data-form="verify" data-number="' + n + '"><label>' + t('Potwierdzenie lub numer referencyjny', 'Confirmation note or receipt reference') + '<input name="evidence" required maxlength="500"></label><div>' + submit(t('Potwierdź wpłatę', 'Verify payment')) + '</div></form>'
    : '<p class="small muted">' + t('Potwierdzono ', 'Verified ') + dateTime(s.verifiedAt) + ' · ' + esc(s.evidence ?? '') + (s.verifiedBy ? ' · ' + esc(s.verifiedBy.name || s.verifiedBy.email) : '') + '</p>' +
      (s.status === 'verified' ? '<details><summary class="small strong">' + t('Cofnij potwierdzenie', 'Undo verification') + '</summary><form class="stack tight" data-form="unverify" data-number="' + n + '"><label>' + t('Powód cofnięcia', 'Reason') + '<input name="reason" required maxlength="500"></label><div>' + submit(t('Cofnij potwierdzenie', 'Undo verification'), 'ghost') + '</div></form></details>' : '');
  const handoverPart = s.status === 'handed_over'
    ? '<p class="small muted">' + (s.handoverKind === 'service_intro' ? t('Przedstawiono darczyńcę i zwycięzcę ', 'Introduction made ') : t('Wydano przedmiot ', 'Item handed over ')) + dateTime(s.handoverAt) + (s.handoverNote ? ' · ' + esc(s.handoverNote) : '') + '</p>'
    : '<form class="stack tight" data-form="handover" data-number="' + n + '"><h3>' + t('Przekazanie', 'Handover') + '</h3>' +
      '<label>' + t('Rodzaj', 'Kind') + '<select name="kind"' + (s.status === 'pending' ? ' disabled' : '') + '>' + selectOptions([['physical', t('Wydanie przedmiotu', 'Physical handover')], ['service_intro', t('Przedstawienie darczyńcy i zwycięzcy', 'Service introduction')]], service ? 'service_intro' : 'physical') + '</select></label>' +
      '<label>' + t('Notatka (opcjonalnie)', 'Note (optional)') + '<input name="note" maxlength="2000"' + (s.status === 'pending' ? ' disabled' : '') + '></label>' +
      '<div class="actions"><button class="btn primary" type="submit"' + (s.status === 'pending' ? ' disabled aria-describedby="hint-' + n + '"' : '') + '>' + (service ? t('Zapisz przedstawienie', 'Record introduction') : t('Zapisz wydanie', 'Record handover')) + '</button>' +
      (s.status === 'pending' ? '<span class="small muted" id="hint-' + n + '">' + t('Najpierw potwierdź wpłatę.', 'Verify the payment first.') + '</span>' : '') + '</div></form>';
  const voucherLink = '<div class="actions">' + link(t('Drukuj bon', 'Print voucher'), 'voucher/' + l.number, 'ghost', true) + '</div>';
  const intro = service && s.status !== 'pending'
    ? '<div class="stack tight">' + button(t('Pokaż treść przedstawienia', 'Show introduction'), 'show-intro', l.number, 'ghost') + '<div id="intro-' + n + '" aria-live="polite"></div></div>' : '';
  return '<article class="panel stack settle-card" data-testid="settle-' + n + '"><div class="row between"><div>' + lotName(l) +
    '<p class="small">' + person(l.result.winner).replace('<br>', ' · ') + ' · <strong class="money">' + amount(l.result.pledgeGrosz) + '</strong></p></div>' + badge(label, type) + '</div>' +
    '<p class="small muted">' + esc(tr({ pl: l.fulfillment_pl, en: l.fulfillment_en || l.fulfillment_pl })) + '</p>' + verifyPart + handoverPart + intro + voucherLink + '</article>';
}
async function settlementPage() {
  const r = await get('/api/admin/results');
  if (!r.ok) return note(errText(r.data), 'error');
  const sold = sortLots(r.data.lots).filter((l) => l.result?.outcome === 'sold');
  return heading(t('Wpłaty i odbiór', 'Settlement and pickup'), (app.content?.charity?.directTransfer
    ? t('Zwycięzcy płacą przez Benevity (zalecane) lub przelewem z tytułem „…, nr <numer fantu>”. Tutaj zapisujemy potwierdzenie i przekazanie.', 'Winners pay through Benevity (recommended) or by bank transfer titled “…, nr <lot number>”. Record the verification and the handover here.')
    : t('Zwycięzcy płacą przez Benevity. Tutaj zapisujemy potwierdzenie i przekazanie.', 'Winners pay through Benevity. Record the verification and the handover here.'))) +
    '<div class="stack">' + (sold.length ? sold.map(settlementCard).join('') : note(t('Zapisz wynik sprzedanego fantu, aby rozpocząć rozliczenie.', 'Record a sold result to start settlement.'))) + '</div>';
}
async function settleCall(form, path, body, ok) {
  const r = await post('/api/admin/settlements/' + enc(form.dataset.number) + '/' + path, body);
  if (!r.ok) return formError(form, errText(r.data));
  message(ok[0], ok[1]);
  render();
}
onForm('verify', (f, fd) => settleCall(f, 'verify', { evidence: String(fd.get('evidence') ?? '').trim() }, ['Wpłata potwierdzona.', 'Payment verified.']));
onForm('unverify', (f, fd) => settleCall(f, 'unverify', { reason: String(fd.get('reason') ?? '').trim() }, ['Potwierdzenie cofnięte.', 'Verification undone.']));
onForm('handover', (f, fd) => settleCall(f, 'handover', { kind: fd.get('kind'), note: String(fd.get('note') ?? '').trim() }, ['Przekazanie zapisane.', 'Handover recorded.']));
onAction('show-intro', async (number) => {
  const box = document.getElementById('intro-' + number);
  const r = await get('/api/admin/settlements/' + enc(number) + '/introduction?lang=' + app.lang);
  if (!r.ok) { box.innerHTML = note(errText(r.data), 'error'); return; }
  box.innerHTML = '<label>' + t('Treść przedstawienia', 'Introduction text') + '<textarea readonly rows="12" data-intro-text>' + esc(r.data.text) + '</textarea></label><div class="actions">' +
    button(t('Kopiuj', 'Copy'), 'copy-intro', number, 'ghost') + '<span class="small muted" data-copy-status role="status"></span></div>';
});
onAction('copy-intro', async (number, el) => {
  const box = document.getElementById('intro-' + number);
  const ta = box.querySelector('textarea');
  let ok = false;
  try { await navigator.clipboard.writeText(ta.value); ok = true; } catch { ta.select(); try { ok = document.execCommand('copy'); } catch { ok = false; } }
  box.querySelector('[data-copy-status]').textContent = ok ? t('Skopiowano.', 'Copied.') : t('Nie udało się skopiować. Zaznacz tekst i skopiuj ręcznie.', 'Copy failed. Select the text and copy it manually.');
  void el;
});

// ---- reports (mock 1519-1593) ---------------------------------------------
async function reportsPage() {
  const r = await get('/api/admin/reports/summary');
  if (!r.ok) return note(errText(r.data), 'error');
  const k = r.data.totals;
  const tiles = [
    ['confirmedLots', t('Potwierdzone fanty', 'Confirmed lots'), k.confirmedLots], ['soldLots', t('Sprzedane', 'Sold'), k.soldLots], ['unsoldLots', t('Niesprzedane', 'Unsold'), k.unsoldLots],
    ['awaitingResult', t('Czeka na wynik', 'Awaiting result'), k.awaitingResult], ['pledgedGrosz', t('Zadeklarowana kwota', 'Pledged total'), amount(k.pledgedGrosz)],
    ['verifiedGrosz', t('Potwierdzona kwota', 'Verified total'), amount(k.verifiedGrosz)], ['pendingSettlements', t('Oczekujące wpłaty', 'Pending settlements'), k.pendingSettlements],
    ['pendingGrosz', t('Kwota oczekująca', 'Pending amount'), amount(k.pendingGrosz)], ['handedOver', t('Przekazane', 'Handed over'), k.handedOver],
    ['uniqueParticipants', t('Unikalni uczestnicy', 'Unique participants'), k.uniqueParticipants], ['onlineBids', t('Oferty online', 'Online bids'), k.onlineBids],
  ];
  const roles = ROLE();
  const dl = (file, label) => '<div class="download"><strong>' + esc(label) + '</strong> <span class="actions">' +
    ['pl', 'en'].map((c) => '<a class="btn ghost" download href="/api/admin/exports/' + file + '?lang=' + c + '" data-testid="dl-' + file + '-' + c + '">' + (c === 'pl' ? 'PL' : 'EN') + ' · ' + esc(file) + '</a>').join('') + '</span></div>';
  return heading(t('Raporty', 'Reports')) + '<div class="stack"><div class="stats">' +
    tiles.map(([key, label, value]) => '<div class="panel"><p class="small muted">' + esc(label) + '</p><strong class="amount money" data-testid="stat-' + key + '">' + esc(value) + '</strong></div>').join('') + '</div>' +
    note(t('Zapisane wyniki i obecność na sali po licytacji na sali zasilają te liczby. Przed wpisaniem wyników część wartości będzie zerowa.', 'Recorded outcomes and participation drive these figures after the in-person bidding. Before results are entered some values will be zero.')) +
    '<section class="stack"><h2>' + t('Pliki CSV', 'CSV downloads') + '</h2><p class="small muted">' + t('UTF-8 z BOM, otwierają się poprawnie w Excelu. Wersje PL i EN różnią się nagłówkami.', 'UTF-8 with BOM, they open correctly in Excel. PL and EN differ in headers.') + '</p>' +
    dl('people.csv', t('Osoby', 'People')) + dl('results.csv', t('Wyniki', 'Results')) + dl('handoff.csv', t('Lista na salę', 'Canteen handoff list')) + '</section>' +
    '<section class="stack"><h2>' + t('Osoby', 'People') + '</h2><p class="small muted">' + t('Godziny wolontariatu są rozliczane poza aplikacją.', 'Volunteer hours are determined outside the app.') + '</p>' +
    table([t('Osoba', 'Name'), t('E-mail', 'Email'), t('Role', 'Roles'), t('Pierwsza aktywność', 'First activity')],
      r.data.people.map((p) => [esc(p.name || '—'), esc(p.email), esc(p.roles.map((x) => roles[x] ?? x).join(', ')), dateTime(p.firstAt)])) + '</section></div>';
}

registerAdminSection('results', () => t('Wyniki', 'Results'), (parts) => (parts[1] === 'result' && parts[2] ? resultPage(parts[2]) : resultsList()), 40, ['result']);
registerAdminSection('settlement', () => t('Wpłaty i odbiór', 'Settlement and pickup'), settlementPage, 50);
registerAdminSection('reports', () => t('Raporty', 'Reports'), reportsPage, 60);
