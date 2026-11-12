import { test, type Page } from '@playwright/test';

/**
 * Headless WebKit on this Linux image exposes MediaSource, but `isTypeSupported` rejects the
 * codecs hls.js needs, and `canPlayType('application/vnd.apple.mpegurl')` is empty. The player
 * then stays on "This browser cannot play the video" and never shows Play. A revoke or a
 * cleared session is also not noticed, because that player never asks for a grant. The same
 * tests fail on main `df6f62c4` in this environment. Chromium supports those codecs, so the
 * tests still run there. `E2E_WEBKIT_PLAYBACK=1` forces them to run. `E2E_WEBKIT_PLAYBACK=0` skips them.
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
    const scope = window as Window & { WebKitMediaSource?: typeof MediaSource };
    const mediaSource = window.MediaSource ?? scope.WebKitMediaSource;
    const codecs = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4;codecs=av01.0.01M.08',
      'video/mp4;codecs=vp09.00.50.08',
      'audio/mp4;codecs=mp4a.40.2',
      'audio/mp4;codecs=fLaC',
    ];
    const mse =
      typeof mediaSource?.isTypeSupported === 'function' &&
      codecs.some((mime) => mediaSource.isTypeSupported(mime));
    return native || mse;
  });
  test.skip(
    !canPlay,
    'This browser has neither a codec hls.js can play nor native HLS, so the player stays on "This browser cannot play the video".',
  );
}
