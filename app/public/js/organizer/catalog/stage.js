// Organizer: stage lineup. Which confirmed lots go on stage and in what order. Never changes amounts.
// Ported from the stage-assignment parts of mock app.js:1282-1356.
import { t, esc, amount, note, heading, badge, button, link, table, get, api, errorText, render, message, onAction } from '../../core.js';
import { registerAdminSection } from '../shell.js';

let lots = []; // confirmed lots in display order, as last loaded
let focusKey = null;

const stageNumbers = () => lots.filter((l) => l.mode === 'stage').sort((a, b) => (a.stageOrder ?? 0) - (b.stageOrder ?? 0)).map((l) => l.number);
const byNumber = (n) => lots.find((l) => l.number === n);

const startCell = (l) => '<strong class="money" data-testid="start-' + esc(l.number) + '">' + amount(l.handoff.amountGrosz) + '</strong> ' +
  (l.handoff.frozen ? badge(t('zamrożona', 'frozen'), 'success') : badge(t('wstępna', 'provisional'), 'pending'));
const lotCell = (l) => '<div class="table-lot"><span class="lot-number">#' + esc(l.number) + '</span><strong>' + esc(l.title_pl) + '</strong></div>';

async function manageStage() {
  const r = await get('/api/admin/handoff');
  if (!r.ok) return note(errorText(r.data), 'error');
  lots = r.data.lots;
  const closed = (r.data.auction.canteenPhase ?? r.data.auction.phase) === 'closed';
  const stage = stageNumbers();
  const rest = lots.filter((l) => l.mode !== 'stage');
  const stageRows = stage.map((n, i) => {
    const l = byNumber(n);
    return ['<span class="strong">' + (i + 1) + '</span>', lotCell(l), startCell(l),
      '<div class="actions">' +
      '<button type="button" class="btn ghost" data-action="stage-up" data-value="' + esc(n) + '" data-key="up-' + esc(n) + '" aria-label="' + t('Przesuń wyżej: fant ' + n, 'Move up: lot ' + n) + '"' + (i === 0 ? ' disabled' : '') + '>↑ ' + t('Wyżej', 'Up') + '</button>' +
      '<button type="button" class="btn ghost" data-action="stage-down" data-value="' + esc(n) + '" data-key="down-' + esc(n) + '" aria-label="' + t('Przesuń niżej: fant ' + n, 'Move down: lot ' + n) + '"' + (i === stage.length - 1 ? ' disabled' : '') + '>↓ ' + t('Niżej', 'Down') + '</button>' +
      '<button type="button" class="btn ghost" data-action="stage-remove" data-value="' + esc(n) + '" aria-label="' + t('Zdejmij ze sceny: fant ' + n, 'Remove from stage: lot ' + n) + '">' + t('Zdejmij ze sceny', 'Remove from stage') + '</button></div>'];
  });
  const restRows = rest.map((l) => [lotCell(l), startCell(l), '<span class="muted">' + t('Arkusz papierowy', 'Paper sheet') + '</span>',
    '<button type="button" class="btn ghost" data-action="stage-add" data-value="' + esc(l.number) + '" aria-label="' + t('Dodaj na scenę: fant ' + l.number, 'Add to stage: lot ' + l.number) + '">' + t('Dodaj na scenę', 'Add to stage') + '</button>']);
  return heading(t('Scena – kolejność', 'Stage lineup'), t('Wybierz, które potwierdzone fanty trafią na scenę, i ustaw ich kolejność. Pozostałe fanty ze stołówki idą na arkusz papierowy. Fanty tylko online nie biorą udziału.', 'Choose which confirmed lots go on stage and set their order. The other canteen lots go on the paper sheet. Online-only lots are not part of this.')) +
    '<div class="stack">' + note(closed
      ? t('Licytacja online fantów na stołówkę jest zamknięta. Kwoty na salę są zamrożone; zmiana kolejności ich nie zmienia.', 'Online bidding for canteen lots is closed. Canteen start amounts are frozen; changing the lineup does not change them.')
      : t('Kwoty na salę są wstępne i mogą się zmienić do zamknięcia online fantów na stołówkę. Kolejność nigdy ich nie zmienia.', 'Canteen start amounts are provisional until online bidding for canteen lots closes. The lineup never changes them.'), closed ? '' : 'pending') +
    '<section class="stack"><h2>' + t('Na scenie', 'On stage') + '</h2>' +
    (stageRows.length ? table([t('Pozycja', 'Position'), t('Fant', 'Lot'), t('Kwota na start w sali', 'Canteen start amount'), t('Kolejność', 'Order')], stageRows) : note(t('Żaden fant nie jest przypisany do sceny.', 'No lot is assigned to the stage.'))) + '</section>' +
    '<section class="stack"><h2>' + t('Arkusz papierowy', 'Paper sheet') + '</h2>' +
    (restRows.length ? table([t('Fant', 'Lot'), t('Kwota na start w sali', 'Canteen start amount'), t('Tryb', 'Route'), t('Akcja', 'Action')], restRows) : note(t('Wszystkie fanty ze stołówki są na scenie.', 'All canteen lots are on stage.'))) + '</section>' +
    '<div class="actions">' + link(t('Ustawienia licytacji', 'Bidding controls'), 'admin/bidding', 'ghost') + '</div></div>';
}

async function save(next, key) {
  const r = await api('PUT', '/api/admin/lineup', { stage: next });
  if (!r.ok) {
    const own = r.data?.error === 'lot_not_confirmed' ? t('Na scenę trafiają tylko potwierdzone fanty.', 'Only confirmed lots can go on stage.') : errorText(r.data);
    message(own, own, 'error');
  } else message('Zapisano kolejność sceny.', 'Stage lineup saved.');
  focusKey = key;
  await render();
  if (focusKey) document.querySelector('[data-key="' + focusKey + '"]:not([disabled])')?.focus();
  focusKey = null;
}
const move = (n, d) => {
  const s = stageNumbers();
  const i = s.indexOf(n);
  const j = i + d;
  if (i < 0 || j < 0 || j >= s.length) return;
  [s[i], s[j]] = [s[j], s[i]];
  return save(s, (d < 0 ? 'up-' : 'down-') + n);
};
onAction('stage-up', (n) => move(n, -1));
onAction('stage-down', (n) => move(n, 1));
onAction('stage-remove', (n) => save(stageNumbers().filter((x) => x !== n), null));
onAction('stage-add', (n) => save([...stageNumbers(), n], null));

registerAdminSection('stage', () => t('Scena – kolejność', 'Stage lineup'), manageStage, 30);
