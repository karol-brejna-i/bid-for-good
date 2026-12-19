import { test, expect, type Page } from '@playwright/test';
import { resetServer, signInWithCode, BIDDER_A, BIDDER_B, ORGANIZER } from './helpers';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function csrf(page: Page) {
  return (await (await page.request.get('/api/me')).json()).csrf as string;
}
async function signIn(page: Page, email: string) {
  await page.goto('/');
  await signInWithCode(page, email);
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ request }) => resetServer(request));

test('organizer intake, publication, conflict, upload, lineup, roles', async ({ browser }) => {
  const errors: string[] = [];
  const watch = (p: Page) => { p.on('pageerror', (e) => errors.push(String(e))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); };
  const org = await (await browser.newContext()).newPage();
  const bid = await (await browser.newContext()).newPage();
  watch(org); watch(bid);
  await signIn(org, ORGANIZER);
  await signIn(bid, BIDDER_A);

  // catalog table
  await org.goto('/#admin/catalog');
  await expect(org.getByRole('heading', { name: 'Katalog i darczyńcy' })).toBeVisible();
  await expect(org.getByRole('row', { name: /#99/ }).locator('.badge', { hasText: 'Szkic' })).toBeVisible();
  await expect(org.getByRole('row', { name: /#02/ }).locator('.badge', { hasText: 'Potwierdzony' })).toBeVisible();

  // create draft lot 18
  await org.getByRole('link', { name: 'Dodaj przedmiot' }).click();
  await org.getByLabel('Numer fantu').fill('18');
  await org.getByLabel('Tytuł po polsku').fill('Testowy fant czternasty');
  await org.getByLabel('Tytuł po angielsku').fill('Test lot fourteen');
  await org.getByLabel('Darczyńca – imię i nazwisko').fill('Dana Darczyńca');
  await org.getByLabel('Proponowana cena wywoławcza').fill('80');
  await org.getByRole('button', { name: 'Zapisz przedmiot' }).click();
  await expect(org.getByRole('heading', { name: /#18/ })).toBeVisible();
  await expect(org.getByText('Obecny status:')).toContainText('Szkic');

  // participant cannot see the draft
  await bid.goto('/#lot/18');
  await expect(bid.getByRole('heading', { name: 'Przedmiot niedostępny' })).toBeVisible();

  // upload a PNG
  await org.locator('input[name=photo]').setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: PNG });
  await org.getByRole('button', { name: 'Zapisz przedmiot' }).click();
  await expect(org.locator('img.organizer-photo')).toBeVisible();
  await expect.poll(() => org.locator('img.organizer-photo').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);

  // stale version -> conflict message with reload prompt
  const token = await csrf(org);
  const cur = (await (await org.request.get('/api/admin/lots/18')).json()).lot;
  const bump = await org.request.patch('/api/admin/lots/18', { headers: { 'x-csrf-token': token }, data: { version: cur.version, title_en: 'Changed elsewhere' } });
  expect(bump.ok()).toBeTruthy();
  await org.getByLabel('Opis po polsku').fill('Opis z przestarzałą wersją');
  await org.getByRole('button', { name: 'Zapisz przedmiot' }).click();
  await expect(org.getByRole('alert').filter({ hasText: 'Ktoś inny zmienił' })).toBeVisible();
  await org.getByRole('button', { name: 'Wczytaj ponownie' }).click();
  await expect(org.getByLabel('Tytuł po angielsku')).toHaveValue('Changed elsewhere');

  // publish
  await org.getByRole('button', { name: 'Potwierdź i opublikuj' }).click();
  await expect(org.getByText('Obecny status:')).toContainText('Potwierdzony');
  await bid.goto('/#catalog');
  await bid.reload();
  await expect(bid.getByText('Changed elsewhere').or(bid.getByText('Testowy fant czternasty')).first()).toBeVisible();
  await bid.goto('/#lot/18');
  await expect(bid.getByRole('heading', { name: 'Przedmiot niedostępny' })).toHaveCount(0);

  // lineup: put 05 before 02, then close bidding and change it again; start amounts stay
  await org.goto('/#admin/stage');
  await expect(org.getByRole('heading', { name: 'Scena – kolejność' })).toBeVisible();
  await org.getByRole('button', { name: 'Dodaj na scenę: fant 05' }).click();
  await expect(org.getByRole('button', { name: 'Przesuń wyżej: fant 05' })).toBeEnabled();
  await org.getByRole('button', { name: 'Przesuń wyżej: fant 05' }).click();
  await expect(org.getByRole('button', { name: 'Przesuń wyżej: fant 05' })).toBeDisabled();
  const order = async () => (await org.locator('section', { hasText: 'Na scenie' }).first().locator('tbody tr .lot-number').allTextContents());
  expect(await order()).toEqual(['#05', '#02']);
  const before = await org.getByTestId('start-05').textContent();
  const before02 = await org.getByTestId('start-02').textContent();
  const r = await org.request.post('/api/admin/window/close', { headers: { 'x-csrf-token': token }, data: { confirm: 'CLOSE' } });
  expect(r.ok()).toBeTruthy();
  await org.reload();
  await org.getByRole('button', { name: 'Zdejmij ze sceny: fant 05' }).click();
  await expect(org.getByRole('button', { name: 'Dodaj na scenę: fant 05' })).toBeVisible();
  await org.getByRole('button', { name: 'Dodaj na scenę: fant 05' }).click();
  await expect(org.getByRole('button', { name: 'Przesuń wyżej: fant 05' })).toBeEnabled();
  expect(await order()).toEqual(['#02', '#05']);
  expect(await org.getByTestId('start-05').textContent()).toContain((before ?? '').trim().split(' ')[0]);
  expect(await org.getByTestId('start-02').textContent()).toContain((before02 ?? '').trim().split(' ')[0]);
  await expect(org.getByTestId('start-02').locator('xpath=..').getByText('zamrożona')).toBeVisible();

  // roles: owner adds BIDDER_B as organizer
  await org.goto('/#admin/roles');
  await expect(org.getByRole('heading', { name: 'Organizatorzy' })).toBeVisible();
  await org.getByLabel('Służbowy e-mail').fill(BIDDER_B);
  await org.getByRole('button', { name: 'Dodaj osobę', exact: true }).click();
  const row = org.getByRole('row').filter({ hasText: BIDDER_B });
  await row.getByRole('button', { name: /Nadaj rolę organizatora/ }).click();
  await expect(org.getByRole('row').filter({ hasText: BIDDER_B }).getByText('Organizator', { exact: true })).toBeVisible();

  const b = await (await browser.newContext()).newPage();
  watch(b);
  await signIn(b, BIDDER_B);
  await b.goto('/#admin/catalog');
  await expect(b.getByRole('heading', { name: 'Katalog i darczyńcy' })).toBeVisible();
  await expect(b.getByRole('link', { name: 'Organizatorzy' })).toHaveCount(0);

  // two owners must remain
  await org.goto('/#admin/roles');
  await org.getByRole('row').filter({ hasText: 'auction-test-o02@' }).getByRole('button', { name: /Odbierz rolę właściciela/ }).click();
  await expect(org.getByRole('alert').filter({ hasText: 'co najmniej dwaj właściciele' })).toBeVisible();

  expect(errors.filter((e) => !/40[0-9]|409|Failed to load resource/.test(e))).toEqual([]);
});
