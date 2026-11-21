// Negative path for bid delete. Runs on the Chromium project and the same steps run on WebKit.
// There are no WebKit-only steps. Synthetic names only.
import { ADMIN_STATE, expect, readCode, test, uniqueEmail } from './fixtures';
import { deleteOwn, fixtureMark } from './helpers/fixture-mark';

test.use({ storageState: ADMIN_STATE });

test('a bid holder without the owner sections cannot delete, and the owner can', async ({
  page,
  browser,
  playwright,
  baseURL,
}, testInfo) => {
  const mark = fixtureMark(testInfo);
  const title = `TEST owner delete ${mark}`;
  const origin = baseURL ?? '';
  const admin = await playwright.request.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: { 'X-Vision-Request': '1', Origin: origin },
  });
  const email = uniqueEmail('reviewer');
  const reviewer = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { 'X-Vision-Request': '1', Origin: origin },
  });
  let id = '';
  try {
    const created = await admin.post('/api/bids', {
      multipart: {
        title,
        company: 'mantu',
        context: `Context: TEST owner delete ${mark} stays until the owner confirms.`,
      },
    });
    expect(created.status()).toBe(201);
    id = ((await created.json()) as { bid: { id: string } }).bid.id;

    const since = Date.now();
    const asked = await reviewer.request.post('/api/auth/otp/request', { data: { email } });
    expect(asked.status()).toBe(202);
    const code = await readCode(reviewer.request, email, since);
    const verified = await reviewer.request.post('/api/auth/otp/verify', {
      data: { email, code },
    });
    expect(verified.ok()).toBe(true);
    const { user } = (await verified.json()) as { user: { id: string } };
    const roles = await admin.get('/api/admin/access/roles');
    expect(roles.ok()).toBe(true);
    const catalog = (await roles.json()) as { items: { id: string; name: string }[] };
    const reviewerRole = catalog.items.find((role) => role.name === 'Reviewer');
    expect(reviewerRole).toBeTruthy();
    const assigned = await admin.put(`/api/admin/access/users/${user.id}/roles`, {
      data: { roleIds: [reviewerRole?.id], reason: 'Coverage for the delete check' },
    });
    expect(assigned.ok()).toBe(true);

    const reviewerPage = await reviewer.newPage();
    await reviewerPage.goto(`/bids/${id}`);
    await expect(reviewerPage.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await reviewerPage.getByRole('button', { name: 'Delete', exact: true }).click();
    await reviewerPage.getByRole('button', { name: 'Delete this bid' }).click();
    await expect(reviewerPage.getByText('You do not have access to do that.')).toBeVisible();
    expect((await admin.get(`/api/bids/${id}`)).status()).toBe(200);
    await reviewerPage.getByRole('button', { name: 'Cancel' }).click();
    await expect(reviewerPage.getByRole('heading', { name: title, exact: true })).toBeVisible();

    await page.goto(`/bids/${id}`);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Delete this bid' }).click();
    await expect(page.getByRole('heading', { name: 'Bid Pipeline', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: title, exact: true })).toHaveCount(0);
    expect((await admin.get(`/api/bids/${id}`)).status()).toBe(404);
  } finally {
    await deleteOwn(admin, '/api/bids', id ? [id] : []);
    await reviewer.close();
    await admin.dispose();
  }
});
