import type { Page } from '@playwright/test';
import { ADMIN_STATE, expect, test, toastText } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** Painted colour of the scrollbar gutter (the viewport's top-right pixel). */
async function gutterPixel(page: Page) {
  const size = page.viewportSize();
  if (!size) throw new Error('viewport is unset');
  const shot = await page.screenshot({
    clip: { x: size.width - 1, y: 8, width: 1, height: 1 },
    type: 'png',
  });
  return page.evaluate(
    async (bytes: number[]) => {
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
      return r + g + b;
    },
    [...shot],
  );
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`sign-in gutter (${scheme})`, () => {
    test.use({ colorScheme: scheme });

    test('the scrollbar gutter uses the sign-in surface, not the light page background', async ({
      page,
    }) => {
      for (const size of [DESKTOP, PHONE]) {
        await page.setViewportSize(size);
        await page.goto('/sign-in');
        await expect(page.getByRole('heading', { name: 'Sign in to Vision' })).toBeVisible();
        await expect(page.locator('html')).toHaveClass(/vx-stand/);
        const image = await page.evaluate(
          () => getComputedStyle(document.documentElement).backgroundImage,
        );
        expect(image, `${scheme} ${size.width}`).toContain('gradient');
        // WebKit reports the root background-color as the light page token even when
        // the gutter pixel is the dark gradient. The pixel is the gutter the user sees.
        const pixel = await gutterPixel(page);
        expect(pixel, `${scheme} ${size.width}`).not.toBeNull();
        expect(pixel ?? 999, `${scheme} ${size.width}`).toBeLessThan(400);
      }
    });
  });
}

test.describe('staff layout', () => {
  test.use({ storageState: ADMIN_STATE });

  test('nav and buttons share one easing, and reduced motion still collapses duration', async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await page.goto('/');
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    const motion = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Primary"] a');
      const button = document.querySelector('button');
      if (!nav || !button) return null;
      return {
        nav: getComputedStyle(nav).transitionTimingFunction,
        button: getComputedStyle(button).transitionTimingFunction,
        duration: getComputedStyle(nav).transitionDuration,
      };
    });
    expect(motion).not.toBeNull();
    expect(motion?.nav).toBe(motion?.button);
    expect(motion?.nav).toBe('cubic-bezier(0.22, 1, 0.36, 1)');
    expect(Number.parseFloat(motion?.duration ?? '1')).toBeLessThan(0.05);
  });

  test('analytics does not scroll sideways on a phone', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto('/admin/analytics');
    await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
    const metrics = await page.evaluate(() => {
      const root = document.documentElement;
      const vw = root.clientWidth;
      const offenders: string[] = [];
      for (const el of document.body.querySelectorAll('*')) {
        const rect = el.getBoundingClientRect();
        if (rect.width > vw + 1 && rect.height > 0) {
          const name = el.getAttribute('aria-label') ?? el.tagName.toLowerCase();
          offenders.push(`${name} ${Math.round(rect.width)}`);
          if (offenders.length >= 8) break;
        }
      }
      return { scroll: root.scrollWidth, client: root.clientWidth, offenders };
    });
    expect(metrics.scroll, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.client + 1);
  });

  test('settings tabs do not show a horizontal scrollbar at 1440', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.goto('/admin/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    const strip = await page.getByRole('tablist', { name: 'Settings' }).evaluate((el) => {
      const scroller = el.parentElement ?? el;
      return {
        scroll: scroller.scrollWidth,
        client: scroller.clientWidth,
        overflow: getComputedStyle(scroller).overflowX,
      };
    });
    expect(strip.scroll, JSON.stringify(strip)).toBeLessThanOrEqual(strip.client + 1);
  });

  test('a service line name is not truncated on a phone', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto('/admin/settings');
    const name = page.getByRole('list', { name: 'Service lines' }).getByText('Data & AI', {
      exact: true,
    });
    await expect(name).toBeVisible();
    const clipped = await name.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(clipped).toBe(false);
  });
});

test.describe('reel toast and summary', () => {
  test.use({ storageState: ADMIN_STATE });
  test.describe.configure({ mode: 'serial' });

  let videoId = '';

  test.beforeAll(async ({ playwright, baseURL }) => {
    test.setTimeout(180_000);
    const admin = await playwright.request.newContext({
      baseURL: baseURL ?? '',
      ignoreHTTPSErrors: true,
      storageState: ADMIN_STATE,
      extraHTTPHeaders: {
        'X-Vision-Request': '1',
        Origin: baseURL ?? '',
        'CF-Connecting-IP': '10.241.11.11',
      },
    });
    videoId = await seedPublishedVideo(admin, {
      title: 'Sweep eleven story',
      section: 'anonymised',
    });
    await admin.dispose();
  });

  test('adding a video to the reel does not shift the title', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.goto(`/videos/${videoId}`);
    const title = page.getByRole('heading', { level: 1 });
    await expect(title).toBeVisible();
    await page.evaluate(() => {
      const shifts: number[] = [];
      const supported = PerformanceObserver.supportedEntryTypes?.includes('layout-shift') ?? false;
      if (supported) {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
            if (!shift.hadRecentInput && typeof shift.value === 'number') shifts.push(shift.value);
          }
        });
        observer.observe({ type: 'layout-shift', buffered: true });
      }
      (window as unknown as { __shifts?: number[]; __cls?: boolean }).__shifts = shifts;
      (window as unknown as { __cls?: boolean }).__cls = supported;
    });
    const before = await title.boundingBox();
    await page.getByRole('button', { name: 'Add to reel' }).click();
    await expect(toastText(page, 'Added to reel')).toBeVisible();
    const after = await title.boundingBox();
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(1);
    expect(Math.abs((after?.x ?? 0) - (before?.x ?? 0))).toBeLessThan(1);
    const cls = await page.evaluate(() => {
      const state = window as unknown as { __shifts?: number[]; __cls?: boolean };
      if (!state.__cls) return 0;
      return (state.__shifts ?? []).reduce((sum, value) => sum + value, 0);
    });
    expect(cls).toBeLessThan(0.02);

    const region = page.getByRole('region', { name: /^Notifications/ });
    const placed = await region.evaluate((el) => ({
      inMain: el.closest('main') !== null,
      position: getComputedStyle(el.querySelector('ol') ?? el).position,
      live: el.querySelector('ol')?.getAttribute('aria-live') ?? '',
    }));
    expect(placed.inMain).toBe(false);
    expect(placed.position).toBe('fixed');
    expect(placed.live).toBe('polite');
  });

  for (const size of [DESKTOP, PHONE]) {
    test(`the reel pill does not cover Summary at ${size.width}x${size.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await page.goto(`/videos/${videoId}`);
      await expect(page.getByRole('heading', { name: 'Summary', exact: true })).toBeVisible();
      if ((await page.getByRole('button', { name: 'Add to reel' }).count()) > 0) {
        await page.getByRole('button', { name: 'Add to reel' }).click();
      }
      await expect(page.getByRole('region', { name: 'Reel' })).toBeVisible();
      const heading = page.getByRole('heading', { name: 'Summary', exact: true });
      await heading.evaluate((el) => el.scrollIntoView({ block: 'end', inline: 'nearest' }));
      const overlap = await page.evaluate(() => {
        const title = document.getElementById('summary-title')?.getBoundingClientRect();
        const pill = document.querySelector('[aria-label="Reel"]')?.getBoundingClientRect();
        if (!title || !pill) return -1;
        const width = Math.max(
          0,
          Math.min(title.right, pill.right) - Math.max(title.left, pill.left),
        );
        const height = Math.max(
          0,
          Math.min(title.bottom, pill.bottom) - Math.max(title.top, pill.top),
        );
        return width * height;
      });
      expect(overlap).toBe(0);
    });
  }
});
