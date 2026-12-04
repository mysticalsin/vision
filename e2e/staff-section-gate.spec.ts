import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, test, uniqueEmail } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';

test.use({ storageState: ADMIN_STATE });

/** Client navigation. A full page load remounts the shell and hides the "focus only once" bug. */
async function goInApp(page: Page, path: string): Promise<void> {
  await page.evaluate((next) => {
    const state = history.state as { idx?: number } | null;
    const idx = typeof state?.idx === 'number' ? state.idx : 0;
    history.pushState(
      { usr: null, key: Math.random().toString(36).slice(2, 10), idx: idx + 1 },
      '',
      next,
    );
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** The focus ring has to be visible against the surface behind the heading, in the active theme. */
async function expectFocusRing(page: Page, heading: Locator): Promise<void> {
  const ring = await heading.evaluate((el) => {
    const style = getComputedStyle(el);
    const surface = el.parentElement ? getComputedStyle(el.parentElement) : style;
    const pageBg = getComputedStyle(document.body).backgroundColor;
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas');
    const paint = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0] as [number, number, number];
    };
    const under = paint(pageBg);
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = pageBg;
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = surface.backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    const groundData = ctx.getImageData(0, 0, 1, 1).data;
    const ground: [number, number, number] = [
      groundData[0] ?? 0,
      groundData[1] ?? 0,
      groundData[2] ?? 0,
    ];
    const ink = paint(style.outlineColor);
    const channel = (value: number) => {
      const s = value / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const lum = (rgb: [number, number, number]) =>
      0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
    const hi = Math.max(lum(ink), lum(ground));
    const lo = Math.min(lum(ink), lum(ground));
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
      surface: surface.backgroundColor,
      page: pageBg,
      under,
      ratio: (hi + 0.05) / (lo + 0.05),
    };
  });
  expect(ring.outlineStyle, JSON.stringify(ring)).not.toBe('none');
  expect(Number.parseFloat(ring.outlineWidth), JSON.stringify(ring)).toBeGreaterThanOrEqual(2);
  expect(ring.ratio, JSON.stringify(ring)).toBeGreaterThanOrEqual(3);
}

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

test('a videos-only member has no share entry points, and /bids keeps the nav', async ({
  browser,
  playwright,
  baseURL,
}) => {
  test.setTimeout(180_000);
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

    const title = `Videos only ${tag}`;
    const videoId = await seedPublishedVideo(api, { title, section: 'anonymised' });

    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('vision-theme', 'light'));
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'My screenings' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /^Share\b/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Create screening' })).toHaveCount(0);

    await page.goto(`/videos/${videoId}`);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Share' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Add to reel' }).click();
    await expect(page.getByText('1 video in reel')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create screening' })).toHaveCount(0);

    await page.goto('/bids');
    const denied = page.getByRole('heading', { level: 1, name: 'Page not found' });
    await expect(denied).toBeVisible();
    await expect(denied).toBeFocused();
    await expectFocusRing(page, denied);
    // A pointer click sets pointer modality. Coming back must still draw the ring.
    await page.getByRole('link', { name: 'Go to the library' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/bids$/);
    await expect(denied).toBeVisible();
    await expect(denied).toBeFocused();
    await expectFocusRing(page, denied);
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Library', exact: true })).toBeVisible();

    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/shares')) {
        shares.push(`${request.method()} ${url.pathname}${url.search}`);
      }
    });
    await goInApp(page, '/screenings');
    await expect(page).toHaveURL(/\/screenings$/);
    const again = page.getByRole('heading', { level: 1, name: 'Page not found' });
    await expect(again).toBeVisible();
    await expect(again).toBeFocused();
    await expectFocusRing(page, again);
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await expectFocusRing(page, again);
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
