import { describe, expect, it } from 'vitest';
import {
  critiqueLandingSurface,
  fontHolds,
  rgbCssToHex,
  titleMotionHolds,
  verifyPackSwatch,
  viewportHolds,
} from '../../packages/core/src/stories/landing-pack.js';

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= new URL(
  '../../.cache/ms-playwright',
  import.meta.url,
).pathname;

const { webkit } = await import('@playwright/test');
const {
  readComputedAnimationName,
  readComputedColor,
  readComputedFont,
  readLandingSurface,
  readViewportWidth,
} = await import('./landing-observe');

describe('landing observation', () => {
  it('reads our own landing marks in the browser', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setViewportSize({ width: 390, height: 800 });
      await page.setContent(`<!doctype html>
        <div class="story-page" data-accent="#6600AE" data-highlight="#F8F060" data-font="Space Grotesk" data-motion="off" style="background-color:#17121A">
          <img class="story-mark-img" src="/brand/symbol-white.png" alt="">
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`);
      const observed = await readLandingSurface(page);
      const review = critiqueLandingSurface(
        { ...observed, background: rgbCssToHex(observed.background) ?? '' },
        { customer: 'montu', reducedMotion: true },
      );
      expect(review.passed).toBe(true);
      expect(observed.accent).toBe('#6600AE');
      expect(observed.width).toBe(390);
      await page.setContent('<p class="rule" style="border-bottom: 3px solid #F8F060">Mantu</p>');
      const computed = await readComputedColor(page, '.rule', 'border-bottom-color');
      const hex = rgbCssToHex(computed);
      expect(verifyPackSwatch('#F8F060', hex ?? '').passed).toBe(true);
      await page.setContent(
        '<h1 class="story-title" style="animation-name: story-rule">Mantu</h1>',
      );
      const moving = await readComputedAnimationName(page, '.story-title');
      expect(titleMotionHolds(moving, 'on')).toBe(true);
      await page.setContent('<h1 class="story-title" style="animation-name: none">Mantu</h1>');
      const still = await readComputedAnimationName(page, '.story-title');
      expect(titleMotionHolds(still, 'off')).toBe(true);
      await page.setViewportSize({ width: 390, height: 800 });
      expect(viewportHolds(await readViewportWidth(page))).toBe(true);
      await page.setContent(
        '<p class="mark" style="font-family: \'Space Grotesk\', sans-serif">Mantu</p>',
      );
      expect(fontHolds(await readComputedFont(page, '.mark'), 'Space Grotesk')).toBe(true);
    } finally {
      await browser.close();
    }
  }, 20_000);
});
