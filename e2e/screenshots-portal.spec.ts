import { mkdirSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, signInNewMember, test, uniqueEmail } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';
import { viewing, watchThroughApi } from './helpers/viewer';

// Review screenshots of the second half of the admin portal. Not part of the normal run:
//   SCREENSHOTS=1 npm run e2e -- screenshots-portal --project=chromium
const OUT = 'apps/web/screenshots/task-24';
test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 to refresh the review screenshots');
mkdirSync(OUT, { recursive: true });

const DESKTOP = { width: 1440, height: 900 };
const MAX_BYTES = 150_000;

test.use({ storageState: ADMIN_STATE, colorScheme: 'light', viewport: DESKTOP });
test.describe.configure({ mode: 'serial' });

/** JPEG, the highest quality that stays under 150 KB. */
async function shot(page: Page, name: string, fullPage = false) {
  await page.waitForLoadState('networkidle');
  if (fullPage) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: DESKTOP.width, height: Math.min(height, 1700) });
  }
  await page.waitForTimeout(300);
  for (const quality of [84, 76, 68, 60, 52, 44, 36]) {
    const buffer = await page.screenshot({ type: 'jpeg', quality });
    if (buffer.byteLength < MAX_BYTES || quality === 36) {
      await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality });
      expect(buffer.byteLength, `${name} size`).toBeLessThan(MAX_BYTES);
      break;
    }
  }
  if (fullPage) await page.setViewportSize(DESKTOP);
}

let admin: APIRequestContext;
let owner: APIRequestContext;
let forwarded = '';

test.beforeAll(async ({ playwright, baseURL }) => {
  test.setTimeout(300_000);
  admin = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.246.246.1',
    },
  });
  const post = async (path: string, data: unknown) => {
    const res = await admin.post(path, { data });
    // A name that exists from an earlier run is fine for a picture.
    expect([200, 201, 409], await res.text()).toContain(res.status());
  };
  for (const name of ['Cloud', 'Cybersecurity', 'Workplace']) {
    await post('/api/admin/taxonomy/service_line', { name });
  }
  for (const [name, aliases] of [
    ['Northwind Logistics', ['Northwind', 'NWL', 'Northwind Group']],
    ['Contoso Retail', ['Contoso']],
    ['Fabrikam Energy', ['Fabrikam', 'Fabrikam SA']],
  ] as const) {
    await post('/api/admin/customers', { name, aliases });
  }
  for (const [name, reason] of [
    ['Microsoft Teams', 'A tool shown on screen, not a customer'],
    ['Mantu', 'Our own name'],
    ['Zoom', 'A tool shown on screen, not a customer'],
  ] as const) {
    await post('/api/admin/ignored-orgs', { name, reason });
  }

  const videos = [
    await seedPublishedVideo(admin, {
      title: 'How Northwind automated invoice matching',
      section: 'customers',
      language: 'en',
    }),
    await seedPublishedVideo(admin, {
      title: 'Supplier onboarding in two weeks',
      section: 'anonymised',
      language: 'en',
    }),
  ];
  const invited = ['amelie.durand', 'tom.becker', 'priya.nair'].map((n) => uniqueEmail(n));
  forwarded = uniqueEmail('sofia.rossi');
  owner = (await signInNewMember(playwright, baseURL ?? '', 'shots-portal')).context;
  const created = await owner.post('/api/shares', {
    data: {
      videoIds: videos,
      recipients: invited,
      title: 'Automation stories for the Logistics board',
      expiry: { kind: 'days', days: 30 },
      watermark: true,
      acknowledgeNamedCustomers: true,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const token = ((await created.json()) as { url: string }).url.split('/s/')[1] ?? '';
  const [a, b] = videos as [string, string];
  await watchThroughApi(playwright, baseURL ?? '', token, invited[0] ?? '', [
    ...viewing(a, 9500, true),
    ...viewing(b, 6000),
  ]);
  await watchThroughApi(playwright, baseURL ?? '', token, invited[1] ?? '', viewing(a, 7000));
  await watchThroughApi(playwright, baseURL ?? '', token, forwarded, viewing(a, 3000));
  await owner.post('/api/shares', {
    data: {
      videoIds: [b],
      recipients: [],
      title: 'Supplier onboarding for the Retail team',
      expiry: { kind: 'days', days: 7 },
      watermark: true,
    },
  });
});
test.afterAll(async () => {
  await owner?.dispose();
  await admin?.dispose();
});

test('settings: service lines', async ({ page }) => {
  await page.goto('/admin/settings');
  await expect(page.getByRole('list', { name: 'Service lines' })).toContainText('Cybersecurity');
  await shot(page, 'settings-service-lines');
});

test('settings: customers', async ({ page }) => {
  await page.goto('/admin/settings?tab=customers');
  await expect(page.getByRole('listitem').filter({ hasText: 'Northwind Logistics' })).toBeVisible();
  await shot(page, 'settings-customers');
});

test('settings: not a customer', async ({ page }) => {
  await page.goto('/admin/settings?tab=not-a-customer');
  await expect(page.getByRole('listitem').filter({ hasText: 'Microsoft Teams' })).toBeVisible();
  await shot(page, 'settings-not-a-customer');
});

test('users', async ({ page }) => {
  await page.goto('/admin/users');
  await expect(page.getByRole('table')).toBeVisible();
  await shot(page, 'users');
});

test('all screenings', async ({ page }) => {
  await page.goto('/admin/screenings');
  await expect(page.getByRole('row').filter({ hasText: 'Automation stories' })).toBeVisible();
  await shot(page, 'all-screenings');
});

test('analytics', async ({ page }) => {
  await page.goto('/admin/analytics');
  await expect(page.getByRole('region', { name: 'Recent forwards' })).toContainText('mantu.com');
  await shot(page, 'analytics', true);
});

test('audit log', async ({ page }) => {
  await page.goto('/admin/audit');
  await expect(page.getByRole('region', { name: 'Audit entries' })).toContainText(
    'created a screening',
  );
  await page.getByRole('region', { name: 'Audit entries' }).locator('summary').first().click();
  await shot(page, 'audit');
});

test('privacy: erase dialog', async ({ page }) => {
  await page.goto('/admin/privacy');
  await page.getByLabel('Email address').fill(forwarded);
  await page.getByRole('button', { name: 'Erase data' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Type the address again to confirm').fill(forwarded);
  await expect(dialog.getByRole('button', { name: 'Erase data' })).toBeEnabled();
  await shot(page, 'privacy-erase-dialog');
});

test('notifications panel', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await expect(
    page.getByRole('dialog', { name: 'Notifications' }).getByRole('listitem').first(),
  ).toBeVisible();
  await shot(page, 'notifications-panel');
});
