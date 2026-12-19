// Post-auction thank-you mails: review addresses, preview, confirm, then send one by one.
import { t, tr, esc, amount, dateTime, note, heading, badge, button, table, get, post, api, errorText, render, onAction } from '../core.js';
import { registerAdminSection } from '../organizer/shell.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const KINDS = ['winner', 'donor'];

const state = {
  data: null, // last GET /api/admin/thanks
  stale: true,
  emails: {}, // key -> current input value
  sel: {}, // key -> checked
  confirm: null, // 'winner' | 'donor' while the confirmation step is open
  drafts: {}, // key -> { subject, text } unsaved editor drafts; survive leaving the section
  preview: null, // { key, subject, text, html, generated, edited, draftSubject, draftText, msg } | { key, error }
  sending: false,
  live: {}, // key -> { text, type } status updated during a send run
  summary: null, // { sent, skipped, failed, stopped }
  error: null,
};

function errText(d) {
  const m = {
    invalid_field: ({
      subject: t('Temat musi mieć 1–300 znaków i nie może zawierać nowej linii.', 'The subject must be 1–300 characters, on one line.'),
      text: t('Treść musi mieć 1–20000 znaków.', 'The text must be 1–20000 characters.'),
    })[d?.field] ?? t('Nieprawidłowy adres e-mail.', 'Invalid email address.'),
    override_stale: t('Treść edytowana przed zmianą danych – otwórz podgląd, sprawdź i zapisz ponownie albo przywróć wygenerowaną.', 'The text was edited before the data changed – open the preview, check it and save again, or restore the generated text.'),
    override_changed: t('Treść tej wiadomości została zmieniona przez kogoś innego. Zamknij, odśwież i sprawdź ją ponownie.', 'This mail was changed by someone else. Close, reload and review it again.'),
    recipient_not_found: t('Nie znaleziono odbiorcy. Odśwież stronę.', 'Recipient not found. Refresh the page.'),
    send_in_progress: t('Wysyłka do tej osoby już trwa. Spróbuj za chwilę.', 'A send to this person is already in progress. Try again shortly.'),
    mail_unavailable: t('Wysyłka e-maili jest chwilowo niedostępna (dostawcy odrzucili wiadomość). Wysyłanie wstrzymane.', 'Email sending is temporarily unavailable (all providers failed). Sending stopped.'),
  };
  return m[d?.error] ?? errorText(d);
}

const emailOf = (r) => (state.emails[r.key] ?? r.suggestedEmail ?? '').trim();
const validEmail = (e) => EMAIL_RE.test(e);
const domainOf = (e) => e.slice(e.lastIndexOf('@') + 1).toLowerCase();
const foreign = (e) => validEmail(e) && domainOf(e) !== String(state.data.allowedEmailDomain ?? '').toLowerCase();
const all = (kind) => (kind === 'winner' ? state.data.winners : state.data.donors);
const selected = (kind) => all(kind).filter((r) => state.sel[r.key] && validEmail(emailOf(r)));
const lotLabel = (l) => '#' + l.number + ' ' + tr(l.title);

const SOURCE = (s) => ({
  account: [t('z konta', 'from account'), 'success'],
  lot: [t('z karty fantu', 'from the lot'), ''],
  name_match: [t('dopasowano po nazwisku – sprawdź', 'matched by name – check'), 'pending'],
  previous: [t('użyty poprzednio', 'used before'), ''],
}[s] ?? [t('brak adresu', 'no address'), 'pending']);

function lotsSummary(r) {
  if (r.kind === 'winner') return r.lots.map((l) => '#' + esc(l.number) + ' ' + esc(amount(l.pledgeGrosz)) + (l.paid ? ' ✓' : '')).join(', ');
  return r.lots.map((l) => '#' + esc(l.number) + ' ' + (l.outcome === 'sold' ? esc(amount(l.pledgeGrosz)) : esc(t('nie sprzedano', 'not sold')))).join(', ');
}

function statusCell(r) {
  const live = state.live[r.key];
  if (live) return '<span class="small ' + esc(live.type) + '" data-testid="thanks-live-' + esc(r.key) + '">' + esc(live.text) + '</span>';
  if (r.lastSent) {
    return badge(t('wysłano', 'sent'), 'success') + '<br><span class="small muted">' + esc(dateTime(r.lastSent.at)) + ' → ' + esc(r.lastSent.email) + (r.lastSent.byName ? ' (' + esc(r.lastSent.byName) + ')' : '') + '</span>' +
      (r.lastFailure ? '<br><span class="small">' + esc(t('później nieudane: ', 'later failed: ') + r.lastFailure.error) + '</span>' : '');
  }
  if (r.lastFailure) return badge(t('błąd', 'failed'), 'pending') + '<br><span class="small muted">' + esc(r.lastFailure.error ?? '') + ' · ' + esc(r.lastFailure.email) + '</span>';
  return '<span class="muted small">' + t('nie wysłano', 'not sent') + '</span>';
}

function row(r) {
  const email = emailOf(r);
  const [srcLabel, srcType] = SOURCE(r.emailSource);
  const edited = email !== (r.suggestedEmail ?? '');
  const hint = edited && email ? badge(t('zmieniony ręcznie', 'edited by hand'), '') : badge(srcLabel, srcType);
  const bad = email && !validEmail(email) ? ' ' + badge(t('nieprawidłowy adres', 'invalid address'), 'pending') : '';
  const dom = foreign(email) ? ' ' + badge(t('spoza domeny @', 'outside @') + state.data.allowedEmailDomain, 'pending') : '';
  const dis = state.sending || !validEmail(email);
  const ed = r.edited ? ' ' + badge(t('edytowano', 'edited'), 'success') + (r.edited.stale ? ' ' + badge(t('dane się zmieniły – sprawdź', 'data changed – check'), 'pending') : '') : '';
  return [
    '<input type="checkbox" data-thanks-check="' + esc(r.key) + '"' + (state.sel[r.key] && validEmail(email) ? ' checked' : '') + (dis ? ' disabled' : '') + ' aria-label="' + esc(t('Wyślij do ', 'Send to ') + r.name) + '">',
    '<strong>' + esc(r.name || '—') + '</strong>' + (r.kind === 'winner' && r.dueGrosz > 0 ? '<br><span class="small muted">' + esc(t('do zapłaty ', 'due ') + amount(r.dueGrosz)) + '</span>' : ''),
    '<span class="small">' + lotsSummary(r) + '</span>',
    '<input type="email" data-thanks-email="' + esc(r.key) + '" value="' + esc(state.emails[r.key] ?? r.suggestedEmail ?? '') + '" autocomplete="off"' + (state.sending ? ' disabled' : '') + ' aria-label="' + esc(t('Adres e-mail: ', 'Email address: ') + r.name) + '">',
    hint + bad + dom + ed,
    statusCell(r),
    button(t('Podgląd i edycja', 'Preview and edit'), 'thanks-preview', r.key, 'ghost'),
  ];
}

function quota(extra) {
  const p = state.data.mail.providers.find((x) => x.name === 'primary');
  if (!p) return '';
  const left = p.limit ? p.limit - p.sent : null;
  const text = t('E-maile dziś (główny dostawca): ', 'Emails today (primary provider): ') + p.sent + (p.limit ? ' / ' + p.limit : '');
  const over = left !== null && extra > left;
  return '<p class="small" data-testid="thanks-quota">' + esc(text) + '</p>' +
    (over ? note(t('Wybrane wiadomości (' + extra + ') przekraczają pozostały dzienny limit (' + left + '). Część pójdzie przez dostawcę zapasowego albo się nie wyśle.', 'The selection (' + extra + ') exceeds the remaining daily limit (' + left + '). Some may go through the fallback provider or fail.'), 'pending') : '');
}

function section(kind) {
  const list = all(kind);
  const title = kind === 'winner' ? t('Zwycięzcy', 'Winners') : t('Darczyńcy', 'Donors');
  const n = selected(kind).length;
  const body = list.length
    ? table(['', t('Osoba', 'Person'), t('Fanty', 'Lots'), t('Adres e-mail', 'Email address'), t('Źródło adresu', 'Address source'), t('Status', 'Status'), ''], list.map(row))
    : '<p class="muted small">' + t('Brak odbiorców.', 'No recipients.') + '</p>';
  return '<section class="stack tight" data-testid="thanks-' + kind + 's"><h2>' + esc(title) + ' (' + list.length + ')</h2>' + body +
    '<div class="actions"><button type="button" class="btn primary" data-action="thanks-review" data-value="' + kind + '"' + (n === 0 || state.sending ? ' disabled' : '') + '>' +
    esc(t('Przejrzyj i wyślij (' + n + ')', 'Review and send (' + n + ')')) + '</button></div></section>';
}

function confirmPanel() {
  const kind = state.confirm;
  const rows = selected(kind);
  const items = rows.map((r) => {
    const e = emailOf(r);
    const flags = [];
    if (r.lastSent) flags.push(t('PONOWNA WYSYŁKA (już wysłano)', 'RESEND (already sent)'));
    if (r.emailSource === 'name_match' && e === r.suggestedEmail) flags.push(t('adres dopasowany po nazwisku', 'address matched by name'));
    if (r.edited) flags.push(t('(edytowana)', '(edited)'));
    if (r.edited?.stale) flags.push(t('dane zmieniły się po edycji – sprawdź treść', 'data changed since the edit – check the text'));
    if (foreign(e)) flags.push(t('domena spoza @', 'domain outside @') + state.data.allowedEmailDomain);
    const live = state.live[r.key];
    return '<li><strong>' + esc(r.name || '—') + '</strong> → ' + esc(e) + (flags.length ? ' <span class="small">⚠ ' + esc(flags.join('; ')) + '</span>' : '') +
      (live ? ' <span class="small ' + esc(live.type) + '">' + esc(live.text) + '</span>' : '') + '</li>';
  }).join('');
  const done = state.summary;
  return '<div class="panel stack tinted" data-testid="thanks-confirm"><h2>' + esc(t('Potwierdź wysyłkę: ', 'Confirm sending: ') + (kind === 'winner' ? t('zwycięzcy', 'winners') : t('darczyńcy', 'donors'))) + '</h2>' +
    (done ? '' : '<p class="small">' + t('Poniższe wiadomości zostaną wysłane. Sprawdź adresy.', 'The messages below will be sent. Check the addresses.') + '</p>') +
    '<ul class="stack tight plain-list">' + items + '</ul>' + quota(rows.length) +
    (done ? note(t('Wysłano: ', 'Sent: ') + done.sent + ' · ' + t('pominięto: ', 'skipped: ') + done.skipped + ' · ' + t('błędy: ', 'failed: ') + done.failed + (done.stopped ? ' · ' + t('wysyłka wstrzymana', 'sending stopped') : ''), done.failed || done.stopped ? 'error' : 'success') : '') +
    '<div class="actions">' + (done ? button(t('Zamknij', 'Close'), 'thanks-close', '', 'primary')
      : '<button type="button" class="btn primary" data-action="thanks-send" data-value="' + kind + '"' + (state.sending || !rows.length ? ' disabled' : '') + '>' + esc(t('Wyślij ' + rows.length, 'Send ' + rows.length)) + '</button>' +
        '<button type="button" class="btn ghost" data-action="thanks-close"' + (state.sending ? ' disabled' : '') + '>' + t('Anuluj', 'Cancel') + '</button>') + '</div></div>';
}

const dirty = () => !!state.preview && !state.preview.error && (state.preview.draftSubject !== state.preview.subject || state.preview.draftText !== state.preview.text);

function previewPanel() {
  const p = state.preview;
  if (!p) return '';
  if (p.error) return note(p.error, 'error') + '<div>' + button(t('Zamknij', 'Close'), 'thanks-preview-close', '', 'ghost') + '</div>';
  const rec = [...state.data.winners, ...state.data.donors].find((x) => x.key === p.key);
  const to = rec ? emailOf(rec) : '';
  const d = dirty();
  const busy = state.sending || p.busy;
  return '<div class="panel stack tight" data-testid="thanks-preview"><h2>' + t('Podgląd i edycja', 'Preview and edit') + '</h2>' +
    (p.edited ? '<p class="small">' + badge(t('edytowano', 'edited'), 'success') + ' ' + esc(dateTime(p.edited.at) + (p.edited.byName ? ' (' + p.edited.byName + ')' : '')) +
      (p.edited.stale ? ' ' + badge(t('dane się zmieniły – sprawdź', 'data changed – check'), 'pending') : '') + '</p>' : '') +
    '<p class="small"><strong>' + t('Do: ', 'To: ') + '</strong>' + esc(to || t('brak adresu', 'no address')) + '</p>' +
    '<label class="field"><span class="small"><strong>' + t('Temat', 'Subject') + '</strong></span><input type="text" data-thanks-subject maxlength="300" value="' + esc(p.draftSubject) + '" data-testid="thanks-edit-subject"></label>' +
    '<label class="field"><span class="small"><strong>' + t('Treść', 'Text') + '</strong></span><textarea data-thanks-text rows="20" maxlength="20000" style="width:100%;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px" data-testid="thanks-edit-text">' + esc(p.draftText) + '</textarea></label>' +
    (p.msg ? note(p.msg.text, p.msg.type) : '') +
    '<p class="small pending" data-thanks-unsaved' + (d ? '' : ' hidden') + '>' + esc(t('Masz niezapisane zmiany. Zapisz je albo odrzuć, aby zamknąć.', 'You have unsaved changes. Save or discard them to close.')) + '</p>' +
    '<div class="actions">' +
    '<button type="button" class="btn primary" data-action="thanks-override-save" data-thanks-save' + (d && !busy ? '' : ' disabled') + '>' + t('Zapisz zmiany', 'Save changes') + '</button>' +
    '<button type="button" class="btn ghost" data-action="thanks-override-discard" data-thanks-discard' + (d && !busy ? '' : ' disabled') + '>' + t('Odrzuć zmiany', 'Discard changes') + '</button>' +
    (p.edited ? '<button type="button" class="btn ghost" data-action="thanks-override-restore"' + (busy ? ' disabled' : '') + '>' + t('Przywróć wygenerowaną treść', 'Restore generated text') + '</button>' : '') +
    '<button type="button" class="btn ghost" data-action="thanks-preview-close" data-thanks-close-preview' + (d ? ' disabled' : '') + '>' + t('Zamknij', 'Close') + '</button></div>' +
    '<p class="small muted">' + t('Podgląd HTML (zapisana wersja):', 'HTML preview (saved version):') + '</p>' +
    '<iframe sandbox="" srcdoc="' + esc(p.html) + '" title="' + esc(t('Podgląd HTML', 'HTML preview')) + '" style="width:100%;min-height:420px;border:1px solid #CDD9E2;border-radius:8px;background:#fff"></iframe></div>';
}

function syncDraft() {
  const p = state.preview;
  if (!p || p.error) return;
  if (dirty()) state.drafts[p.key] = { subject: p.draftSubject, text: p.draftText }; else delete state.drafts[p.key];
}

function syncPreviewButtons() {
  syncDraft();
  const d = dirty();
  const busy = state.sending || state.preview?.busy;
  document.querySelector('[data-thanks-unsaved]')?.toggleAttribute('hidden', !d);
  document.querySelector('[data-thanks-save]')?.toggleAttribute('disabled', !d || !!busy);
  document.querySelector('[data-thanks-discard]')?.toggleAttribute('disabled', !d || !!busy);
  document.querySelector('[data-thanks-close-preview]')?.toggleAttribute('disabled', d);
}

function view() {
  const d = state.data;
  const prob = [];
  const noContacts = !(d.contacts ?? []).length;
  if (d.problems.lotsWithoutResult.length) prob.push(t('Fanty bez wyniku (nie trafią do żadnej wiadomości): ', 'Lots without a result (in no mail): ') + d.problems.lotsWithoutResult.map((n) => '#' + n).join(', '));
  if (d.problems.lotsWithoutDonor.length) prob.push(t('Fanty bez darczyńcy (nie trafią do wiadomości dla darczyńców): ', 'Lots without a donor (in no donor mail): ') + d.problems.lotsWithoutDonor.map((n) => '#' + n).join(', '));
  return heading(t('Podziękowania', 'Thank-you mails'), t('Suma aukcji: ', 'Auction total: ') + amount(d.auctionTotalGrosz)) + '<div class="stack">' +
    note(t('Sprawdź adresy, w razie potrzeby popraw je, obejrzyj podgląd i dopiero wtedy wyślij. Nic nie zostanie wysłane bez Twojego potwierdzenia.', 'Review the addresses, edit them if needed, preview, then send. Nothing is sent without your confirmation.')) +
    (noContacts ? note(t('Żaden organizator nie jest oznaczony jako kontakt, więc wiadomości dla zwycięzców nie wskażą, dokąd przesłać potwierdzenie wpłaty. Ustaw kontakty w zakładce Organizatorzy.', 'No organizer is marked as a contact, so winner mails will not tell people where to send the payment confirmation. Set contacts in Organizers.'), 'pending') : '') + (state.error ? note(state.error, 'error') : '') + (prob.length ? note(prob.join(' | '), 'pending') : '') + quota(0) +
    section('winner') + section('donor') + (state.confirm ? confirmPanel() : '') + previewPanel() + '</div>';
}

async function page() {
  if (state.stale || !state.data) {
    const r = await get('/api/admin/thanks');
    if (!r.ok) return note(errText(r.data), 'error');
    state.data = r.data;
    state.stale = false;
    for (const r2 of [...r.data.winners, ...r.data.donors]) {
      state.sel[r2.key] = !!r2.suggestedEmail && !r2.lastSent;
    }
  }
  return view();
}

// Unsaved drafts stay in state.drafts when leaving the section; the preview itself is closed.
window.addEventListener("hashchange", () => { state.stale = true; state.preview = null; state.confirm = null; state.summary = null; state.live = {}; });

// Keep edits and checkbox state in module state; re-render only when the view depends on it.
document.addEventListener('input', (e) => {
  const sub = e.target.closest?.('[data-thanks-subject]');
  const txt = e.target.closest?.('[data-thanks-text]');
  if ((sub || txt) && state.preview && !state.preview.error) {
    if (sub) state.preview.draftSubject = sub.value; else state.preview.draftText = txt.value;
    return syncPreviewButtons();
  }
  const el = e.target.closest?.('[data-thanks-email]');
  if (el) state.emails[el.dataset.thanksEmail] = el.value;
});
document.addEventListener('change', (e) => {
  const em = e.target.closest?.('[data-thanks-email]');
  if (em && state.data) {
    state.emails[em.dataset.thanksEmail] = em.value;
    const r = [...state.data.winners, ...state.data.donors].find((x) => x.key === em.dataset.thanksEmail);
    // A freshly typed address on an unchecked, never-sent row is meant to be sent.
    if (r && !r.lastSent && validEmail(em.value.trim())) state.sel[r.key] = true;
    return render();
  }
  const cb = e.target.closest?.('[data-thanks-check]');
  if (cb) { state.sel[cb.dataset.thanksCheck] = cb.checked; render(); }
});

const recOf = (key) => [...state.data.winners, ...state.data.donors].find((x) => x.key === key);
async function refreshData() {
  const r = await get('/api/admin/thanks');
  if (r.ok) state.data = r.data;
}
async function loadPreview(key, msg) {
  const r0 = recOf(key);
  const email = r0 ? emailOf(r0) : '';
  const r = await get('/api/admin/thanks/preview?key=' + encodeURIComponent(key) + (email ? '&email=' + encodeURIComponent(email) : ''));
  state.preview = r.ok ? { key, ...r.data, draftSubject: r.data.subject, draftText: r.data.text, msg } : { key, error: errText(r.data) };
  const dr = state.drafts[key];
  if (r.ok && dr && (dr.subject !== r.data.subject || dr.text !== r.data.text)) {
    state.preview.draftSubject = dr.subject; state.preview.draftText = dr.text;
    state.preview.msg = { text: t('Przywrócono niezapisane zmiany.', 'Unsaved changes restored.'), type: 'pending' };
  } else delete state.drafts[key];
  render();
}
const DIRTY_MSG = () => ({ text: t('Najpierw zapisz zmiany albo je odrzuć.', 'Save or discard your changes first.'), type: 'error' });
onAction('thanks-preview', (key) => { if (dirty()) { state.preview.msg = DIRTY_MSG(); return render(); } return loadPreview(key); });
onAction('thanks-preview-close', () => { if (dirty()) return; state.preview = null; render(); });
onAction('thanks-override-discard', () => { const p = state.preview; if (!p) return; p.draftSubject = p.subject; p.draftText = p.text; p.msg = null; delete state.drafts[p.key]; render(); });
onAction('thanks-override-save', async () => {
  const p = state.preview;
  if (!p || p.busy) return;
  p.busy = true; syncPreviewButtons();
  const r = await api('PUT', '/api/admin/thanks/override', { key: p.key, subject: p.draftSubject, text: p.draftText });
  if (!r.ok) { p.busy = false; p.msg = { text: errText(r.data), type: 'error' }; return render(); }
  delete state.drafts[p.key];
  await refreshData();
  await loadPreview(p.key, { text: t('Zapisano.', 'Saved.'), type: 'success' });
});
onAction('thanks-override-restore', async () => {
  const p = state.preview;
  if (!p || p.busy) return;
  if (dirty()) { p.msg = DIRTY_MSG(); return render(); }
  p.busy = true; syncPreviewButtons();
  const r = await api('DELETE', '/api/admin/thanks/override?key=' + encodeURIComponent(p.key));
  if (!r.ok) { p.busy = false; p.msg = { text: errText(r.data), type: 'error' }; return render(); }
  delete state.drafts[p.key];
  await refreshData();
  await loadPreview(p.key, { text: t('Przywrócono wygenerowaną treść.', 'Generated text restored.'), type: 'success' });
});
onAction('thanks-review', async (kind) => {
  await refreshData();
  state.reviewed = {};
  for (const r of all(kind)) state.reviewed[r.key] = r.edited ? { at: r.edited.at, stale: r.edited.stale } : null;
  state.confirm = kind; state.summary = null; state.live = {}; render();
});
onAction('thanks-close', async () => {
  const wasDone = !!state.summary;
  state.confirm = null; state.summary = null; state.live = {};
  if (wasDone) state.stale = true;
  render();
});
onAction('thanks-send', async (kind) => {
  if (state.sending) return;
  state.sending = true;
  state.live = {};
  const rows = selected(kind);
  const sum = { sent: 0, skipped: 0, failed: 0, stopped: false };
  for (const r of rows) {
    state.live[r.key] = { text: t('wysyłanie…', 'sending…'), type: 'muted' };
    render();
    // Re-check right before sending: an edit that went stale after review must not go out unseen.
    await refreshData();
    const cur = recOf(r.key);
    const rev = state.reviewed?.[r.key] ?? null;
    if (cur?.edited && cur.edited.stale && !rev?.stale) {
      sum.failed++;
      state.live[r.key] = { text: t('błąd: dane zmieniły się po edycji – sprawdź treść i spróbuj ponownie', 'failed: data changed since the edit – check the text and retry'), type: 'error' };
      continue;
    }
    const res = await post('/api/admin/thanks/send', { key: r.key, email: emailOf(r), resend: !!r.lastSent, overrideAt: rev?.at ?? null });
    if (res.ok && res.data.status === 'sent') { sum.sent++; state.live[r.key] = { text: t('wysłano', 'sent'), type: 'success' }; }
    else if (res.ok && res.data.status === 'skipped') { sum.skipped++; state.live[r.key] = { text: t('pominięto (już wysłano)', 'skipped (already sent)'), type: 'muted' }; }
    else {
      sum.failed++;
      state.live[r.key] = { text: t('błąd: ', 'failed: ') + errText(res.data), type: 'error' };
      if (res.status === 503 || res.data?.error === 'mail_unavailable') { sum.stopped = true; break; }
    }
  }
  state.sending = false;
  state.summary = sum;
  render();
});

window.addEventListener('beforeunload', (e) => {
  if (Object.keys(state.drafts).length) { e.preventDefault(); e.returnValue = ''; }
});

registerAdminSection('thanks', () => t('Podziękowania', 'Thank-you mails'), page, 55);
