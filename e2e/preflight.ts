// Runs before `npm run e2e:ci`. Playwright's Linux WebKit decodes the production MPEG-TS rendition
// (H.264 High + AAC-LC) with the host's GStreamer plugins. Without them the suite does not skip: it
// fails here, before the servers start, and names the install commands.
// The browser cache is the repo one from playwright.config.ts. The path has to be set before
// Playwright is imported: a static import would resolve the default cache first.
import { PRODUCTION_CODEC, webkitCodecFailure } from './helpers/webkit-codecs';

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= new URL(
  '../.cache/ms-playwright',
  import.meta.url,
).pathname;

const { webkit } = await import('@playwright/test');

const browser = await webkit.launch().catch((err: unknown) => {
  const detail = err instanceof Error ? err.message : String(err);
  console.error(webkitCodecFailure({ canPlayType: '', mseSupported: false }));
  console.error(detail);
  process.exit(1);
});

try {
  const page = await browser.newPage();
  await page.goto('about:blank');
  const probe = await page.evaluate((codec: string) => {
    const video = document.createElement('video');
    const scope = globalThis as typeof globalThis & {
      ManagedMediaSource?: { isTypeSupported(type: string): boolean };
      MediaSource?: { isTypeSupported(type: string): boolean };
    };
    const mse = scope.ManagedMediaSource ?? scope.MediaSource;
    return {
      canPlayType: video.canPlayType(codec),
      mseSupported: typeof mse?.isTypeSupported === 'function' ? mse.isTypeSupported(codec) : false,
    };
  }, PRODUCTION_CODEC);
  const failure = webkitCodecFailure(probe);
  if (failure) {
    console.error(failure);
    process.exit(1);
  }
} finally {
  await browser.close();
}
