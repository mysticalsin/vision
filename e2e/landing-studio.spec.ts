import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';
import { auditLandingAcrossViewports, comparePngBuffers } from './helpers/landing-qa';

const context = 'The warehouse lead wants this film before the review.';

test.use({ storageState: ADMIN_STATE });

async function noSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

function screenshotPath(testInfo: TestInfo, filename: string): string {
  const override = process.env['LANDING_SCREENSHOT_DIR'];
  if (override) {
    mkdirSync(override, { recursive: true });
    return path.join(override, filename);
  }
  return testInfo.outputPath(filename);
}

test('staff open Landing page studio and generate a page', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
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

  // Live visual preview updates immediately BEFORE building.
  const preBuild = page.getByRole('region', { name: 'Live landing preview' });
  await expect(preBuild).toBeVisible();
  await expect(preBuild).toContainText(context);

  await studio.getByRole('button', { name: 'Generate the page' }).click();

  const generated = page.getByRole('region', { name: 'Generated page' });
  await expect(generated).toBeVisible();
  await expect(generated).toContainText(context);
  await expect(generated.locator('video')).toHaveAttribute('src', '/landings/mantu.mp4');
  await expect(generated.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
  await expect(page.getByText('Page generated for Mantu.')).toBeVisible();
  await noSidewaysScroll(page);
  await page.screenshot({
    path: screenshotPath(testInfo, 'landing-studio-desktop.png'),
    fullPage: true,
  });

  await page.goto('/for/mantu');
  await expect(page.locator('video')).toHaveAttribute('src', '/landings/mantu.mp4');
  await expect(page.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
  await expect(page.getByText(context)).toHaveCount(0);
  await page.screenshot({
    path: screenshotPath(testInfo, 'public-mantu-1280.png'),
    fullPage: true,
  });

  await page.goto('/for/amaris');
  await expect(page.locator('video')).toHaveAttribute('src', '/landings/amaris.mp4');
  await page.screenshot({
    path: screenshotPath(testInfo, 'public-amaris-1280.png'),
    fullPage: true,
  });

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
    path: screenshotPath(testInfo, 'landing-studio-phone.png'),
    fullPage: true,
  });
});

test('staff preview live, inspect skills/keys, publish /p/:slug, and pass CDP + Pixelmatch QA', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/bids/studio');

  // Verify AI Design Engine & active skills/stack panel.
  const modelPanel = page.getByTestId('studio-model-panel');
  await expect(modelPanel).toBeVisible();
  await modelPanel.getByRole('button', { name: /Skills & stack/i }).click();
  await expect(modelPanel).toContainText('frontend-design');
  await expect(modelPanel).toContainText('web-design-guidelines');
  await expect(modelPanel).toContainText('ui-ux-pro-max');
  await expect(modelPanel).toContainText('impeccable');
  await expect(modelPanel).toContainText('motion-replica');
  await expect(modelPanel).toContainText('pixelmatch');

  // Fill rich customer context + recipient company + meeting notes and verify live preview before building.
  const studio = page.getByRole('region', { name: 'Generate a page' });
  await studio.getByLabel('Customer', { exact: true }).selectOption('mantu');
  const recipient = studio.getByLabel(/Recipient company/i);
  await recipient.fill('Nordic Rail Logistics');
  const richContext =
    'Nordic Rail Logistics needs a 90-day supply-chain control tower rollout across 14 depots with 99.4% schedule visibility and automated anomaly alerts.';
  await studio.getByLabel('Customer context').fill(richContext);

  const preBuild = page.getByRole('region', { name: 'Live landing preview' });
  await expect(preBuild).toContainText('Nordic Rail Logistics');
  await expect(preBuild).toContainText('99.4%');

  // Build via backend factory and publish to /p/:slug.
  await studio.getByRole('button', { name: 'Generate the page' }).click();
  const generated = page.getByRole('region', { name: 'Generated page' });
  await expect(generated).toBeVisible();
  await expect(page.getByText('Built & saved')).toBeVisible();

  await studio.getByRole('button', { name: /Publish to \/p\//i }).click();
  const openLive = studio.getByRole('link', { name: /Open \/p\//i });
  await expect(openLive).toBeVisible();
  const liveHref = await openLive.getAttribute('href');
  expect(liveHref).toMatch(/^\/p\/mantu-/);

  // Navigate to the published public personalized landing page.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(liveHref!);
  await expect(page.locator('.plp-page')).toBeVisible();
  await expect(page.locator('.plp-page')).toContainText('Nordic Rail Logistics');
  await expect(page.locator('.plp-page')).not.toContainText('Art Director');
  await expect(page.locator('.plp-page')).not.toContainText('Montu');

  // Verify the GDPR tracking dialog appears and dismiss via Refuse before full-page visual QA
  // (a position: fixed bar shifts between fullPage screenshot passes in WebKit and obscures the hero video).
  const trackingDialog = page.getByRole('dialog', { name: 'Accept tracking?' });
  await expect(trackingDialog).toBeVisible();
  await trackingDialog.getByRole('button', { name: 'Refuse' }).click();
  await expect(trackingDialog).toHaveCount(0);
  expect(await page.evaluate(() => document.cookie)).not.toContain('vision_landing_track');

  // Capture desktop screenshot + run Pixelmatch self-consistency diff + multi-viewport CDP & motion audit.
  await page.evaluate(async () => {
    await document.fonts.ready;
    const videos = Array.from(document.querySelectorAll('video'));
    await Promise.all(
      videos.map(
        (video) =>
          new Promise<void>((resolve) => {
            video.pause();
            if (video.readyState >= 2) {
              resolve();
              return;
            }
            const done = () => resolve();
            video.addEventListener('loadeddata', done, { once: true });
            video.addEventListener('error', done, { once: true });
            setTimeout(done, 3_000);
          }),
      ),
    );
  });
  const shotA = await page.screenshot({
    path: screenshotPath(testInfo, 'personalized-mantu-1280.png'),
    fullPage: true,
    animations: 'disabled',
  });
  const shotB = await page.screenshot({ fullPage: true, animations: 'disabled' });
  const diff = comparePngBuffers(shotA, shotB, { maxMismatchRatio: 0.01 });
  expect(diff.passed, `Pixelmatch ratio=${diff.mismatchRatio}`).toBe(true);

  const audit = await auditLandingAcrossViewports(page, [390, 768, 1280]);
  expect(audit.passed, audit.findings.join('\n')).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await noSidewaysScroll(page);
  await page.screenshot({
    path: screenshotPath(testInfo, 'personalized-mantu-390.png'),
    fullPage: true,
  });
});
