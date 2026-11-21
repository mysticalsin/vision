import type { Page } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';

/**
 * `html { color-scheme: light }` lives only in the built stylesheet (`/assets/index-*.css`).
 * theme-init.js runs before first paint and, until the fix, only toggles the `dark` class.
 * `<meta name="color-scheme" content="light dark">` does not set the CSS property, so a browser
 * that drops that stylesheet (Chromium, `net::ERR_TOO_MANY_RETRIES`, 3 of 3500 theme repeats)
 * reports the computed value as the initial `normal`. The property has to be set on the element
 * before paint, and updated again wherever the theme changes. This blocks the stylesheet on
 * purpose: the assertion is the used value, not a retry of the request.
 */
const MAIN_CSS = /\/assets\/index-[^/?#]+\.css(?:[?#]|$)/;

function watchConsole(page: Page): string[] {
  const hits: string[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (/content security policy|style-src|refused to apply inline style/i.test(text)) {
      hits.push(`${msg.type()}: ${text}`);
    }
  });
  return hits;
}

/** Samples color-scheme at paint and on the frames after it, and records CSP violations. */
async function recordPaint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __csp: string[];
      __paints: string[];
      __frames: string[];
    };
    w.__csp = [];
    w.__paints = [];
    w.__frames = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      w.__csp.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
    const read = () => getComputedStyle(document.documentElement).colorScheme;
    let painted = false;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          painted = true;
          w.__paints.push(`${entry.name}:${read()}`);
        }
      });
      observer.observe({ type: 'paint', buffered: true });
    } catch {
      /* This browser has no paint timing. The frame samples below still run. */
    }
    let frames = 0;
    const tick = () => {
      frames += 1;
      if (painted) w.__frames.push(read());
      if (w.__frames.length < 8 && frames < 180) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function blockMainStylesheet(page: Page): Promise<{ blocked: () => string[] }> {
  const urls: string[] = [];
  await page.route(MAIN_CSS, (route) => {
    urls.push(new URL(route.request().url()).pathname);
    return route.abort('failed');
  });
  return { blocked: () => urls };
}

async function readScheme(page: Page): Promise<{
  scheme: string;
  inline: string;
  dark: boolean;
  paints: string[];
  frames: string[];
  csp: string[];
}> {
  return page.evaluate(() => {
    const w = window as unknown as { __csp: string[]; __paints: string[]; __frames: string[] };
    return {
      scheme: getComputedStyle(document.documentElement).colorScheme,
      inline: document.documentElement.style.colorScheme,
      dark: document.documentElement.classList.contains('dark'),
      paints: w.__paints,
      frames: w.__frames,
      csp: w.__csp,
    };
  });
}

/**
 * The used value, the inline property and the class agree, and every painted frame already
 * had that value: nothing flashed through `normal` or the other theme.
 */
async function expectSchemeHeld(page: Page, scheme: 'light' | 'dark', consoleHits: string[]) {
  await expect
    .poll(async () => (await readScheme(page)).paints.length, { timeout: 5_000 })
    .toBeGreaterThan(0);
  const report = await readScheme(page);
  expect(report.scheme).toBe(scheme);
  expect(report.inline).toBe(scheme);
  expect(report.dark).toBe(scheme === 'dark');
  for (const sample of report.paints) expect(sample).toMatch(new RegExp(`:${scheme}$`));
  expect(report.frames.length).toBeGreaterThan(0);
  expect(report.frames.every((value) => value === scheme)).toBe(true);
  expect(report.csp).toEqual([]);
  expect(consoleHits).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`stylesheet blocked, system ${scheme}`, () => {
    test.use({ colorScheme: scheme });

    test('color-scheme matches the theme before first paint', async ({ page }) => {
      const consoleHits = watchConsole(page);
      await recordPaint(page);
      const css = await blockMainStylesheet(page);
      await page.goto('/sign-in');
      await expect(page.getByRole('heading', { name: 'Sign in to Vision' })).toBeVisible();
      expect(css.blocked().length, 'the main stylesheet was blocked').toBeGreaterThan(0);
      await expectSchemeHeld(page, scheme, consoleHits);
    });
  });
}

test.describe('stylesheet blocked, saved theme', () => {
  test.use({ colorScheme: 'light' });

  test('a saved dark theme is dark before first paint', async ({ page }) => {
    const consoleHits = watchConsole(page);
    await page.addInitScript(() => localStorage.setItem('vision-theme', 'dark'));
    await recordPaint(page);
    const css = await blockMainStylesheet(page);
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { name: 'Sign in to Vision' })).toBeVisible();
    expect(css.blocked().length, 'the main stylesheet was blocked').toBeGreaterThan(0);
    await expectSchemeHeld(page, 'dark', consoleHits);
  });
});

test.describe('stylesheet blocked, later theme changes', () => {
  test.use({ storageState: ADMIN_STATE, colorScheme: 'light' });

  test('system changes and the theme menu keep color-scheme in step', async ({ page }) => {
    const consoleHits = watchConsole(page);
    await recordPaint(page);
    const css = await blockMainStylesheet(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
    expect(css.blocked().length, 'the main stylesheet was blocked').toBeGreaterThan(0);
    await expectSchemeHeld(page, 'light', consoleHits);

    await page.emulateMedia({ colorScheme: 'dark' });
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
      .toBe('dark');
    expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe('dark');

    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Light' }).click();
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
      .toBe('light');
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
      false,
    );

    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
      .toBe('dark');

    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'System' }).click();
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
      .toBe('dark');

    const violations = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
    expect(violations).toEqual([]);
    expect(consoleHits).toEqual([]);
  });
});
