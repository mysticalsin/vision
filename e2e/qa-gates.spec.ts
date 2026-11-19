import { ADMIN_STATE, expect, signInThroughUi, test, uniqueEmail } from './fixtures';

test.use({ storageState: ADMIN_STATE });

test('the audit log does not widen a 375px page', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/admin/audit');
  await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Audit entries' })).toBeVisible();
  const widths = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(widths.scrollWidth).toBeLessThanOrEqual(widths.clientWidth);
});

test('a gated page has a level-1 heading', async ({ browser }) => {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  try {
    await signInThroughUi(page, uniqueEmail('gate'));
    await expect(page.getByRole('button', { name: /Account menu/ })).toBeVisible();
    for (const path of ['/admin', '/bids']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    }
  } finally {
    await context.close();
  }
});
