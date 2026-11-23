import { mkdirSync } from 'node:fs';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';
import { DATA_AI_SERVICE_LINE, seedPublishedVideo } from './helpers/seed';

// Review screenshots of the library. Not part of the normal run:
//   SCREENSHOTS=1 npm run e2e -- screenshots-library --project=chromium
const OUT = 'apps/web/screenshots/task-20';
test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 to refresh the review screenshots');
mkdirSync(OUT, { recursive: true });

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const MAX_BYTES = 150_000;

/** JPEG, the highest quality that stays under 150 KB. */
async function shot(page: Page, name: string, fullPage = false, idle = true) {
  // A player keeps the network busy, so its page cannot wait for idle.
  if (idle) await page.waitForLoadState('networkidle');
  await page.waitForTimeout(200);
  for (const quality of [84, 76, 68, 60, 52, 44]) {
    const buffer = await page.screenshot({ type: 'jpeg', quality, fullPage });
    if (buffer.byteLength < MAX_BYTES || quality === 44) {
      await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality, fullPage });
      expect(buffer.byteLength, `${name} size`).toBeLessThan(MAX_BYTES);
      return;
    }
  }
}

let admin: APIRequestContext;
let customerVideo = '';
let customerId = '';

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ playwright, baseURL }) => {
  test.setTimeout(240_000);
  admin = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.253.253.1',
    },
  });
  const seeds = [
    ['How ACME automated invoice matching', 'customers', 'en', DATA_AI_SERVICE_LINE],
    ['Supplier onboarding in two weeks', 'customers', 'en', DATA_AI_SERVICE_LINE],
    ['Cloud migration playbook, explained', 'customers', 'en', undefined],
    ['Rapprochement des factures, de bout en bout', 'anonymised', 'fr', DATA_AI_SERVICE_LINE],
    ['Fraud detection with machine learning', 'anonymised', 'en', DATA_AI_SERVICE_LINE],
    ['A day with the service desk', 'anonymised', 'en', undefined],
  ] as const;
  for (const [title, section, language, serviceLineId] of seeds) {
    const id = await seedPublishedVideo(admin, {
      title,
      section,
      language,
      ...(serviceLineId ? { serviceLineId } : {}),
    });
    if (!customerVideo && section === 'customers') customerVideo = id;
  }
  const detail = (await (await admin.get(`/api/videos/${customerVideo}`)).json()) as {
    customers: { id: string }[];
  };
  customerId = detail.customers[0]?.id ?? '';
});
test.afterAll(async () => {
  await admin.dispose();
});

async function open(
  browser: Browser,
  baseURL: string | undefined,
  opts: {
    colorScheme?: 'light' | 'dark';
    size?: { width: number; height: number };
  },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: baseURL ?? '',
    storageState: ADMIN_STATE,
    colorScheme: opts.colorScheme ?? 'light',
    reducedMotion: 'reduce',
    viewport: opts.size ?? DESKTOP,
    ignoreHTTPSErrors: true,
  });
  return { context, page: await context.newPage() };
}

for (const scheme of ['light', 'dark'] as const) {
  test(`home ${scheme}`, async ({ browser, baseURL }) => {
    const { context, page } = await open(browser, baseURL, { colorScheme: scheme });
    await page.goto('/');
    await expect(
      page.getByRole('heading', { level: 2, name: 'Anonymised', exact: true }),
    ).toBeVisible();
    await shot(page, `home-${scheme}`, true);
    await context.close();
  });
}

test('customers', async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, {});
  await page.goto('/customers');
  await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
  await expect(page.getByRole('listitem').first()).toBeVisible();
  await shot(page, 'customers');
  await context.close();
});

test('customer page', async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, {});
  await page.goto(`/customers/${customerId}`);
  await expect(page.getByRole('article').first()).toBeVisible();
  await shot(page, 'customer');
  await context.close();
});

test('anonymised with filters', async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, {});
  await page.goto('/anonymised');
  await expect(page.getByRole('article').first()).toBeVisible();
  await page.getByLabel('Service line').click();
  await page.getByRole('option', { name: 'Data & AI' }).click();
  await page.getByLabel('Language').click();
  await page.getByRole('option', { name: 'French' }).click();
  await expect(page).toHaveURL(/language=fr/);
  await expect(page.getByRole('button', { name: 'Clear all filters' })).toBeVisible();
  await shot(page, 'anonymised-filters');
  await context.close();
});

test('search results', async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, {});
  await page.route('**/api/search?*', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { items: { ms: number }[] };
    await route.fulfill({
      response: res,
      json: {
        items: body.items.map((hit, i) => ({
          ...hit,
          kind: 'transcript',
          ms: 134_000 + i * 41_000,
        })),
      },
    });
  });
  await page.goto('/search?q=invoice+matching');
  await expect(page.getByRole('article').first()).toBeVisible();
  await expect(page.getByRole('article').first().locator('mark').first()).toBeVisible();
  await shot(page, 'search-results');
  await context.close();
});

for (const [label, size] of [
  ['desktop', DESKTOP],
  ['mobile', MOBILE],
] as const) {
  test(`video page ${label}`, async ({ browser, baseURL }) => {
    const { context, page } = await open(browser, baseURL, { size });
    await page.route(`**/api/videos/${customerVideo}`, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as object;
      await route.fulfill({
        response: res,
        json: {
          ...body,
          summary:
            'How ACME Logistics automated invoice matching: every supplier invoice is read, matched to its purchase order and routed to a person only when something does not add up.',
          chapters: [
            { startMs: 0, title: 'The problem with manual matching' },
            { startMs: 25_000, title: 'How the matching works' },
            { startMs: 70_000, title: 'Results after six months' },
          ],
          transcript: [
            {
              startMs: 0,
              endMs: 9_000,
              text: 'Every month, ACME Logistics received thousands of supplier invoices.',
            },
            {
              startMs: 9_000,
              endMs: 18_000,
              text: 'Matching each one to a purchase order took a team of six people.',
            },
            {
              startMs: 18_000,
              endMs: 26_000,
              text: 'We replaced that with automated invoice matching, built on Mantu data and AI.',
            },
            {
              startMs: 26_000,
              endMs: 41_000,
              text: 'Each invoice is read, the lines are extracted and compared with the order.',
            },
            {
              startMs: 41_000,
              endMs: 58_000,
              text: 'Only the exceptions go to a person for review, with the reason attached.',
            },
            {
              startMs: 58_000,
              endMs: 72_000,
              text: 'After six months, ninety percent of invoices are matched without any manual step.',
            },
          ],
        },
      });
    });
    await page.goto(`/videos/${customerVideo}`);
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
      timeout: 20_000,
    });
    // Show the transcript following playback, as a viewer would see it.
    await page
      .getByRole('region', { name: 'Transcript' })
      .getByRole('button', { name: /Each invoice is read/ })
      .click();
    await shot(page, `video-${label}`, label === 'mobile', false);
    await context.close();
  });
}
