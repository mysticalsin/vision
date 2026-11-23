import { expect, test } from '@playwright/test';

test('a missing script is a 404, and an app address is still the page', async ({ request }) => {
  const missing = await request.get('/assets/missing.js');
  expect(missing.status()).toBe(404);
  expect(missing.headers()['cache-control']).toContain('no-store');
  const body = await missing.text();
  expect(body).not.toContain('<html');
  expect(body.toLowerCase()).not.toContain('vision');

  const page = await request.get('/sign-in');
  expect(page.status()).toBe(200);
  expect(page.headers()['content-type'] ?? '').toContain('text/html');
  expect(await page.text()).toContain('Vision');
});

test('a buyer page reloads once when its script is the page, then shows the error', async ({
  page,
}) => {
  const seen = new Set<string>();
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/assets/') || !url.pathname.endsWith('.js')) return;
    const type = (response.headers()['content-type'] ?? '').toLowerCase();
    if (type.includes('javascript') || type.includes('ecmascript')) seen.add(url.pathname);
  });
  await page.goto('/sign-in');
  await expect(page.getByLabel('Work email')).toBeVisible();

  await page.route('**/assets/*.js', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (seen.has(path)) return route.continue();
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><title>Vision</title></html>',
    });
  });

  await page.goto('/s/not-a-real-token');
  await expect(page).toHaveURL(/[?&]r=1(?:&|#|$)/);
  await expect(page.getByRole('heading', { name: 'This page could not load' })).toBeVisible();
  await expect(page).toHaveURL(/[?&]r=1(?:&|#|$)/);
});
