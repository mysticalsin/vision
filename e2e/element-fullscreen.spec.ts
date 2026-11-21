import { expect, test, type Page } from '@playwright/test';
import {
  elementFullscreenShimInstalled,
  installElementFullscreenShim,
} from './helpers/element-fullscreen';

/**
 * The stand-in must not replace a fullscreen the browser already granted.
 * A fulfilled call that fullscreens some other element is success. Take over only when
 * the call is missing, throws, rejects, or leaves fullscreen empty.
 *
 * These run in the Playwright WebKit project. `npm test` does not launch a browser.
 */
async function withNativeFullscreen(page: Page, kind: 'other' | 'empty' | 'reject') {
  await page.addInitScript((mode: string) => {
    Element.prototype.requestFullscreen = function requestFullscreen() {
      if (mode === 'reject') return Promise.reject(new DOMException('no', 'NotSupportedError'));
      if (mode === 'other') {
        const other = document.createElement('div');
        other.id = 'other';
        document.documentElement.appendChild(other);
        Object.defineProperty(document, 'fullscreenElement', {
          configurable: true,
          get: () => other,
        });
      }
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
}

test.describe('element fullscreen stand-in', () => {
  test('leaves a different element the browser fullscreened', async ({ page }) => {
    const { flag, id } = await withNativeFullscreen(page, 'other');
    expect(flag).toBe(false);
    expect(id).toBe('other');
  });

  test('takes over when the browser fulfills the call and leaves fullscreen empty', async ({
    page,
  }) => {
    const { flag, id } = await withNativeFullscreen(page, 'empty');
    expect(flag).toBe(true);
    expect(id).toBe('box');
  });

  test('takes over when the browser rejects the call', async ({ page }) => {
    const { flag, id } = await withNativeFullscreen(page, 'reject');
    expect(flag).toBe(true);
    expect(id).toBe('box');
  });
});
