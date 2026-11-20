import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Playwright reads this when it loads. Set it before the dynamic import below.
process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= fileURLToPath(
  new URL('../../.cache/ms-playwright/', import.meta.url),
);

const webRoot = fileURLToPath(new URL('../../apps/web/', import.meta.url));
const publicRoot = join(webRoot, 'public');

/**
 * The app bundle's stylesheet is what normally sets `color-scheme` and the link token.
 * Withhold it: the head has to apply the theme on its own. Otherwise a dark preference
 * leaves `color-scheme: normal` and the browser paints links #9e9eff (rgb(158, 158, 255))
 * on the white canvas, which axe reports as contrast 2.38.
 */
function documentHtml(): string {
  const html = readFileSync(join(webRoot, 'index.html'), 'utf8').replace(
    /\s*<script type="module"[\s\S]*?<\/script>/,
    '',
  );
  return html.replace('</body>', '    <a href="/library">Library</a>\n  </body>');
}

const LINK = {
  dark: 'rgb(201, 163, 240)',
  light: 'rgb(102, 0, 174)',
} as const;
const BACKGROUND = {
  dark: 'rgb(23, 18, 26)',
  light: 'rgb(244, 241, 246)',
} as const;

describe('document theme while the app bundle is withheld', () => {
  for (const scheme of ['dark', 'light'] as const) {
    it(`applies the ${scheme} theme before the bundle stylesheet`, async () => {
      const { chromium } = await import('@playwright/test');
      const browser = await chromium.launch();
      const page = await browser.newPage({ colorScheme: scheme });
      await page.route('**/*', (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === '/' || pathname === '/index.html') {
          return route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: documentHtml(),
          });
        }
        const file = join(publicRoot, decodeURIComponent(pathname));
        if (file.startsWith(publicRoot) && existsSync(file) && statSync(file).isFile()) {
          const type = file.endsWith('.css')
            ? 'text/css; charset=utf-8'
            : 'text/javascript; charset=utf-8';
          return route.fulfill({ contentType: type, body: readFileSync(file) });
        }
        return route.fulfill({ status: 404, body: 'withheld' });
      });
      await page.goto('https://theme.test/');
      const actual = await page.evaluate(() => {
        const link = document.querySelector('a');
        if (!(link instanceof HTMLAnchorElement)) throw new Error('missing link');
        const root = getComputedStyle(document.documentElement);
        return {
          theme: document.documentElement.getAttribute('data-theme'),
          colorScheme: root.colorScheme,
          link: getComputedStyle(link).color,
          background: root.backgroundColor,
        };
      });
      await browser.close();
      expect(actual).toEqual({
        theme: scheme,
        colorScheme: scheme,
        link: LINK[scheme],
        background: BACKGROUND[scheme],
      });
    });
  }
});
