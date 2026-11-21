import type { PlaywrightWorkerArgs } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';
import { expectNoSeriousViolations } from './helpers/a11y';
import { deleteOwn, fixtureMark } from './helpers/fixture-mark';

test.use({ storageState: ADMIN_STATE });

async function adminApi(
  playwright: PlaywrightWorkerArgs['playwright'],
  baseURL: string | undefined,
) {
  const origin = baseURL ?? '';
  return playwright.request.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: { 'X-Vision-Request': '1', Origin: origin },
  });
}

test('a fact can be added, listed when overdue, and edited without losing the previous value', async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  const mark = fixtureMark(testInfo);
  const subject = `TEST legal name ${mark}`;
  const firstValue = `TEST Mantu Group ${mark}`;
  const nextValue = `TEST Mantu Group SAS ${mark}`;
  const admin = await adminApi(playwright, baseURL);
  const created: string[] = [];
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/bids/facts');
    await expect(page.getByRole('heading', { name: 'Company facts', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'New fact' })).toHaveCount(1);
    await page.getByRole('link', { name: 'New fact' }).click();
    await expect(page.getByRole('heading', { name: 'New fact' })).toBeVisible();
    await page.getByLabel('Subject').fill(subject);
    await page.getByLabel('Value').fill(firstValue);
    await page.getByLabel('Source').fill(`The legal name is ${firstValue}.`);
    await page.getByLabel('Review due').fill('2020-01-01');
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-facts/facts-new-1440-light.png',
        fullPage: true,
      });
    }
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByRole('heading', { name: subject })).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').pop() ?? '';
    expect(id).not.toBe('');
    created.push(id);
    await expect(page.getByText('Verified not yet')).toBeVisible();
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByText('Verified not yet')).toHaveCount(0);

    await page.getByLabel('Value').fill(nextValue);
    await page.getByLabel('Source').fill(`The legal name is ${nextValue}.`);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: 'Previous' })).toBeVisible();
    await expect(page.getByText(`Previous value ${firstValue}`)).toBeVisible();
    await expect(page.getByText('admin@mantu.com')).toBeVisible();
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-facts/facts-previous-1440-light.png',
        fullPage: true,
      });
    }

    await page.locator('#main').getByRole('link', { name: 'Company facts' }).click();
    await expect(page.getByRole('heading', { name: 'Overdue' })).toBeVisible();
    await expect(page.getByRole('link', { name: subject }).first()).toBeVisible();
    await expectNoSeriousViolations(page);
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-facts/facts-overdue-1440-light.png',
        fullPage: true,
      });
      await page.evaluate((value) => localStorage.setItem('vision-theme', value), 'dark');
      await page.setViewportSize({ width: 375, height: 800 });
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Overdue' })).toBeVisible();
      await page.screenshot({
        path: '.github/pr-assets/pr-facts/facts-overdue-375-dark.png',
        fullPage: true,
      });
    }
  } finally {
    await deleteOwn(admin, '/api/bids/facts', created);
    await admin.dispose();
  }
});

test('delete does not request the removed fact', async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const mark = fixtureMark(testInfo);
  const subject = `TEST delete quiet ${mark}`;
  const admin = await adminApi(playwright, baseURL);
  await page.goto('/bids/facts/new');
  await page.getByLabel('Subject').fill(subject);
  await page.getByLabel('Value').fill('TEST Mantu Group');
  await page.getByLabel('Source').fill('The legal name is TEST Mantu Group.');
  await page.getByLabel('Review due').fill('2026-06-01');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: subject })).toBeVisible();
  await expect(page).toHaveURL(/\/bids\/facts\/[^/]+$/);
  const id = new URL(page.url()).pathname.split('/').pop() ?? '';
  expect(id).not.toBe('');

  const seen: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === `/api/bids/facts/${id}` || path.startsWith(`/api/bids/facts/${id}/`)) {
      seen.push(`${request.method()} ${path}`);
    }
  });
  await page.clock.install();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete this fact' }).click();
  await expect(page.getByRole('heading', { name: 'Company facts', exact: true })).toBeVisible();
  // Past the 30s stale time, the retry cap, and a delayed refetch.
  await page.clock.fastForward(120_000);

  const deleteAt = seen.findIndex((line) => line.startsWith('DELETE '));
  expect(deleteAt, seen.join('\n')).toBeGreaterThanOrEqual(0);
  expect(seen.slice(deleteAt + 1), seen.join('\n')).toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
  await deleteOwn(admin, '/api/bids/facts', [id]);
  await admin.dispose();
});

test('delete asks, cancel keeps the fact, and confirm removes that fact', async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  const mark = fixtureMark(testInfo);
  const subject = `TEST delete me ${mark}`;
  const admin = await adminApi(playwright, baseURL);
  let id = '';
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/bids/facts/new');
    await page.getByLabel('Subject').fill(subject);
    await page.getByLabel('Value').fill('TEST Mantu Group');
    await page.getByLabel('Source').fill('The legal name is TEST Mantu Group.');
    await page.getByLabel('Review due').fill('2020-01-01');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: subject })).toBeVisible();
    id = new URL(page.url()).pathname.split('/').pop() ?? '';

    await page.getByRole('button', { name: 'Delete' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Delete this fact?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("This can't be undone.");
    await expectNoSeriousViolations(page);
    await page.screenshot({
      path: '/opt/cursor/artifacts/facts-delete-confirm-390-light.png',
      fullPage: true,
    });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: subject })).toBeVisible();
    id = new URL(page.url()).pathname.split('/').pop() ?? '';

    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete this fact' }).click();
    await expect(page.getByRole('heading', { name: 'Company facts', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: subject, exact: true })).toHaveCount(0);
    await page.screenshot({
      path: '/opt/cursor/artifacts/facts-delete-after-390-light.png',
      fullPage: true,
    });
  } finally {
    await deleteOwn(admin, '/api/bids/facts', id ? [id] : []);
    await admin.dispose();
  }
});

test('the register fits at 375, 768 and 1440', async ({ page }) => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/bids/facts');
      await page.evaluate((value) => localStorage.setItem('vision-theme', value), theme);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Company facts', exact: true })).toBeVisible();
      const region = page.getByTestId('facts-page');
      const overflow = await region.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow, `${theme} ${width}`).toBeLessThanOrEqual(1);
      const box = await region.boundingBox();
      expect(box, `${theme} ${width}`).not.toBeNull();
      if (!box) continue;
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    }
  }
});
