import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** axe-core with every WCAG 2.0, 2.1 and 2.2 A and AA rule axe knows. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/** Waits for the page's finite animations and transitions to end (a spinner never does, so it is not awaited). */
const settle = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );

async function seriousViolations(page: Page): Promise<string[]> {
  await settle(page);
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map(
      (v) =>
        `${v.id} (${v.impact}): ${v.nodes.map((n) => `${n.target.join(' ')} ${n.html}\n${n.failureSummary ?? ''}`).join('\n')}`,
    );
}

/**
 * Zero serious or critical violations; the failure message names each rule, the nodes and what to change.
 * One measurement, after finite animations have finished. A contrast miss is a real miss.
 */
export async function expectNoSeriousViolations(page: Page): Promise<void> {
  // The theme class can be on before the stylesheet. Measure only once the body
  // colour is the theme colour, not the default white page.
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toMatch(/^rgb\((?:23, 18, 26|244, 241, 246)\)$/);
  expect(await seriousViolations(page)).toEqual([]);
}

/**
 * The theme on screen: the class, the scheme, and the body colour from the stylesheet.
 * The class can be set before the stylesheet arrives. Until the body colour is the
 * theme colour, contrast is scored against the default white page.
 */
export async function expectTheme(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  const dark = scheme === 'dark';
  await expect(page.locator('html')).toHaveClass(dark ? /(^|\s)dark(\s|$)/ : /^(?!.*\bdark\b).*$/);
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe(dark ? 'rgb(23, 18, 26)' : 'rgb(244, 241, 246)');
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), {
      timeout: 5_000,
    })
    .toBe(scheme);
}
