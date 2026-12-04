import { expect, type Page } from '@playwright/test';

/**
 * Emulates a tab being hidden or shown. Playwright keeps every page visible, so this sets
 * `document.visibilityState` and fires `visibilitychange` on the document, which is the event a
 * real hide and show produces. The event does not bubble to the window.
 */
export async function emulatePageVisibility(
  page: Page,
  state: 'hidden' | 'visible',
): Promise<void> {
  const seen = await page.evaluate((visibilityState: 'hidden' | 'visible') => {
    const hidden = visibilityState === 'hidden';
    const define = (target: object, name: string, value: string | boolean) => {
      Object.defineProperty(target, name, { configurable: true, get: () => value });
    };
    try {
      define(document, 'visibilityState', visibilityState);
      define(document, 'hidden', hidden);
    } catch {
      define(Document.prototype, 'visibilityState', visibilityState);
      define(Document.prototype, 'hidden', hidden);
    }
    document.dispatchEvent(new Event('visibilitychange'));
    return document.visibilityState;
  }, state);
  expect(seen).toBe(state);
}
