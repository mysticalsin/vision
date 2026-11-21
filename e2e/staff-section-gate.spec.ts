import { randomBytes } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, test, uniqueEmail } from './fixtures';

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

test('a videos-only member opening /screenings directly gets page not found and no shares request', async ({
  browser,
  playwright,
  baseURL,
}) => {
  const email = uniqueEmail('videos');
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
    },
  });
  const api = await adminApi(playwright, baseURL ?? '');
  const shares: string[] = [];
  try {
    const since = Date.now();
    const asked = await context.request.post('/api/auth/otp/request', { data: { email } });
    expect(asked.status()).toBe(202);
    const code = await readCode(context.request, email, since);
    const verified = await context.request.post('/api/auth/otp/verify', { data: { email, code } });
    expect(verified.ok()).toBe(true);
    const { user } = (await verified.json()) as { user: { id: string } };

    const tag = randomBytes(3).toString('hex');
    const created = await api.post('/api/admin/access/roles', {
      data: {
        name: `Videos only ${tag}`,
        reason: 'Coverage for the screenings gate',
        sections: ['videos'],
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const { role } = (await created.json()) as { role: { id: string } };
    const assigned = await api.put(`/api/admin/access/users/${user.id}/roles`, {
      data: { roleIds: [role.id], reason: 'Videos only, for the screenings gate' },
    });
    expect(assigned.ok(), await assigned.text()).toBe(true);

    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'My screenings' })).toHaveCount(0);

    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/shares')) {
        shares.push(`${request.method()} ${url.pathname}${url.search}`);
      }
    });
    await page.goto('/screenings');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(
      page.getByText('This page does not exist, or you do not have access to it.'),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'My screenings' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'New screening' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Active' })).toHaveCount(0);
    expect(shares).toEqual([]);
  } finally {
    await context.close();
    await api.dispose();
  }
});
