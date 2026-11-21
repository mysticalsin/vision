import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, signInThroughUi, test, uniqueEmail } from './fixtures';

/** A synthetic credential. The page, its responses, and a member's 404 must never show it. */
const TOKEN = 'synthetic-token-never-shown-0123456789';
const tag = randomBytes(3).toString('hex');
const ORIGIN = `https://mcp-${tag}.example.test`;
const NAME = `E2E connection ${tag}`;

const nav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });

async function expectTokenAbsent(page: Page): Promise<void> {
  expect(await page.content()).not.toContain(TOKEN);
  const values = await page
    .locator('input, textarea')
    .evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
  for (const value of values) expect(value).not.toContain(TOKEN);
}

test.describe('administrator', () => {
  test.use({ storageState: ADMIN_STATE });

  let admin: APIRequestContext;

  test.beforeAll(async ({ playwright, baseURL }) => {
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
    const me = (await (await admin.get('/api/me')).json()) as { user: { id: string } };
    const listed = await admin.post('/api/admin/connections/allowlist', {
      data: { origin: ORIGIN },
    });
    expect(listed.status(), await listed.text()).toBe(201);
    const created = await admin.post('/api/admin/connections', {
      data: {
        name: NAME,
        description: 'A connection stored for the e2e fake.',
        serverType: 'http',
        serverUrl: ORIGIN,
        authMethod: 'token',
        token: TOKEN,
        permission: 'read_only',
        clientFacingAllowed: false,
        dataSources: ['sales_knowledge'],
        allowedUses: ['meeting_prep'],
        responsibleUserId: me.user.id,
        active: true,
      },
    });
    const body = await created.text();
    expect(created.status(), body).toBe(201);
    expect(body).not.toContain(TOKEN);
  });

  test.afterAll(async () => {
    await admin.dispose();
  });

  test('sees MCP Connections and the cookie section, and the token never renders', async ({
    page,
  }) => {
    const responses: string[] = [];
    page.on('response', (response) => {
      if (!response.url().includes('/api/')) return;
      void response.text().then(
        (body) => responses.push(body),
        () => undefined,
      );
    });

    await page.goto('/admin/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await page.getByRole('tab', { name: 'Integrations' }).click();
    await expect(page).toHaveURL(/tab=integrations/);
    await expect(page.getByRole('heading', { level: 2, name: 'MCP Connections' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: NAME })).toBeVisible();
    await expect(page.getByText('Credential: Stored')).toBeVisible();
    await expectTokenAbsent(page);

    await page.getByRole('tab', { name: 'Privacy and security' }).click();
    await expect(page).toHaveURL(/tab=privacy/);
    await expect(
      page.getByRole('heading', { level: 2, name: 'Privacy and security' }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Cookies' })).toBeVisible();
    await expect(page.getByText('There is no cookie banner.')).toBeVisible();
    await expect(page.getByText('There are no tracking cookies.')).toBeVisible();
    await expect(page.getByText('Watch tracking waits for Allow.')).toBeVisible();
    await expect(
      page.getByText('__Host-vision_session: Staff session. 7 days, or 8 hours idle.'),
    ).toBeVisible();
    await expect(
      page.getByText('__Host-vision_viewer: Viewer session. Until the screening ends, or 7 days.'),
    ).toBeVisible();
    await expectTokenAbsent(page);

    await expect.poll(() => responses.some((body) => body.includes(NAME))).toBe(true);
    for (const body of responses) expect(body).not.toContain(TOKEN);
  });
});

test.describe('member', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('gets the not-found page and no connection payload', async ({ page }) => {
    const adminCalls: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/admin/')) adminCalls.push(new URL(request.url()).pathname);
    });
    await signInThroughUi(page, uniqueEmail('member'));
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();

    await page.goto('/admin/integrations/mcp');
    await expect(page.getByRole('heading', { name: 'This section exists' })).toBeVisible();
    await expectTokenAbsent(page);

    await page.goto('/admin/privacy-security');
    await expect(page.getByRole('heading', { name: 'This section exists' })).toBeVisible();
    await expectTokenAbsent(page);
    expect(adminCalls).toEqual([]);
    await expect(nav(page).getByRole('link', { name: 'MCP Connections' })).toHaveCount(0);
  });
});
