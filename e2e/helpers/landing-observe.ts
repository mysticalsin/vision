import type { Page } from '@playwright/test';

export interface ReadLandingSurface {
  accent: string;
  highlight: string;
  font: string;
  motion: 'on' | 'off';
  animation: string;
  width: number;
  columns: string;
  /** Computed background colour, such as `rgb(23, 18, 26)`. */
  background: string;
  mark: string | null;
  regions: string[];
}

/** A computed CSS colour from our own page, such as `rgb(248, 240, 96)`. */
export async function readComputedColor(
  page: Page,
  selector: string,
  property: string,
): Promise<string> {
  const value = await page.locator(selector).evaluate((element, name) => {
    return getComputedStyle(element).getPropertyValue(name);
  }, property);
  return value.trim();
}

/** The computed font stack on our own page. */
export async function readComputedFont(page: Page, selector: string): Promise<string> {
  const value = await page.locator(selector).evaluate((element) => {
    return getComputedStyle(element).fontFamily;
  });
  return value.trim();
}

/** The viewport width of our own page. */
export async function readViewportWidth(page: Page): Promise<number> {
  return page.evaluate(() => window.innerWidth);
}

/** The computed animation name on our own page. */
export async function readComputedAnimationName(page: Page, selector: string): Promise<string> {
  const value = await page.locator(selector).evaluate((element) => {
    return getComputedStyle(element).animationName;
  });
  return value.trim();
}

/** Read the landing marks from our own page. This does not open another site. */
export async function readLandingSurface(page: Page): Promise<ReadLandingSurface> {
  return page.locator('.story-page').evaluate((root) => {
    const title = root.querySelector('.story-title');
    const animation = title ? getComputedStyle(title).animationName : 'none';
    const running = animation
      .split(',')
      .map((name) => name.trim())
      .some((name) => name !== '' && name !== 'none');
    const motion = running ? 'on' : 'off';
    const highlight = title ? getComputedStyle(title).borderBottomColor : '';
    const mark = root.querySelector('.story-mark-img')?.getAttribute('src') ?? null;
    const hero = root.querySelector('.story-hero');
    const columns = hero ? getComputedStyle(hero).gridTemplateColumns : 'none';
    const regions = [...root.querySelectorAll('[data-region]')].map(
      (node) => node.getAttribute('data-region') ?? '',
    );
    return {
      accent: getComputedStyle(root).getPropertyValue('--story-accent').trim(),
      highlight,
      font: getComputedStyle(root).fontFamily,
      motion,
      animation,
      width: window.innerWidth,
      columns,
      background: getComputedStyle(root).backgroundColor,
      mark,
      regions,
    };
  });
}
