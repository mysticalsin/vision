import { describe, expect, it } from 'vitest';
import {
  critiqueLandingSurface,
  rgbCssToHex,
  verifyPackSwatch,
} from '../../packages/core/src/stories/landing-pack.js';

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= new URL(
  '../../.cache/ms-playwright',
  import.meta.url,
).pathname;

const { webkit } = await import('@playwright/test');
const { readComputedColor, readLandingSurface } = await import('./landing-observe');

describe('landing observation', () => {
  it('reads our own landing marks in the browser', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html>
        <div class="story-page" data-accent="#6600AE" data-highlight="#F8F060" data-font="Space Grotesk" data-motion="off">
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`);
      const observed = await readLandingSurface(page);
      const review = critiqueLandingSurface(observed, { customer: 'montu', reducedMotion: true });
      expect(review.passed).toBe(true);
      expect(observed.accent).toBe('#6600AE');
      await page.setContent('<p class="rule" style="border-bottom: 3px solid #F8F060">Mantu</p>');
      const computed = await readComputedColor(page, '.rule', 'border-bottom-color');
      const hex = rgbCssToHex(computed);
      expect(verifyPackSwatch('#F8F060', hex ?? '').passed).toBe(true);
    } finally {
      await browser.close();
    }
  }, 20_000);
});
