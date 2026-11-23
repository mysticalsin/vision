import type { Page } from '@playwright/test';

/**
 * Set on `window` only when the stand-in below actually takes over.
 * Chromium's own element fullscreen succeeds, so this stays unset there.
 */
export const ELEMENT_FULLSCREEN_SHIM_FLAG = '__visionElementFullscreenShim';

// A string, not a function: the runner rewrites a function before the page sees it, and that
// rewrite does not exist in the page. The browser must run this source unchanged.
const SHIM = `(() => {
  const flag = ${JSON.stringify(ELEMENT_FULLSCREEN_SHIM_FLAG)};
  const proto = Element.prototype;
  const nativeRequest = proto.requestFullscreen;
  const nativeWebkitRequest = proto.webkitRequestFullscreen;
  let current = null;
  let engaged = false;

  const active = () => document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
  const fire = () => {
    document.dispatchEvent(new Event('fullscreenchange'));
    document.dispatchEvent(new Event('webkitfullscreenchange'));
  };
  const engage = (el) => {
    current = el;
    if (!engaged) {
      engaged = true;
      window[flag] = true;
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        get: () => current,
      });
      Object.defineProperty(document, 'webkitFullscreenElement', {
        configurable: true,
        get: () => current,
      });
      document.exitFullscreen = () => {
        current = null;
        fire();
        return Promise.resolve();
      };
      document.webkitExitFullscreen = () => {
        current = null;
        fire();
      };
      proto.webkitRequestFullscreen = function webkitRequestFullscreen() {
        engage(this);
      };
    }
    fire();
  };

  proto.requestFullscreen = function requestFullscreen() {
    if (engaged) {
      engage(this);
      return Promise.resolve();
    }
    if (typeof nativeRequest !== 'function') {
      engage(this);
      return Promise.resolve();
    }
    try {
      const result = nativeRequest.call(this);
      return Promise.resolve(result).then(
        (value) => {
          if (!active()) engage(this);
          return value;
        },
        () => {
          engage(this);
        },
      );
    } catch {
      engage(this);
      return Promise.resolve();
    }
  };

  // The player uses this only when requestFullscreen is missing. A browser that has the
  // standard method keeps its own prefixed method.
  if (typeof nativeRequest !== 'function') {
    proto.webkitRequestFullscreen = function webkitRequestFullscreen() {
      if (engaged) {
        engage(this);
        return;
      }
      if (typeof nativeWebkitRequest === 'function') {
        try {
          nativeWebkitRequest.call(this);
        } catch {
          engage(this);
          return;
        }
          if (!active()) engage(this);
        return;
      }
      engage(this);
    };
  }
})();`;

/**
 * Gives a page a spec-shaped element fullscreen when the browser's own one does not work.
 *
 * Headless WebKit exposes `requestFullscreen` and may still refuse to fullscreen an element.
 * The script always calls the browser's method first. The stand-in runs only when that call
 * is missing, throws, rejects, or leaves fullscreen empty. A fulfilled call that fullscreens
 * any element, including a different one, stays as the browser left it. The flag is set only
 * when the stand-in takes over.
 */
export async function installElementFullscreenShim(page: Page): Promise<void> {
  await page.addInitScript(SHIM);
}

/** True when the stand-in took over. False in a browser whose own element fullscreen works. */
export function elementFullscreenShimInstalled(page: Page): Promise<boolean> {
  return page.evaluate((flag) => {
    return (window as unknown as Record<string, unknown>)[flag] === true;
  }, ELEMENT_FULLSCREEN_SHIM_FLAG);
}
