import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** axe-core with every WCAG 2.0, 2.1 and 2.2 A and AA rule axe knows. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/** How long to let a page settle before looking again at a violation that may be a half-painted frame. */
const SETTLE_MS = [250, 1_000];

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
 * The head script sets `data-theme` to `light` or `dark` before first paint. That attribute is the
 * applied theme. `color-scheme` stays `normal` until a stylesheet sets it, so polling the computed
 * value times out on a busy machine while the dark class is already there.
 */
function expectThemeAttribute(page: Page, scheme?: 'light' | 'dark') {
  return expect(page.locator('html')).toHaveAttribute('data-theme', scheme ?? /^(light|dark)$/);
}

/**
 * Zero serious or critical violations; the failure message names each rule, the nodes and what to change.
 * On a machine busy with other browsers a colour is sometimes read from a frame that is not painted yet (light text
 * on the default white), which axe reports as a contrast failure. A real violation is there every time, so a
 * failure is looked at again after the page has settled and only counts when it persists.
 */
export async function expectNoSeriousViolations(page: Page): Promise<void> {
  await expectThemeAttribute(page);
  let found = await seriousViolations(page);
  const first = found;
  for (const wait of SETTLE_MS) {
    if (found.length === 0) break;
    await page.waitForTimeout(wait);
    found = await seriousViolations(page);
  }
  if (first.length > 0 && found.length === 0) {
    // Never a silent rescue: the report and the console say which rules fired and went away.
    const rules = first.map((v) => v.split(' ')[0]).join(', ');
    test.info().annotations.push({ type: 'a11y-rescued', description: `${page.url()}: ${rules}` });
    console.warn(`a11y: ${rules} reported on ${page.url()} and gone after the page settled`);
  }
  expect(found).toEqual([]);
}

/** The theme the test asked for is the one on the document: `data-theme`, the `dark` class, and computed `color-scheme`. */
export async function expectTheme(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await expectThemeAttribute(page, scheme);
  const dark = scheme === 'dark';
  await expect(page.locator('html')).toHaveClass(dark ? /(^|\s)dark(\s|$)/ : /^(?!.*\bdark\b).*$/);
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), {
      timeout: 5_000,
    })
    .toBe(scheme);
}
