import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from '@playwright/test';
import { elementFullscreenShimInstalled, installElementFullscreenShim } from './element-fullscreen';

// Playwright reads PLAYWRIGHT_BROWSERS_PATH when it loads. Set the repo cache first.
// A static import would resolve ~/.cache/ms-playwright before this assignment.
// If WebKit is not installed, launch throws and these tests fail. They do not skip.
process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= new URL(
  '../../.cache/ms-playwright',
  import.meta.url,
).pathname;

const { webkit } = await import('@playwright/test');

/**
 * The stand-in must not replace a fullscreen the browser already granted.
 * A fulfilled call that fullscreens some other element is success. Take over only when
 * the call is missing, throws, rejects, or leaves fullscreen empty.
 */
describe('element fullscreen stand-in', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await webkit.launch();
  }, 20_000);

  afterAll(async () => {
    await browser.close();
  });

  async function withNativeFullscreen(kind: 'other' | 'empty' | 'reject') {
    const page = await browser.newPage();
    try {
      // Plain getters, installed before the stand-in. Headless WebKit's own fullscreen
      // getters can block forever when a test reads them from the requestFullscreen reaction.
      await page.addInitScript((mode: string) => {
        const other = document.createElement('div');
        other.id = 'other';
        const shown = () => (mode === 'other' ? other : null);
        Object.defineProperty(document, 'fullscreenElement', {
          configurable: true,
          get: shown,
        });
        Object.defineProperty(document, 'webkitFullscreenElement', {
          configurable: true,
          get: shown,
        });
        Element.prototype.requestFullscreen = function requestFullscreen() {
          if (mode === 'reject') return Promise.reject(new DOMException('no', 'NotSupportedError'));
          if (mode === 'other' && other.parentNode === null)
            document.documentElement.appendChild(other);
          return Promise.resolve();
        };
      }, kind);
      await installElementFullscreenShim(page);
      await page.goto('data:text/html,<div id="box"></div>');
      await page.evaluate(async () => {
        const box = document.getElementById('box');
        if (!(box instanceof HTMLElement)) throw new Error('missing box');
        await box.requestFullscreen();
      });
      const flag = await elementFullscreenShimInstalled(page);
      const id = await page.evaluate(() =>
        document.fullscreenElement instanceof Element ? document.fullscreenElement.id : '',
      );
      return { flag, id };
    } finally {
      await page.close();
    }
  }

  it('leaves a different element the browser fullscreened', async () => {
    const { flag, id } = await withNativeFullscreen('other');
    expect(flag).toBe(false);
    expect(id).toBe('other');
  }, 20_000);

  it('takes over when the browser fulfills the call and leaves fullscreen empty', async () => {
    const { flag, id } = await withNativeFullscreen('empty');
    expect(flag).toBe(true);
    expect(id).toBe('box');
  }, 20_000);

  it('takes over when the browser rejects the call', async () => {
    const { flag, id } = await withNativeFullscreen('reject');
    expect(flag).toBe(true);
    expect(id).toBe('box');
  }, 20_000);
});
