import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';
import { expectNoSeriousViolations } from './helpers/a11y';

/**
 * A failed admin read. Chromium and WebKit both run this file. Screenshots land in ERROR_SHOTS, or
 * under test-results when that variable is unset.
 */
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
] as const;

const TOTALS = ['Needs review', 'Processing', 'Failed', 'Published', 'Screenings active'] as const;

const FAILURE = {
  error: { code: 'internal', message: 'Something went wrong. Try again.' },
};

function shotDir(): string {
  return process.env['ERROR_SHOTS'] ?? 'test-results/dashboard-settings-retry';
}

async function shot(page: Page, name: string) {
  const dir = shotDir();
  mkdirSync(dir, { recursive: true });
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({
    path: join(dir, `${test.info().project.name}-${name}-${width}.png`),
    fullPage: true,
  });
}

/** Answers GET of exactly `pathname` with 500. Other methods and paths pass through. */
async function failGet(page: Page, pathname: string, hits: { n: number }) {
  await page.route(`**${pathname}`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' || path !== pathname) {
      await route.continue();
      return;
    }
    hits.n += 1;
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify(FAILURE),
    });
  });
}

/** The read has finished its retries. Callers then wait for the screen they want to photograph. */
async function retriesFinished(hits: { n: number }) {
  await expect.poll(() => hits.n, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
}

for (const viewport of VIEWPORTS) {
  test.describe(`read failure at ${viewport.width}`, () => {
    test.use({ storageState: ADMIN_STATE, viewport });

    test('the dashboard summary shows an alert, a retry, and totals that are not skeletons', async ({
      page,
    }) => {
      const hits = { n: 0 };
      await failGet(page, '/api/admin/summary', hits);
      await page.goto('/admin');
      await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
      await retriesFinished(hits);
      // The title is on screen for the old failure and the retry. The assertions below are the new contract.
      await expect(page.getByText('The dashboard could not be loaded')).toBeVisible({
        timeout: 20_000,
      });
      await shot(page, 'dashboard');

      const main = page.getByRole('main');
      const alert = main.getByRole('alert');
      await expect(alert).toHaveCount(1);
      await expect(alert).toContainText('The dashboard could not be loaded');
      await expect(alert).toContainText('Check your connection, then try again.');
      await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible();
      const totals = alert.getByRole('region', { name: 'Totals' });
      await expect(totals.locator('.vx-skeleton')).toHaveCount(0);
      for (const label of TOTALS) {
        await expect(totals.getByRole('link', { name: label })).toContainText('Not available');
      }
      await expect(main).not.toContainText(/cloudflare/i);
      await expectNoSeriousViolations(page);

      const before = hits.n;
      await alert.getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => hits.n, { timeout: 15_000 }).toBeGreaterThan(before);
    });

    test('the AI provider tab shows an alert and a retry', async ({ page }) => {
      const hits = { n: 0 };
      await failGet(page, '/api/admin/settings', hits);
      await page.goto('/admin/settings?tab=ai');
      const panel = page.getByRole('tabpanel', { name: 'AI provider' });
      await expect(panel).toBeVisible();
      await expect(panel.locator('.vx-skeleton').or(panel.getByRole('alert'))).toBeVisible();
      await retriesFinished(hits);
      await expect(panel.locator('.vx-skeleton')).toHaveCount(0, { timeout: 20_000 });
      await shot(page, 'ai');

      const alert = panel.getByRole('alert');
      await expect(alert).toHaveCount(1);
      await expect(alert).toContainText('The AI provider could not be loaded');
      await expect(alert).toContainText('Check your connection, then try again.');
      await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible();
      await expect(panel.locator('.vx-skeleton')).toHaveCount(0);
      await expect(panel).not.toContainText(/cloudflare/i);
      await expectNoSeriousViolations(page);

      const before = hits.n;
      await alert.getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => hits.n, { timeout: 15_000 }).toBeGreaterThan(before);
    });

    test('the screening rooms tab shows an alert and a retry', async ({ page }) => {
      const hits = { n: 0 };
      await failGet(page, '/api/admin/settings', hits);
      await page.goto('/admin/settings?tab=rooms');
      const panel = page.getByRole('tabpanel', { name: 'Screening rooms' });
      await expect(panel).toBeVisible();
      await expect(panel.locator('.vx-skeleton').or(panel.getByRole('alert'))).toBeVisible();
      await retriesFinished(hits);
      await expect(panel.locator('.vx-skeleton')).toHaveCount(0, { timeout: 20_000 });
      await shot(page, 'rooms');

      const alert = panel.getByRole('alert');
      await expect(alert).toHaveCount(1);
      await expect(alert).toContainText('The screening rooms could not be loaded');
      await expect(alert).toContainText('Check your connection, then try again.');
      await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible();
      await expect(panel.locator('.vx-skeleton')).toHaveCount(0);
      await expect(panel).not.toContainText(/cloudflare/i);
      await expectNoSeriousViolations(page);

      const before = hits.n;
      await alert.getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => hits.n, { timeout: 15_000 }).toBeGreaterThan(before);
    });
  });
}
