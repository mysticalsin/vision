import { mkdirSync } from 'node:fs';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, signInNewMember, test, uniqueEmail } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';
import { viewing, watchThroughApi } from './helpers/viewer';

// Review screenshots of the screenings UI. Not part of the normal run:
//   SCREENSHOTS=1 npm run e2e -- screenshots-share --project=chromium
const OUT = 'apps/web/screenshots/task-21';
test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 to refresh the review screenshots');
mkdirSync(OUT, { recursive: true });

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const MAX_BYTES = 150_000;

/**
 * JPEG, the highest quality that stays under 150 KB. "Full page" grows the viewport to the page (capped) instead of
 * stitching a full-page capture, which would draw the fixed sidebar and top bar in the middle of the picture.
 */
async function shot(page: Page, name: string, fullPage = false) {
  await page.waitForLoadState('networkidle');
  if (fullPage) {
    const size = page.viewportSize() ?? DESKTOP;
    const cap = size.width < 600 ? 2400 : 1600;
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: size.width, height: Math.min(height, cap) });
  }
  await page.waitForTimeout(250);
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
const ids: string[] = [];
let admin: APIRequestContext;
let owner: APIRequestContext;
let shareId = '';

test.describe.configure({ mode: 'serial' });

async function open(
  browser: Browser,
  baseURL: string | undefined,
  size: { width: number; height: number } = DESKTOP,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: baseURL ?? '',
    storageState: ADMIN_STATE,
    colorScheme: 'light',
    reducedMotion: 'reduce',
    viewport: size,
    ignoreHTTPSErrors: true,
  });
  return { context, page: await context.newPage() };
}

test.beforeAll(async ({ playwright, baseURL, browser }) => {
  test.setTimeout(300_000);
  admin = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.249.249.1',
    },
  });
  for (const title of TITLES) {
    ids.push(await seedPublishedVideo(admin, { title, section: 'customers', language: 'en' }));
  }

  // A screening with real analytics: four invited viewers (one still silent) and a colleague who got the link forwarded.
  const invited = ['amelie.durand', 'tom.becker', 'priya.nair', 'lucas.martin'].map((n) =>
    uniqueEmail(n),
  );
  const forwarded = uniqueEmail('sofia.rossi');
  owner = (await signInNewMember(playwright, baseURL ?? '', 'shots-share')).context;
  const created = await owner.post('/api/shares', {
    data: {
      videoIds: ids,
      recipients: invited,
      title: 'Automation stories for the Logistics board',
      message: 'Three short stories from similar programmes, in the order we discussed.',
      expiry: { kind: 'days', days: 30 },
      watermark: true,
      acknowledgeNamedCustomers: true,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const share = (await created.json()) as { id: string; url: string };
  shareId = share.id;
  const token = share.url.split('/s/')[1] ?? '';
  const [a, b, c] = ids as [string, string, string];
  await watchThroughApi(playwright, baseURL ?? '', token, invited[0] ?? '', [
    ...viewing(a, 9500, true),
    ...viewing(b, 6000),
    ...viewing(c, 2500),
  ]);
  await watchThroughApi(playwright, baseURL ?? '', token, invited[1] ?? '', [
    ...viewing(a, 7000),
    ...viewing(b, 9800, true),
  ]);
  await watchThroughApi(playwright, baseURL ?? '', token, invited[2] ?? '', viewing(a, 4000));
  await watchThroughApi(playwright, baseURL ?? '', token, forwarded, viewing(a, 3000));
  await watchThroughApi(playwright, baseURL ?? '', token, invited[3] ?? '', []);

  // Two more screenings so the list has something to show.
  for (const [title, expiry] of [
    ['Supplier onboarding for the Retail team', { kind: 'days', days: 7 }],
    ['Cloud migration playbook', { kind: 'never' }],
  ] as const) {
    const res = await owner.post('/api/shares', {
      data: {
        videoIds: [ids[1]],
        recipients: [],
        title,
        expiry,
        watermark: true,
        acknowledgeNamedCustomers: true,
      },
    });
    expect(res.status(), await res.text()).toBe(201);
  }
  void browser;
});
test.afterAll(async () => {
  await owner?.dispose();
  await admin?.dispose();
});

test('reel tray expanded, builder, named-customer dialog and success', async ({
  browser,
  baseURL,
}) => {
  const { context, page } = await open(browser, baseURL);
  await context.addInitScript((reelIds) => {
    if (!sessionStorage.getItem('vision.reel')) {
      sessionStorage.setItem('vision.reel', JSON.stringify(reelIds));
    }
  }, ids);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 2, name: 'Latest' })).toBeVisible();
  const tray = page.getByRole('region', { name: 'Reel' });
  await tray.getByRole('button', { name: '3 videos in reel' }).click();
  await expect(tray.getByRole('listitem')).toHaveCount(3);
  await shot(page, 'reel-tray-expanded');

  await tray.getByRole('link', { name: 'Create screening' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New screening' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Videos in screening' })).toContainText(
    TITLES[0] ?? '',
  );
  const recipients = page.getByLabel('Add recipients');
  await recipients.fill(
    'amelie.durand@logistics.example, tom.becker@logistics.example priya.nair@logistics.example',
  );
  await recipients.press('Enter');
  await page
    .getByLabel('Message (optional)')
    .fill('Three short stories from similar programmes, in the order we discussed.');
  await page.getByRole('radio', { name: '30 days' }).check();
  await shot(page, 'builder', true);

  await page.getByRole('button', { name: 'Create screening' }).last().click();
  const dialog = page.getByRole('dialog', { name: 'This screening names customers' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('checkbox').check();
  await shot(page, 'named-customer-dialog');

  await dialog.getByRole('button', { name: 'Confirm and create' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Screening created' })).toBeVisible();
  await shot(page, 'success');
  await context.close();
});

test('list and detail, desktop and mobile', async ({ browser, baseURL }) => {
  for (const [label, size] of [
    ['desktop', DESKTOP],
    ['mobile', MOBILE],
  ] as const) {
    const { context, page } = await open(browser, baseURL, size);
    await page.goto('/screenings?status=all');
    await expect(page.getByRole('row').filter({ hasText: 'Automation stories' })).toBeVisible();
    await shot(page, `list-${label}`);

    await page.goto(`/screenings/${shareId}`);
    await expect(page.getByRole('table', { name: 'Viewers' })).toBeVisible();
    await expect(page.getByTestId('kpi-Opens')).toContainText('7');
    await shot(page, `detail-${label}`, true);
    await context.close();
  }
});
