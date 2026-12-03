import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Page } from '@playwright/test';
import {
  composePage,
  landingSourceNote,
  storySource,
} from '../../packages/core/src/stories/landing.js';
import {
  contrastHolds,
  contrastRatio,
  critiqueLandingSurface,
  fontHolds,
  rgbCssToHex,
  runLandingFactory,
  recordTitleMotion,
  reconLandingType,
  surveyLanding,
  titleMotionHolds,
  verifyPackSwatch,
  viewportHolds,
} from '../../packages/core/src/stories/landing-pack.js';
import {
  reconLandingHero,
  reconLandingIdentity,
  reconLandingSurfaces,
} from '../../packages/core/src/stories/web-rea.js';

const landingCss = readFileSync(
  new URL('../../apps/web/src/styles/landings.css', import.meta.url),
  'utf8',
);

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= new URL(
  '../../.cache/ms-playwright',
  import.meta.url,
).pathname;

/** WebKit reports color-mix as color(srgb). Those channels are 0–1 sRGB. */
function flatColor(value: string): string {
  const trimmed = value.trim();
  const match = /^color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)/.exec(trimmed);
  if (!match) return value;
  if (/^color\(srgb\s+[0-9.]+\s+[0-9.]+\s+[0-9.]+\s*\//.test(trimmed)) return trimmed;
  const channels = [match[1], match[2], match[3]].map((channel) =>
    Math.round(Number(channel) * 255),
  );
  return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`;
}

const { webkit } = await import('@playwright/test');
const {
  readComputedAnimationName,
  readComputedColor,
  readComputedFont,
  readLandingSurface,
  readTitleMotion,
  readViewportWidth,
} = await import('./landing-observe');

describe('landing observation', () => {
  it('reads our own landing marks in the browser', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setViewportSize({ width: 390, height: 800 });
      await page.setContent(`<!doctype html>
        <div class="story-page" data-accent="#FFFFFF" data-highlight="#FFFFFF" data-font="Arial" data-motion="on" style="background-color:#17121A; --story-accent:#6600AE; font-family:'Space Grotesk', sans-serif">
          <img class="story-mark-img" src="/brand/symbol-white.png" alt="">
          <section class="story-hero" style="display:grid"></section>
          <h1 class="story-title" style="border-bottom: 3px solid #F8F060">Mantu</h1>
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`);
      const observed = await readLandingSurface(page);
      const review = runLandingFactory({
        customer: 'mantu',
        reducedMotion: true,
        observed,
      });
      expect(review.passed).toBe(true);
      expect(observed.motion).toBe('off');
      await page.setContent(`<!doctype html>
        <div class="story-page" data-accent="#6600AE" data-highlight="#F8F060" data-font="Space Grotesk" data-motion="off" style="background-color:#17121A; --story-accent:#6600AE; font-family:'Space Grotesk', sans-serif">
          <img class="story-mark-img" src="/brand/symbol-white.png" alt="">
          <h1 class="story-title" style="border-bottom: 3px solid #111111">Mantu</h1>
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`);
      const lied = await readLandingSurface(page);
      const liedReview = runLandingFactory({
        customer: 'mantu',
        reducedMotion: true,
        observed: lied,
      });
      expect(liedReview.passed).toBe(false);
      expect(liedReview.findings.join('\n')).toContain('Highlight');
      await page.setContent(`<!doctype html>
        <div class="story-page" data-accent="#6600AE" data-highlight="#FFFFFF" data-font="Space Grotesk" data-motion="off" style="background-color:#17121A; --story-accent:#111111; font-family:'Space Grotesk', sans-serif">
          <img class="story-mark-img" src="/brand/symbol-white.png" alt="">
          <h1 class="story-title" style="border-bottom: 3px solid #F8F060">Mantu</h1>
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`);
      const painted = await readLandingSurface(page);
      const paintedReview = critiqueLandingSurface(
        {
          ...painted,
          background: rgbCssToHex(painted.background) ?? '',
          highlight: rgbCssToHex(painted.highlight) ?? '',
        },
        { customer: 'mantu', reducedMotion: true },
      );
      expect(paintedReview.passed).toBe(false);
      expect(paintedReview.findings.join('\n')).toContain('Accent');
      await page.setContent(`<!doctype html>
        <div class="story-page" data-accent="#FFFFFF" data-highlight="#FFFFFF" data-font="Space Grotesk" data-motion="off" style="background-color:#17121A; --story-accent:#6600AE; font-family:Arial, sans-serif">
          <img class="story-mark-img" src="/brand/symbol-white.png" alt="">
          <h1 class="story-title" style="border-bottom: 3px solid #F8F060">Mantu</h1>
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`);
      const typed = await readLandingSurface(page);
      const typedReview = critiqueLandingSurface(
        {
          ...typed,
          background: rgbCssToHex(typed.background) ?? '',
          highlight: rgbCssToHex(typed.highlight) ?? '',
        },
        { customer: 'mantu', reducedMotion: true },
      );
      expect(typedReview.passed).toBe(false);
      expect(typedReview.findings.join('\n')).toContain('Font');
      await page.setContent(`<!doctype html>
        <div class="story-page" data-accent="#FFFFFF" data-highlight="#FFFFFF" data-font="Arial" data-motion="off" style="background-color:#17121A; --story-accent:#6600AE; font-family:'Space Grotesk', sans-serif">
          <img class="story-mark-img" src="/brand/symbol-white.png" alt="">
          <h1 class="story-title" style="border-bottom: 3px solid #F8F060">Mantu</h1>
          <div class="story-hero" style="display:grid; grid-template-columns: 100px 100px"></div>
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`);
      const split = await readLandingSurface(page);
      const splitReview = critiqueLandingSurface(
        {
          ...split,
          background: rgbCssToHex(split.background) ?? '',
          highlight: rgbCssToHex(split.highlight) ?? '',
        },
        { customer: 'mantu', reducedMotion: true },
      );
      expect(splitReview.passed).toBe(false);
      expect(splitReview.findings.join('\n')).toContain('column');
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

  it('does not finish a landing until each pack width has been read', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      const html = `<!doctype html>
        <div class="story-page" style="background-color:#17121A; --story-accent:#6600AE; font-family:'Space Grotesk', sans-serif">
          <img class="story-mark-img" src="/brand/symbol-white.png" alt="">
          <section class="story-hero" style="display:grid"></section>
          <h1 class="story-title" style="border-bottom: 3px solid #F8F060">Mantu</h1>
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`;
      const readings = [];
      for (const width of [390, 768, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await page.setContent(html);
        readings.push(await readLandingSurface(page));
      }
      const made = surveyLanding({
        customer: 'mantu',
        reducedMotion: true,
        readings,
      });
      expect(made.passed, made.findings.join('\n')).toBe(true);
      expect(made.recon.widths).toEqual([390, 768, 1280]);
      expect(made.page.name).toBe('Mantu');
      const desktop = surveyLanding({
        customer: 'mantu',
        reducedMotion: true,
        readings: readings.filter((reading) => reading.width === 1280),
      });
      expect(desktop.passed).toBe(false);
      expect(desktop.findings.join('\n')).toContain('width');
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('reads the title rule timing from our own stylesheet', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.setContent(`<!doctype html><style>${landingCss}</style>
        <div class="story-page" data-motion="on">
          <h1 class="story-title">Mantu</h1>
        </div>`);
      const moving = await readTitleMotion(page);
      const made = recordTitleMotion({
        customer: 'mantu',
        reducedMotion: false,
        duration: moving.duration,
        easing: moving.easing,
      });
      expect(made.passed, `${moving.duration} ${moving.easing}`).toBe(true);
      expect(made.page.name).toBe('Mantu');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setContent(`<!doctype html><style>${landingCss}</style>
        <div class="story-page" data-motion="off">
          <h1 class="story-title">Mantu</h1>
        </div>`);
      const quiet = await readTitleMotion(page);
      const still = recordTitleMotion({
        customer: 'mantu',
        reducedMotion: true,
        duration: quiet.duration,
        easing: quiet.easing,
      });
      expect(still.passed, `${quiet.duration} ${quiet.easing}`).toBe(true);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.setContent(`<!doctype html><style>${landingCss}</style>
        <div class="story-page" data-motion="on">
          <h1 class="story-title" style="animation-duration: 2s; animation-timing-function: linear">Mantu</h1>
        </div>`);
      const lied = await readTitleMotion(page);
      const drifted = recordTitleMotion({
        customer: 'mantu',
        reducedMotion: false,
        duration: lied.duration,
        easing: lied.easing,
      });
      expect(drifted.passed, `${lied.duration} ${lied.easing}`).toBe(false);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('keeps the kicker and the flag readable on the paper', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      for (const customer of ['amaris', 'mantu', '']) {
        const marked = customer === '' ? '' : ` data-customer="${customer}"`;
        await page.setContent(`<!doctype html><style>${landingCss}</style>
          <div class="story-page"${marked}>
            <p class="story-kicker">Work with the customer</p>
            <p class="story-flag">Not anonymized</p>
          </div>`);
        const paper = await readComputedColor(page, '.story-page', 'background-color');
        const kicker = await readComputedColor(page, '.story-kicker', 'color');
        const flag = await readComputedColor(page, '.story-flag', 'color');
        const name = customer === '' ? 'default' : customer;
        expect(contrastHolds(kicker, paper), `${name} kicker ${kicker} on ${paper}`).toBe(true);
        expect(contrastHolds(flag, paper), `${name} flag ${flag} on ${paper}`).toBe(true);
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('keeps the outcome rule visible on the paper', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      for (const customer of ['amaris', 'mantu', '']) {
        const marked = customer === '' ? '' : ` data-customer="${customer}"`;
        await page.setContent(`<!doctype html><style>${landingCss}</style>
          <div class="story-page"${marked}>
            <p class="story-outcome">They send this page.</p>
          </div>`);
        const paper = await readComputedColor(page, '.story-page', 'background-color');
        const rule = await readComputedColor(page, '.story-outcome', 'border-left-color');
        const name = customer === '' ? 'default' : customer;
        expect(contrastHolds(rule, paper), `${name} outcome ${rule} on ${paper}`).toBe(true);
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('keeps the tracking sheet from covering the page', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      const sheets = [
        `<div class="story-cookie" role="dialog">
          <h2>Accept tracking?</h2>
          <p>This page can record that you opened it. That happens only if you accept. Refuse, and no tracking cookie is stored.</p>
          <div class="story-cookie-actions"><button type="button">Refuse</button><button type="button">Accept</button></div>
        </div>`,
        `<form class="story-cookie">
          <label for="landing-visitor-name">Your name</label>
          <input id="landing-visitor-name" class="story-name-field">
          <p>The person who sent this page can see this name.</p>
          <button type="submit">Save my name</button>
        </form>`,
      ];
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 800 });
        for (const sheet of sheets) {
          await page.setContent(`<!doctype html><style>${landingCss}</style>
            <div class="story-page" data-customer="amaris" data-sheet="open">${sheet}</div>`);
          const clearance = await page.evaluate(() => {
            const dock = document.querySelector('.story-cookie');
            const root = document.querySelector('.story-page');
            if (!dock || !root) return { ok: false, pad: 0, need: 0 };
            const box = dock.getBoundingClientRect();
            const bottom = Number.parseFloat(getComputedStyle(dock).bottom) || 0;
            const pad = Number.parseFloat(getComputedStyle(root).paddingBottom) || 0;
            const need = box.height + bottom;
            return { ok: pad >= need, pad, need };
          });
          expect(clearance.ok, `${width}px pad ${clearance.pad} need ${clearance.need}`).toBe(true);
        }
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('keeps landing links readable on the paper', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setViewportSize({ width: 390, height: 800 });
      const customers = ['amaris', 'mantu', ''] as const;
      for (const customer of customers) {
        const attr = customer === '' ? '' : ` data-customer="${customer}"`;
        await page.setContent(`<!doctype html><style>
          :root { --link: #6600ae; }
          a, a:link, a:visited { color: var(--link); }
          ${landingCss}
        </style>
          <div class="story-page"${attr}>
            <a class="story-skip" href="#story">Skip to the story</a>
            <p class="story-note"><a href="/api/public/d/tok/pptx">PowerPoint</a></p>
          </div>`);
        const name = customer === '' ? 'default' : customer;
        const paper = await readComputedColor(page, '.story-page', 'background-color');
        const link = await readComputedColor(page, '.story-note a', 'color');
        expect(contrastHolds(link, paper), `${name} link ${link} on ${paper}`).toBe(true);
        const skipInk = await readComputedColor(page, '.story-skip', 'color');
        const skipPaper = await readComputedColor(page, '.story-skip', 'background-color');
        expect(contrastHolds(skipInk, skipPaper), `${name} skip ${skipInk} on ${skipPaper}`).toBe(
          true,
        );
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('keeps the focus ring visible on the page and on the sheet', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setViewportSize({ width: 390, height: 800 });
      for (const customer of ['amaris', 'mantu'] as const) {
        await page.setContent(`<!doctype html><style>
          :root { --ring: #6600ae; }
          :focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
          ${landingCss}
        </style>
          <div class="story-page" data-customer="${customer}" data-sheet="open">
            <p class="story-note"><a id="file" href="/api/public/d/tok/pptx">PowerPoint</a></p>
            <form class="story-cookie">
              <input id="landing-visitor-name" class="story-name-field">
            </form>
          </div>`);
        await page.locator('#file').focus();
        const paper = await readComputedColor(page, '.story-page', 'background-color');
        const linkRing = await readComputedColor(page, '#file', 'outline-color');
        const linkStyle = await readComputedColor(page, '#file', 'outline-style');
        const linkRatio = contrastRatio(linkRing, paper);
        expect(linkStyle, `${customer} link outline`).toBe('solid');
        expect(
          linkRatio !== null && linkRatio >= 3,
          `${customer} link ring ${linkRing} on ${paper} (${linkRatio})`,
        ).toBe(true);
        await page.locator('#landing-visitor-name').focus();
        const sheet = await readComputedColor(page, '.story-cookie', 'background-color');
        const fieldRing = await readComputedColor(page, '#landing-visitor-name', 'outline-color');
        const fieldStyle = await readComputedColor(page, '#landing-visitor-name', 'outline-style');
        const fieldRatio = contrastRatio(fieldRing, sheet);
        expect(fieldStyle, `${customer} name outline`).toBe('solid');
        expect(
          fieldRatio !== null && fieldRatio >= 3,
          `${customer} name ring ${fieldRing} on ${sheet} (${fieldRatio})`,
        ).toBe(true);
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('keeps the work row line visible on the paper', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setViewportSize({ width: 390, height: 800 });
      for (const customer of ['amaris', 'mantu', ''] as const) {
        const attr = customer === '' ? '' : ` data-customer="${customer}"`;
        await page.setContent(`<!doctype html><style>${landingCss}</style>
          <div class="story-page"${attr}>
            <ol class="story-work"><li><span class="story-index">01</span><p>One sentence.</p></li></ol>
          </div>`);
        const row = await page.evaluate(() => {
          const item = document.querySelector('.story-work li');
          const root = document.querySelector('.story-page');
          if (!item || !root) return { width: 0, line: '', paper: '' };
          const style = getComputedStyle(item);
          return {
            width: Number.parseFloat(style.borderTopWidth) || 0,
            line: style.borderTopColor,
            paper: getComputedStyle(root).backgroundColor,
          };
        });
        const name = customer === '' ? 'default' : customer;
        if (row.width === 0) continue;
        const ratio = contrastRatio(row.line, row.paper);
        expect(
          ratio !== null && ratio >= 3,
          `${name} line ${row.line} on ${row.paper} (${ratio})`,
        ).toBe(true);
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('keeps the tracking sheet controls visible on the sheet', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setViewportSize({ width: 390, height: 800 });
      for (const customer of ['amaris', 'mantu'] as const) {
        await page.setContent(`<!doctype html><style>${landingCss}</style>
          <div class="story-page" data-customer="${customer}" data-sheet="open">
            <form class="story-cookie">
              <input id="landing-visitor-name" class="story-name-field">
              <button type="button" class="story-refuse">Refuse</button>
            </form>
          </div>`);
        const sheet = await readComputedColor(page, '.story-cookie', 'background-color');
        for (const selector of ['.story-name-field', '.story-refuse']) {
          const edge = await readComputedColor(page, selector, 'border-top-color');
          const width = await page.locator(selector).evaluate((element) => {
            return Number.parseFloat(getComputedStyle(element).borderTopWidth) || 0;
          });
          const ratio = contrastRatio(edge, sheet);
          expect(width, `${customer} ${selector} border`).toBeGreaterThan(0);
          expect(
            ratio !== null && ratio >= 3,
            `${customer} ${selector} ${edge} on ${sheet} (${ratio})`,
          ).toBe(true);
        }
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('keeps the film caption readable on the plate', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setViewportSize({ width: 390, height: 800 });
      for (const customer of ['amaris', 'mantu', ''] as const) {
        const attr = customer === '' ? '' : ` data-customer="${customer}"`;
        await page.setContent(`<!doctype html><style>${landingCss}</style>
          <div class="story-page"${attr}>
            <div class="story-films"><figure class="story-film"><figcaption>Talk to Data</figcaption></figure></div>
          </div>`);
        const caption = flatColor(await readComputedColor(page, '.story-film figcaption', 'color'));
        const plate = flatColor(await readComputedColor(page, '.story-films', 'background-color'));
        const ratio = contrastRatio(caption, plate);
        const name = customer === '' ? 'default' : customer;
        expect(
          contrastHolds(caption, plate),
          `${name} caption ${caption} on ${plate} (${ratio})`,
        ).toBe(true);
      }
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('reads the film, the work, and the story from our own page', async () => {
    const composed = composePage({ customer: 'mantu', story: storySource(null) });
    expect(composed).not.toBeNull();
    if (!composed) return;
    const story = composed.sections.find((section) => section.kind === 'story');
    const outcome = composed.sections.find((section) => section.kind === 'outcome');
    const work = composed.sections.filter((section) => section.kind === 'work');
    const film = composed.videos[0]?.src ?? '';
    const workList = (lines: readonly string[]) =>
      lines
        .map(
          (body, index) =>
            `<li><span>${String(index + 1).padStart(2, '0')}</span><p>${body}</p></li>`,
        )
        .join('');
    const html = (lie: boolean) => `<!doctype html>
      <div class="story-page">
        <div class="story-films" data-region="film">
          <figure class="story-film"><video src="${lie ? '/landings/amaris.mp4' : film}"></video></figure>
        </div>
        <section data-region="work"><ol>${workList(lie ? ['A different engagement.'] : work.map((item) => item.body))}</ol></section>
        <section data-region="story">
          <h2>${lie ? 'Other title' : (story?.heading ?? '')}</h2>
          <p class="story-summary">${lie ? 'Other summary' : (story?.body ?? '')}</p>
          <p class="story-outcome">${lie ? 'Other outcome' : (outcome?.body ?? '')}</p>
        </section>
      </div>`;
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(html(false));
      const observed = await readLandingSurface(page);
      const review = reconLandingSurfaces(composed, observed);
      expect(review.passed, review.findings.join('\n')).toBe(true);
      await page.setContent(html(true));
      const lied = reconLandingSurfaces(composed, await readLandingSurface(page));
      expect(lied.passed).toBe(false);
      expect(lied.findings).toEqual([
        'The film on the page does not match the landing.',
        'The work on the page does not match the landing.',
        'The story on the page does not match the landing.',
      ]);
      await page.setContent(`<!doctype html>
        <div class="story-page">
          <div data-region="film"></div>
          <div data-region="work"></div>
          <div data-region="story"></div>
        </div>`);
      const empty = reconLandingSurfaces(composed, await readLandingSurface(page));
      expect(empty.passed).toBe(false);
      expect(empty.findings).toHaveLength(3);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('reads the headline, the lede, and the hero kicker from our own page', async () => {
    const composed = composePage({ customer: 'mantu', story: storySource(null) });
    expect(composed).not.toBeNull();
    if (!composed) return;
    const kicker = composed.name === '' ? '' : `Work with ${composed.name}`;
    const html = (lie: boolean) => `<!doctype html>
      <div class="story-page">
        <section data-region="story"><p class="story-kicker">Success story</p></section>
        <section class="story-hero">
          <p class="story-kicker">${lie ? 'Work with Amaris' : kicker}</p>
          <h1 class="story-title">${lie ? 'A different headline' : composed.headline}</h1>
          <p class="story-lede">${lie ? 'A different lede' : composed.lede}</p>
        </section>
      </div>`;
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(html(false));
      const review = reconLandingHero(composed, await readLandingSurface(page));
      expect(review.passed, review.findings.join('\n')).toBe(true);
      await page.setContent(html(true));
      const lied = reconLandingHero(composed, await readLandingSurface(page));
      expect(lied.findings).toEqual([
        'The headline on the page does not match the landing.',
        'The lede on the page does not match the landing.',
        'The kicker on the page does not match the landing.',
      ]);
      await page.setContent('<div class="story-page"><section class="story-hero"></section></div>');
      const empty = reconLandingHero(composed, await readLandingSurface(page));
      expect(empty.passed).toBe(false);
      expect(empty.findings).toHaveLength(3);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('reads the flag, the prepared line, and the source from our own page', async () => {
    const composed = composePage({ customer: 'mantu', story: storySource(null) });
    expect(composed).not.toBeNull();
    if (!composed) return;
    const source = landingSourceNote(composed.origin);
    const html = (lie: boolean) => `<!doctype html>
      <div class="story-page">
        <p class="story-flag">${lie ? 'Anonymized' : 'Not anonymized'}</p>
        <p class="story-prepared">${lie ? 'Prepared with someone else' : 'Prepared with Vision'}</p>
        <p class="story-note">${lie ? 'Stories on this page were pulled from somewhere else.' : source}</p>
        <p class="story-note">Watermark ada@example.com</p>
      </div>`;
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(html(false));
      const review = reconLandingIdentity(composed, await readLandingSurface(page));
      expect(review.passed, review.findings.join('\n')).toBe(true);
      await page.setContent(html(true));
      const lied = reconLandingIdentity(composed, await readLandingSurface(page));
      expect(lied.findings).toEqual([
        'The flag on the page does not match the landing.',
        'The prepared line on the page does not match the landing.',
        'The source on the page does not match the landing.',
      ]);
      await page.setContent('<div class="story-page"></div>');
      const blank = reconLandingIdentity(composed, await readLandingSurface(page));
      expect(blank.passed).toBe(false);
      expect(blank.findings).toHaveLength(3);
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('reads the ink, the muted ink, and the accent ink from our own stylesheet', async () => {
    const html = (customer: string) => `<!doctype html><style>${landingCss}</style>
      <div class="story-page"${customer === '' ? '' : ` data-customer="${customer}"`}>
        <p class="story-lede">Opening</p>
        <button class="story-accept" type="button">Open</button>
      </div>`;
    const read = async (page: Page) => ({
      ink: await readComputedColor(page, '.story-page', 'color'),
      muted: await readComputedColor(page, '.story-lede', 'color'),
      accentInk: await readComputedColor(page, '.story-accept', 'color'),
    });
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(html('mantu'));
      const review = reconLandingType('mantu', await read(page));
      expect(review.passed, review.findings.join('\n')).toBe(true);
      await page.setContent(html('amaris'));
      const other = reconLandingType('mantu', await read(page));
      expect(other.findings).toEqual([
        'The muted ink does not match the pack.',
        'The accent ink does not match the pack.',
      ]);
      await page.setContent(html(''));
      const plain = reconLandingType('mantu', await read(page));
      expect(plain.findings).toEqual([
        'The ink does not match the pack.',
        'The muted ink does not match the pack.',
        'The accent ink does not match the pack.',
      ]);
    } finally {
      await browser.close();
    }
  }, 20_000);
});
