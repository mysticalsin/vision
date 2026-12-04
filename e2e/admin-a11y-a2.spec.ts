import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';

test.use({ storageState: ADMIN_STATE });

/** Page overflow: the document itself, not a region inside it. */
const pageOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('the audit log does not widen the page at 320 or 640', async ({
  page,
  playwright,
  baseURL,
}) => {
  const api = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.248.248.1',
    },
  });
  try {
    const domain = `a2${randomBytes(3).toString('hex')}.invalid`;
    const created = await api.post('/api/admin/allowed-domains', { data: { domain } });
    expect(created.status(), await created.text()).toBe(201);
  } finally {
    await api.dispose();
  }

  for (const width of [320, 640]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/admin/audit');
    await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
    const scroller = page.getByRole('region', { name: 'Audit entries' });
    await expect(scroller).toBeVisible();
    // The table stays wider than the viewport; only its scroller may scroll.
    const inner = await scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(inner, `scroller at ${width}`).toBeGreaterThan(1);
    await scroller.focus();
    const before = await scroller.evaluate((el) => el.scrollLeft);
    await page.keyboard.press('ArrowRight');
    const afterRight = await scroller.evaluate((el) => el.scrollLeft);
    expect(afterRight, `ArrowRight at ${width}`).toBeGreaterThan(before);
    await page.keyboard.press('ArrowLeft');
    const afterLeft = await scroller.evaluate((el) => el.scrollLeft);
    expect(afterLeft, `ArrowLeft at ${width}`).toBeLessThan(afterRight);
    const overflow = await pageOverflow(page);
    expect(overflow, `document at ${width}`).toBeLessThanOrEqual(1);
  }
});

test('arrow keys scroll the audit log when a link inside it is focused', async ({
  page,
  playwright,
  baseURL,
}) => {
  const api = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.248.248.2',
    },
  });
  try {
    const domain = `a2${randomBytes(3).toString('hex')}.invalid`;
    const created = await api.post('/api/admin/allowed-domains', { data: { domain } });
    expect(created.status(), await created.text()).toBe(201);
  } finally {
    await api.dispose();
  }

  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/admin/audit');
  const scroller = page.getByRole('region', { name: 'Audit entries' });
  await expect(scroller).toBeVisible();
  const link = scroller.getByRole('link', { name: 'Sign-in domain' }).first();
  await link.focus();
  const before = await scroller.evaluate((el) => el.scrollLeft);
  await page.keyboard.press('ArrowRight');
  const afterRight = await scroller.evaluate((el) => el.scrollLeft);
  expect(afterRight).toBeGreaterThan(before);
  await expect(link).toBeFocused();
  await page.keyboard.press('Home');
  expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(0);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/admin\/settings/);
});

// analytics.tsx is not edited. On main the loaded page did not overflow at 320px
// (Chromium and WebKit), so this is not test.fixme. PR #72 (fix/ux-polish-sweep11)
// still owns further analytics layout work.
test('admin analytics does not widen the page at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/admin/analytics');
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
  await expect(page.getByTestId('analytics-range')).toBeVisible();
  const overflow = await pageOverflow(page);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('admin analytics with populated long-titled ranked lists does not widen the page at 320px', async ({
  page,
}) => {
  const now = Date.now();
  await page.route(/\/api\/admin\/analytics(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        days: 30,
        since: now - 30 * 86_400_000,
        now,
        totals: {
          publishedVideos: 2,
          screeningsCreated: 1,
          activeScreenings: 1,
          viewers: 1,
          opens: 2,
          plays: 1,
          watchedMs: 12_000,
          forwards: 1,
        },
        topByPlays: [
          {
            videoId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
            title: 'A11y anonymised customer transformation story with a very long title',
            plays: 12,
            watchedMs: 420_000,
          },
        ],
        topByShares: [
          {
            videoId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
            title: 'A11y anonymised customer transformation story with a very long title',
            shares: 4,
          },
        ],
        topSharers: [
          {
            userId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
            name: 'Unnamed member 01ARZ3NDEKTSV4RRFFQ69G5FAV',
            screenings: 4,
          },
        ],
        recentForwards: [
          {
            viewerId: '01ARZ3NDEKTSV4RRFFQ69G5FAW',
            domain: 'enterprise-partner-procurement.example.test',
            shareId: '01ARZ3NDEKTSV4RRFFQ69G5FAX',
            shareTitle: 'Quarterly supply-chain control tower briefing for procurement leadership',
            at: now - 3600_000,
          },
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/admin/analytics');
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Most shared videos' })
      .getByText('A11y anonymised customer transformation story'),
  ).toBeVisible();
  const overflow = await pageOverflow(page);
  expect(overflow).toBeLessThanOrEqual(1);
});
