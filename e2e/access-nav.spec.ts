import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, signInThroughUi, test, uniqueEmail } from './fixtures';
import { withMappingLock } from './helpers/mapping-lock';

test.use({ storageState: ADMIN_STATE });

async function adminApi(
  playwright: { request: { newContext: (opts: object) => Promise<APIRequestContext> } },
  baseURL: string,
): Promise<APIRequestContext> {
  return playwright.request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL,
    },
  });
}

function nav(page: Page) {
  return page.getByRole('navigation', { name: 'Primary' });
}

test('an admin sees library, the bid pipeline and Access', async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  // One mapping row. This run publishes its own entries and then reads them
  // back before another repeat can publish the next version.
  const tag = randomBytes(3).toString('hex');
  const team = `sales-${tag}`;
  await withMappingLock(async () => {
    const api = await adminApi(playwright, baseURL ?? '');
    try {
      const saved = await api.put('/api/admin/access/mapping', {
        data: {
          directorGroup: 'directors',
          reason: 'Offices were confirmed',
          entries: [
            { kind: 'location', value: `paris-${tag}`, region: 'emea' },
            { kind: 'team', value: team, region: 'emea' },
            { kind: 'team', value: `global-${tag}`, region: 'all' },
            { kind: 'powerbi', value: `report-${tag}`, region: 'emea' },
          ],
        },
      });
      expect(saved.ok(), await saved.text()).toBe(true);
      const body = (await saved.json()) as { version: number };
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/admin/access');
      await expect(page.getByRole('heading', { name: 'Access' })).toBeVisible();
      await expect(page.getByText(`Version ${body.version}`, { exact: true })).toBeVisible();
      await expect(page.locator(`input[value="${team}"]`)).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath('vision-access-1440.png'),
        fullPage: true,
      });
    } finally {
      await api.dispose();
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath('vision-access-390.png'), fullPage: true });
  const navBar = page.getByRole('navigation', { name: 'Primary' });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(navBar.getByRole('link', { name: 'Library' })).toBeVisible();
  await expect(navBar.getByRole('link', { name: 'Bid Pipeline', exact: true })).toBeVisible();
  await expect(navBar.getByRole('link', { name: 'Knowledge', exact: true })).toBeVisible();
  await expect(navBar.getByRole('link', { name: 'Access' })).toBeVisible();
});

test('a manager sees the library and not the bid pipeline', async ({ browser }) => {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  try {
    await signInThroughUi(page, uniqueEmail('manager'));
    await expect(nav(page).getByRole('link', { name: 'Library' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'My screenings' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Bid Pipeline', exact: true })).toHaveCount(0);
    await expect(nav(page).getByRole('link', { name: 'Knowledge', exact: true })).toHaveCount(0);
    await expect(nav(page).getByRole('link', { name: 'Upload' })).toHaveCount(0);
    await expect(nav(page).getByRole('link', { name: 'Access' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('a bid manager sees the bid pipeline and Knowledge', async ({
  browser,
  playwright,
  baseURL,
}) => {
  const email = uniqueEmail('bids');
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
    },
  });
  const api = await adminApi(playwright, baseURL ?? '');
  try {
    const since = Date.now();
    const asked = await context.request.post('/api/auth/otp/request', { data: { email } });
    expect(asked.status()).toBe(202);
    const code = await readCode(context.request, email, since);
    const verified = await context.request.post('/api/auth/otp/verify', { data: { email, code } });
    expect(verified.ok()).toBe(true);
    const { user } = (await verified.json()) as { user: { id: string } };
    const roles = await api.get('/api/admin/access/roles');
    expect(roles.ok()).toBe(true);
    const catalog = (await roles.json()) as { items: { id: string; name: string }[] };
    const bidManager = catalog.items.find((role) => role.name === 'Bid manager');
    expect(bidManager).toBeTruthy();
    const assigned = await api.put(`/api/admin/access/users/${user.id}/roles`, {
      data: { roleIds: [bidManager?.id], reason: 'Coverage for the navigation check' },
    });
    expect(assigned.ok()).toBe(true);
    const page = await context.newPage();
    await page.goto('/');
    await expect(nav(page).getByRole('link', { name: 'Bid Pipeline', exact: true })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Knowledge', exact: true })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Library' })).toHaveCount(0);
    await expect(nav(page).getByRole('link', { name: 'Upload' })).toHaveCount(0);
    await expect(nav(page).getByRole('link', { name: 'Access' })).toHaveCount(0);
  } finally {
    await context.close();
    await api.dispose();
  }
});
