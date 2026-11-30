import type { Page } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';

const context = 'The warehouse lead wants this film before the review.';

test.use({ storageState: ADMIN_STATE });

async function noSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

test('staff open Landing page studio and generate a page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByRole('link', { name: 'Landing page studio' })).toBeVisible();
  await expect(
    page.locator('header').getByRole('link', { name: 'Landing page studio' }),
  ).toBeVisible();
  await nav.getByRole('link', { name: 'Landing page studio' }).click();
  await expect(page).toHaveURL(/\/bids\/studio$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Landing page studio' })).toBeVisible();

  const studio = page.getByRole('region', { name: 'Generate a page' });
  await expect(studio.getByRole('option', { name: 'Montu' })).toHaveCount(0);
  await studio.getByLabel('Customer', { exact: true }).selectOption('mantu');
  await studio.getByLabel('Customer context').fill(context);
  await studio.getByRole('button', { name: 'Generate the page' }).click();

  const generated = page.getByRole('region', { name: 'Generated page' });
  await expect(generated).toBeVisible();
  await expect(generated).toContainText(context);
  await expect(generated.locator('video')).toHaveAttribute('src', '/landings/mantu.mp4');
  await expect(generated.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
  await expect(page.getByText('Page generated for Mantu.')).toBeVisible();
  await noSidewaysScroll(page);
  await page.screenshot({
    path: '/opt/cursor/artifacts/landing-studio-desktop.png',
    fullPage: true,
  });

  await page.goto('/for/mantu');
  await expect(page.locator('video')).toHaveAttribute('src', '/landings/mantu.mp4');
  await expect(page.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
  await expect(page.getByText(context)).toHaveCount(0);
  await page.goto('/for/montu');
  await expect(page.getByRole('heading', { name: 'This page is not available.' })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/bids/studio');
  await expect(
    page.locator('header').getByRole('link', { name: 'Landing page studio' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(nav.getByRole('link', { name: 'Landing page studio' })).toBeVisible();
  await nav.getByRole('link', { name: 'Landing page studio' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Landing page studio' })).toBeVisible();
  await studio.getByLabel('Customer context').fill(context);
  await studio.getByRole('button', { name: 'Generate the page' }).click();
  await expect(generated).toContainText(context);
  await expect(generated.locator('video')).toHaveAttribute('src', '/landings/mantu.mp4');
  await noSidewaysScroll(page);
  await page.screenshot({
    path: '/opt/cursor/artifacts/landing-studio-phone.png',
    fullPage: true,
  });
});
