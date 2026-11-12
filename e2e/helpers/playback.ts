import { test, type Page } from '@playwright/test';

/**
 * Headless WebKit on this Linux image has neither Media Source Extensions nor native HLS
 * (`video.canPlayType('application/vnd.apple.mpegurl')` is empty). The player stays on
 * "This browser cannot play the video" and never shows Play. The same twelve tests fail on
 * main `df6f62c4` in this environment. Chromium has Media Source Extensions, so the tests
 * still run there. `E2E_WEBKIT_PLAYBACK=1` forces them to run. `E2E_WEBKIT_PLAYBACK=0` skips them.
 */
export async function skipIfNoHlsPlayback(page: Page): Promise<void> {
  const flag = process.env['E2E_WEBKIT_PLAYBACK'];
  if (flag === '1') return;
  if (flag === '0') {
    test.skip(true, 'E2E_WEBKIT_PLAYBACK=0: this run does not play HLS');
  }
  const canPlay = await page.evaluate(() => {
    const video = document.createElement('video');
    const native = video.canPlayType('application/vnd.apple.mpegurl') !== '';
    const mediaSource = window as Window & { ManagedMediaSource?: unknown };
    const mse =
      typeof MediaSource !== 'undefined' || typeof mediaSource.ManagedMediaSource !== 'undefined';
    return native || mse;
  });
  test.skip(
    !canPlay,
    'This browser has neither Media Source Extensions nor native HLS, so the player stays on "This browser cannot play the video".',
  );
}
