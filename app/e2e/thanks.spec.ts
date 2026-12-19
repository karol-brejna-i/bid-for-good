import { test, expect } from '@playwright/test';
import { resetServer, signInWithCode, person, ORGANIZER } from './helpers';

test.beforeAll(async ({ request }) => resetServer(request));

const WINNER = person('B03');
const WINNER_NAME = 'Joanna Fikcyjna'; // the existing account name wins over winnerName
const EDITED = 'edited-winner@example.com';
const DONOR_MAIL = 'donor-e2e@example.com';

test('thank-you mails: review, edit, preview, send, resend guard', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await signInWithCode(page, ORGANIZER);
  const csrf = async () => (await (await page.request.get('/api/me')).json()).csrf as string;
  const call = async (method: 'post' | 'put' | 'patch', url: string, data: unknown) => {
    const r = await page.request[method](url, { data, headers: { 'x-csrf-token': await csrf() } });
    expect(r.ok(), method + ' ' + url + ' ' + r.status()).toBeTruthy();
    return r;
  };

  await test.step('set up results', async () => {
    const lot = async (n: string) => (await (await page.request.get('/api/admin/lots/' + n)).json()).lot;
    await call('patch', '/api/admin/lots/02', { version: (await lot('02')).version, donor_name: 'Daria Darczyńca', donor_email: DONOR_MAIL });
    await call('post', '/api/admin/window/close', { confirm: 'CLOSE' });
    for (const n of ['02', '03']) {
      await call('put', '/api/admin/results/' + n, { outcome: 'sold', source: 'stage', winnerEmail: WINNER, winnerName: WINNER_NAME, pledgePln: n === '02' ? 120 : 250, note: '' , participants: [] });
    }
    await call('put', '/api/admin/results/04', { outcome: 'unsold', note: '', participants: [] });
    await call('post', '/api/admin/settlements/02/verify', { evidence: 'E2E-REF' });
  });

  await page.goto('/#admin/thanks');
  const winners = page.getByTestId('thanks-winners');
  const row = winners.getByRole('row', { name: new RegExp(WINNER_NAME) });

  await test.step('rows, defaults and paid marker', async () => {
    await expect(page.getByRole('heading', { name: /Podziękowania|Thank-you mails/ })).toBeVisible();
    await expect(row).toContainText('#02');
    await expect(row).toContainText('#03');
    await expect(row).toContainText('✓');
    await expect(row.getByRole('checkbox')).toBeChecked();
    await expect(row.locator('[data-thanks-email]')).toHaveValue(WINNER);
    await expect(page.getByTestId('thanks-donors')).toContainText(/nie sprzedano|not sold|120/);
    await expect(page.getByTestId('thanks-donors').locator('[data-thanks-email]').first()).toBeVisible();
  });

  await test.step('edit address and preview', async () => {
    await row.locator('[data-thanks-email]').fill(EDITED);
    await row.locator('[data-thanks-email]').blur();
    await row.getByRole('button', { name: /Podgląd|Preview/ }).click();
    const prev = page.getByTestId('thanks-preview');
    await expect(prev).toBeVisible();
    await expect(prev).toContainText(EDITED);
    await expect(prev.locator('iframe')).toHaveAttribute('sandbox', '');
    await expect(page.getByTestId('thanks-edit-text')).toHaveValue(/zł/);
    await expect(page.getByTestId('thanks-edit-text')).toHaveValue(/PLN/);
  });

  await test.step('edit the mail, save, badge shows', async () => {
    const prev = page.getByTestId('thanks-preview');
    await prev.getByTestId('thanks-edit-subject').fill('Edytowany temat E2E');
    const ta = prev.getByTestId('thanks-edit-text');
    await ta.fill((await ta.inputValue()) + '\n\nZdanie dodane w E2E <3');
    await expect(prev.getByRole('button', { name: /^(Zamknij|Close)$/ })).toBeDisabled();
    await prev.getByRole('button', { name: /Zapisz zmiany|Save changes/ }).click();
    await expect(prev.getByRole('button', { name: /Przywróć wygenerowaną|Restore generated/ })).toBeVisible();
    await expect(prev.locator('iframe')).toHaveAttribute('srcdoc', /Zdanie dodane w E2E &lt;3/);
    await prev.getByRole('button', { name: /^(Zamknij|Close)$/ }).click();
    await expect(row).toContainText(/edytowano|edited/);
  });

  await test.step('unsaved draft survives leaving the section', async () => {
    await row.getByRole('button', { name: /Podgląd|Preview/ }).click();
    const prev = page.getByTestId('thanks-preview');
    await prev.getByTestId('thanks-edit-subject').fill('Szkic niezapisany');
    await page.evaluate(() => { location.hash = '#admin'; });
    await page.evaluate(() => { location.hash = '#admin/thanks'; });
    await expect(page.getByTestId('thanks-preview')).toHaveCount(0);
    await row.getByRole('button', { name: /Podgląd|Preview/ }).click();
    await expect(prev.getByTestId('thanks-edit-subject')).toHaveValue('Szkic niezapisany');
    await expect(prev).toContainText(/Przywrócono niezapisane|Unsaved changes restored/);
    await prev.getByRole('button', { name: /Odrzuć zmiany|Discard changes/ }).click();
    await expect(prev.getByTestId('thanks-edit-subject')).toHaveValue('Edytowany temat E2E');
    await prev.getByRole('button', { name: /^(Zamknij|Close)$/ }).click();
  });

  await test.step('review and send winners', async () => {
    await winners.getByRole('button', { name: /Przejrzyj i wyślij|Review and send/ }).click();
    const confirm = page.getByTestId('thanks-confirm');
    await expect(confirm).toContainText(EDITED);
    await expect(confirm).toContainText(/edytowana|edited/);
    await confirm.getByRole('button', { name: /^(Wyślij|Send) \d+/ }).click();
    await expect(confirm).toContainText(/Wysłano: 1|Sent: 1/);
    await confirm.getByRole('button', { name: /Zamknij|Close/ }).click();
    const sentRow = winners.getByRole("row", { name: new RegExp(WINNER_NAME) });
    await expect(sentRow).toContainText(/wysłano|sent/);
    await expect(sentRow.getByRole("checkbox")).not.toBeChecked();
  });

  await test.step('outbox got a bilingual mail at the edited address', async () => {
    const r = await (await page.request.get('/api/dev/outbox?to=' + encodeURIComponent(EDITED))).json();
    expect(r.entries).toHaveLength(1);
    const m = r.entries[0];
    expect(m.text).toMatch(/zł/);
    expect(m.text).toMatch(/PLN/);
    expect(m.html).toContain('<');
    expect(m.text).toContain('#03');
    expect(m.subject).toBe('Edytowany temat E2E');
    expect(m.text).toContain('Zdanie dodane w E2E <3');
    expect(m.html).toContain('Zdanie dodane w E2E &lt;3');
  });

  await test.step('after reload the row shows sent and is unchecked', async () => {
    await page.reload();
    await page.goto('/#admin/thanks');
    const r2 = page.getByTestId('thanks-winners').getByRole('row', { name: new RegExp(WINNER_NAME) });
    await expect(r2).toContainText(/wysłano|sent/);
    await expect(r2).toContainText(EDITED);
    await expect(r2.getByRole('checkbox')).not.toBeChecked();
  });

  await test.step('donor mail with the lot address', async () => {
    const donors = page.getByTestId('thanks-donors');
    const d = donors.locator('[data-thanks-email][value="' + DONOR_MAIL + '"]');
    await expect(d).toHaveCount(1);
    await donors.getByRole('button', { name: /Przejrzyj i wyślij|Review and send/ }).click();
    const confirm = page.getByTestId('thanks-confirm');
    await expect(confirm).toContainText(DONOR_MAIL);
    await confirm.getByRole('button', { name: /^(Wyślij|Send) \d+/ }).click();
    await expect(confirm).toContainText(/Wysłano: \d+|Sent: \d+/);
    const r = await (await page.request.get('/api/dev/outbox?to=' + encodeURIComponent(DONOR_MAIL))).json();
    expect(r.entries).toHaveLength(1);
  });

  expect(errors).toEqual([]);
});
