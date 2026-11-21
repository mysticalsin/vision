import { mkdirSync, writeFileSync } from 'node:fs';
import type { APIRequestContext } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';

/**
 * P3-2: the customers directory is one page, with the real total and Load more.
 * The page is stubbed at 1,500 rows so Chromium and WebKit can be measured without
 * seeding that many published videos. One real request checks the live route's
 * limit and page shape. Retries stay at 0 (playwright.config).
 */
test.use({ storageState: ADMIN_STATE });

test.beforeAll(async ({ playwright, baseURL }) => {
  const admin: APIRequestContext = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
    },
  });
  try {
    const ok = await admin.get('/api/library/customers?limit=1');
    const text = await ok.text();
    expect(ok.status(), text).toBe(200);
    const body = JSON.parse(text) as {
      items: unknown[];
      total: number;
      nextCursor: string | null;
    };
    expect(body.items.length).toBeLessThanOrEqual(1);
    expect(typeof body.total).toBe('number');
    expect(body.nextCursor === null || typeof body.nextCursor === 'string').toBe(true);
    expect((await admin.get('/api/library/customers?limit=101')).status()).toBe(400);
  } finally {
    await admin.dispose();
  }
});

const TOTAL = 1500;
const PAGE = 50;

function pageOf(q: string, cursor: string | null) {
  const names = Array.from(
    { length: TOTAL },
    (_, i) => `Paging Customer ${String(i).padStart(4, '0')}`,
  );
  const matched = q ? names.filter((name) => name.toLowerCase().includes(q.toLowerCase())) : names;
  const start = cursor ? Number(cursor) : 0;
  const offset = Number.isFinite(start) ? start : 0;
  const slice = matched.slice(offset, offset + PAGE);
  return {
    items: slice.map((name, i) => ({ id: `p${offset + i}`, name, videoCount: 1 })),
    nextCursor: offset + PAGE < matched.length ? String(offset + PAGE) : null,
    total: matched.length,
  };
}

for (const width of [390, 1280] as const) {
  test(`customers directory at ${width}px pages, counts, and searches past page 1`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await page.addInitScript(() => {
      const host = window as Window & { __longtasks?: number[] };
      host.__longtasks = [];
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) host.__longtasks?.push(entry.duration);
        }).observe({ entryTypes: ['longtask'] });
      } catch {
        /* longtask is not implemented in every engine */
      }
    });
    await page.route('**/api/library/customers**', async (route) => {
      const url = new URL(route.request().url());
      const body = pageOf(url.searchParams.get('q') ?? '', url.searchParams.get('cursor'));
      await route.fulfill({ json: body });
    });

    await page.goto('/customers');
    await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
    await expect(page.getByRole('button', { name: /load more/i })).toBeVisible();
    await expect(page.getByRole('status', { name: '50 of 1,500 customers' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Paging Customer 0000/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Paging Customer 0050/ })).toHaveCount(0);

    const domNodes = await page.evaluate(() => document.getElementsByTagName('*').length);
    const longtasks = await page.evaluate(
      () => (window as Window & { __longtasks?: number[] }).__longtasks ?? [],
    );
    expect(domNodes).toBeLessThan(4_000);

    const dir = '/opt/cursor/artifacts/customers-paging';
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/after-${info.project.name}-${width}.png` });
    const record = {
      when: 'after',
      project: info.project.name,
      width,
      domNodes,
      linkCount: await page.getByRole('link', { name: /Paging Customer / }).count(),
      longtasks,
      maxLongTaskMs: longtasks.length > 0 ? Math.max(...longtasks) : null,
    };
    writeFileSync(
      `${dir}/after-${info.project.name}-${width}.json`,
      `${JSON.stringify(record, null, 2)}\n`,
    );
    console.log(JSON.stringify(record));

    await page.getByRole('button', { name: /load more/i }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: /Paging Customer 0050/ })).toBeVisible();
    await expect(page.getByRole('status', { name: '100 of 1,500 customers' })).toBeVisible();

    await page.getByLabel('Find a customer').fill('Paging Customer 1499');
    await expect(page.getByRole('link', { name: /Paging Customer 1499/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Paging Customer 0000/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /load more/i })).toHaveCount(0);
  });
}
