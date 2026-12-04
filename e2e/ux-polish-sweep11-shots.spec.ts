import { mkdirSync } from 'node:fs';
import type { Page, TestInfo } from '@playwright/test';
import { ADMIN_STATE, expect, signInThroughUi, test, toastText, uniqueEmail } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';

// Evidence for sweep 11. Not part of the normal run:
//   SWEEP11_SHOTS=before npx playwright test e2e/ux-polish-sweep11-shots.spec.ts --retries=0
const PHASE = process.env['SWEEP11_SHOTS'];
test.skip(!PHASE, 'set SWEEP11_SHOTS=before or after');

const OUT = `/opt/cursor/artifacts/sweep11/${PHASE}`;
mkdirSync(OUT, { recursive: true });

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SIZES = [
  ['1440x900', DESKTOP],
  ['390x844', PHONE],
] as const;

const shot = (page: Page, info: TestInfo, name: string) =>
  page.screenshot({ path: `${OUT}/${info.project.name}_${name}.png` });

test.describe.configure({ mode: 'serial' });

test.describe('empty library', () => {
  for (const [label, size] of SIZES) {
    test(`member ${label}`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await signInThroughUi(page, uniqueEmail('sweep11'));
      await expect(page.getByRole('heading', { name: 'No videos yet' })).toBeVisible();
      await shot(page, info, `empty_library_${label}`);
    });
  }
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`sign-in ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    for (const [label, size] of SIZES) {
      test(label, async ({ page }, info) => {
        await page.setViewportSize(size);
        await page.goto('/sign-in');
        await expect(page.getByRole('heading', { name: 'Sign in to Vision' })).toBeVisible();
        await shot(page, info, `signin_${scheme}_${label}`);
      });
    }
  });
}

test.describe('admin surfaces', () => {
  test.use({ storageState: ADMIN_STATE });

  for (const [label, size] of SIZES) {
    test(`upload ${label}`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.goto('/admin/upload');
      await expect(page.getByRole('heading', { level: 1, name: 'Upload' })).toBeVisible();
      await shot(page, info, `upload_${label}`);
    });

    test(`analytics ${label}`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.goto('/admin/analytics');
      await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
      await expect(page.getByTestId('analytics-range')).toBeVisible();
      await shot(page, info, `analytics_${label}`);
    });

    test(`settings ${label}`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.goto('/admin/settings');
      await expect(page.getByText('Data & AI', { exact: true })).toBeVisible();
      await shot(page, info, `settings_${label}`);
    });
  }

  test('reel toast and summary', async ({ page, playwright, baseURL }, info) => {
    test.setTimeout(180_000);
    const admin = await playwright.request.newContext({
      baseURL: baseURL ?? '',
      ignoreHTTPSErrors: true,
      storageState: ADMIN_STATE,
      extraHTTPHeaders: {
        'X-Vision-Request': '1',
        Origin: baseURL ?? '',
        'CF-Connecting-IP': '10.241.11.21',
      },
    });
    const videoId = await seedPublishedVideo(admin, {
      title: 'Sweep eleven story',
      section: 'anonymised',
    });
    await admin.dispose();

    for (const [label, size] of SIZES) {
      await page.setViewportSize(size);
      await page.goto(`/videos/${videoId}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const remove = page.getByRole('button', { name: 'Remove from reel' });
      if ((await remove.count()) > 0) {
        await remove.click();
        await expect(page.getByRole('button', { name: 'Add to reel' })).toBeVisible();
      }
      await page.getByRole('button', { name: 'Add to reel' }).click();
      await expect(toastText(page, 'Added to reel')).toBeVisible();
      await shot(page, info, `reel_toast_${label}`);
      await page.getByRole('heading', { name: 'Summary', exact: true }).evaluate((el) => {
        el.scrollIntoView({ block: 'end', inline: 'nearest' });
      });
      await shot(page, info, `reel_summary_${label}`);
    }
  });
});
