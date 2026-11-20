import { webkit } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { elementFullscreenShimInstalled, installElementFullscreenShim } from './element-fullscreen';

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= new URL(
  '../../.cache/ms-playwright',
  import.meta.url,
).pathname;

/**
 * The stand-in must not replace a fullscreen the browser already granted.
 * A fulfilled call that fullscreens some other element is success. Take over only when
 * the call is missing, throws, rejects, or leaves fullscreen empty.
 */
async function withNativeFullscreen(kind: 'other' | 'empty' | 'reject') {
  // These three root checks need Playwright WebKit: `npx playwright install webkit`.
  const browser = await webkit.launch().catch((err: unknown) => {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`WebKit is not installed. Run: npx playwright install webkit\n${detail}`);
  });
  const page = await browser.newPage();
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
  await browser.close();
  return { flag, id };
}

describe('element fullscreen stand-in', () => {
  it('leaves a different element the browser fullscreened', async () => {
    const { flag, id } = await withNativeFullscreen('other');
    expect(flag).toBe(false);
    expect(id).toBe('other');
  });

  it('takes over when the browser fulfills the call and leaves fullscreen empty', async () => {
    const { flag, id } = await withNativeFullscreen('empty');
    expect(flag).toBe(true);
    expect(id).toBe('box');
  });

  it('takes over when the browser rejects the call', async () => {
    const { flag, id } = await withNativeFullscreen('reject');
    expect(flag).toBe(true);
    expect(id).toBe('box');
  });
});
