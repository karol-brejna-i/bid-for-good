import { test, expect } from '@playwright/test';
import { latestMail, person, signInWithCode } from './helpers';

test.describe('M2 sign-in', () => {
  test('cross-device: phone starts, laptop confirms, phone lands on the lot and can bid', async ({ browser, baseURL }) => {
    const email = person('B03');
    const phoneCtx = await browser.newContext({ baseURL });
    const laptopCtx = await browser.newContext({ baseURL });
    const thirdCtx = await browser.newContext({ baseURL });
    const phone = await phoneCtx.newPage();
    await phone.goto('/l/07');
    await expect(phone.getByRole('heading', { name: 'Zaloguj się' })).toBeVisible();
    await phone.getByLabel('Służbowy e-mail').fill(email);
    await phone.getByRole('button', { name: 'Wyślij link i kod' }).click();
    await expect(phone.getByRole('heading', { name: 'Sprawdź pocztę' })).toBeVisible();
    await expect.poll(async () => (await phone.request.get('/api/dev/outbox?to=' + encodeURIComponent(email)).then((r) => r.json())).entries.length).toBeGreaterThan(0);
    const { link } = await latestMail(phone.request, email);

    const laptop = await laptopCtx.newPage();
    await laptop.goto(link);
    await expect(laptop.getByRole('heading', { name: 'Potwierdź logowanie' })).toBeVisible();
    await expect(laptop.getByText('innej przeglądarce lub na innym urządzeniu')).toBeVisible();
    await laptop.getByRole('button', { name: 'Potwierdzam, to ja' }).click();
    await expect(laptop.getByRole('heading', { name: 'Gotowe' })).toBeVisible();

    // The phone tab signs in by itself and returns to lot 07.
    await expect(phone.locator('.lot-number', { hasText: '#07' }).first()).toBeVisible({ timeout: 15_000 });
    await expect(phone.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(phone.getByRole('button', { name: /Wyloguj/ })).toBeVisible();
    await phone.getByLabel('Twoja oferta').fill('50');
    await phone.getByRole('button', { name: 'Złóż ofertę' }).click();
    await expect(phone.locator('#bid-flash')).toContainText('Oferta przyjęta');

    // 7. Reused link in a third context.
    const third = await thirdCtx.newPage();
    await third.goto(link);
    await expect(third.getByRole('heading', { name: 'Link został już użyty' })).toBeVisible();
    await Promise.all([phoneCtx.close(), laptopCtx.close(), thirdCtx.close()]);
  });

  test('email outside the corporate domain is rejected on the form', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL });
    const page = await ctx.newPage();
    await page.goto('/');
    await page.goto('/#sign-in');
    await page.getByLabel('Służbowy e-mail').fill('someone@example.com.evil');
    await page.getByRole('button', { name: 'Wyślij link i kod' }).click();
    await expect(page.getByText(/Użyj służbowego adresu/)).toBeVisible();
    await expect(page.getByLabel('Służbowy e-mail')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sprawdź pocztę' })).toHaveCount(0);
    await ctx.close();
  });

  test('wrong code shows an error, the right code still works', async ({ browser, baseURL }) => {
    const email = person('B05');
    const ctx = await browser.newContext({ baseURL });
    const page = await ctx.newPage();
    await page.goto('/#sign-in');
    await page.getByLabel('Służbowy e-mail').fill(email);
    await page.getByRole('button', { name: 'Wyślij link i kod' }).click();
    await expect(page.getByRole('heading', { name: 'Sprawdź pocztę' })).toBeVisible();
    await expect.poll(async () => (await page.request.get('/api/dev/outbox?to=' + encodeURIComponent(email)).then((r) => r.json())).entries.length).toBeGreaterThan(0);
    const { code } = await latestMail(page.request, email);
    const wrong = code === '000000' ? '111111' : '000000';
    await page.getByLabel(/6-cyfrowy kod/).fill(wrong);
    await page.getByRole('button', { name: 'Zaloguj kodem' }).click();
    await expect(page.getByText(/Nieprawidłowy kod/)).toBeVisible();
    await page.getByLabel(/6-cyfrowy kod/).fill(code);
    await page.getByRole('button', { name: 'Zaloguj kodem' }).click();
    await expect(page.getByRole('button', { name: /Wyloguj/ })).toBeVisible();
    await ctx.close();
  });

  test('bidder cannot open organizer bidding page', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL });
    const page = await ctx.newPage();
    await page.goto('/#sign-in');
    await signInWithCode(page, person('B04'));
    await page.goto('/#admin/bidding');
    await expect(page.getByRole('heading', { name: 'Brak dostępu' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zamknij teraz…' })).toHaveCount(0);
    await ctx.close();
  });
});
