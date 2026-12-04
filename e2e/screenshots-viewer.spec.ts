import { mkdirSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, signInNewMember, test, uniqueEmail } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';

// Review screenshots of the screening room. Not part of the normal run:
//   SCREENSHOTS=1 npm run e2e -- screenshots-viewer --project=chromium
const OUT = 'apps/web/screenshots/task-22';
test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 to refresh the review screenshots');
mkdirSync(OUT, { recursive: true });

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const MAX_BYTES = 150_000;

/** JPEG, the highest quality that stays under 150 KB. "Full page" grows the viewport to the page (capped). */
async function shot(page: Page, name: string, fullPage = false) {
  await page.waitForLoadState('networkidle');
  if (fullPage) {
    const size = page.viewportSize() ?? DESKTOP;
    const cap = size.width < 600 ? 2400 : 1600;
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: size.width, height: Math.min(height, cap) });
  }
  await page.waitForTimeout(300);
  for (const quality of [84, 76, 68, 60, 52, 44, 36]) {
    const buffer = await page.screenshot({ type: 'jpeg', quality });
    if (buffer.byteLength < MAX_BYTES || quality === 36) {
      await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality });
      expect(buffer.byteLength, `${name} size`).toBeLessThan(MAX_BYTES);
      return;
    }
  }
}

const TITLES = [
  'How ACME automated invoice matching',
  'Supplier onboarding in two weeks',
  'Cloud migration playbook, explained',
];
let admin: APIRequestContext;
let owner: APIRequestContext;
let token = '';
const ids: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ playwright, baseURL }) => {
  test.setTimeout(300_000);
  admin = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.249.248.1',
    },
  });
  for (const title of TITLES) {
    ids.push(await seedPublishedVideo(admin, { title, section: 'customers', language: 'en' }));
  }
  owner = (await signInNewMember(playwright, baseURL ?? '', 'shots-viewer')).context;
  const created = await owner.post('/api/shares', {
    data: {
      videoIds: ids,
      recipients: [],
      title: 'Automation stories for the Logistics board',
      message: 'Three short stories from similar programmes, in the order we discussed.',
      expiry: { kind: 'date', at: Date.UTC(2026, 11, 4, 12) },
      watermark: true,
      acknowledgeNamedCustomers: true,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  token = ((await created.json()) as { url: string }).url.split('/s/')[1] ?? '';
});
test.afterAll(async () => {
  await owner?.dispose();
  await admin?.dispose();
});

async function verify(page: Page, email: string) {
  await page.getByLabel('Email address').fill(email);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  const code = await readCode(page.request, email, since);
  await page.getByLabel('Digit 1 of 6').click();
  await page.keyboard.type(code);
}

for (const [label, size] of [
  ['desktop', DESKTOP],
  ['mobile', MOBILE],
] as const) {
  test(`landing and room, ${label}`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      baseURL: baseURL ?? '',
      viewport: size,
      reducedMotion: 'reduce',
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { 'CF-Connecting-IP': `10.${label === 'mobile' ? 31 : 30}.4.4` },
    });
    const page = await context.newPage();
    await page.goto(`/s/${token}`);
    await expect(page.getByLabel('Email address')).toBeVisible();
    await shot(page, `landing-${label}`, label === 'mobile');
    await page.setViewportSize(size);

    if (label === 'desktop') {
      const email = 'amelie.durand@logistics.example';
      await page.getByLabel('Email address').fill(email);
      await page.getByRole('button', { name: 'Send code' }).click();
      await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
      await page.getByLabel('Digit 1 of 6').click();
      await page.keyboard.type('48');
      await shot(page, 'code-step');
      await page.getByRole('button', { name: 'Use a different email' }).click();
    }
    await verify(page, 'amelie.durand@logistics.example');
    await expect(page.getByRole('heading', { level: 1, name: TITLES[0] ?? '' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
      timeout: 20_000,
    });
    if (label === 'desktop') {
      // Playing, a few seconds in: controls and the watermark over the picture.
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      await expect
        .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime))
        .toBeGreaterThan(2);
      await expect(page.getByTestId('watermark')).toBeVisible();
    }
    await shot(page, `room-${label}`, label === 'mobile');
    await context.close();
  });
}

test('up next countdown, ended page and privacy notice', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({
    baseURL: baseURL ?? '',
    viewport: DESKTOP,
    reducedMotion: 'reduce',
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { 'CF-Connecting-IP': '10.32.4.4' },
  });
  const page = await context.newPage();
  await page.goto(`/s/${token}`);
  await verify(page, uniqueEmail('amelie.durand'));
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.locator('video').evaluate((v: HTMLVideoElement) => {
    v.currentTime = 7;
  });
  await expect(page.getByTestId('up-next')).toBeVisible({ timeout: 20_000 });
  await shot(page, 'up-next');

  await page.goto(`/s/${token}/privacy`);
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
  await shot(page, 'privacy', true);

  await page.goto('/s/not-a-real-screening-link');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
  ).toBeVisible();
  await shot(page, 'ended');
  await context.close();
});
