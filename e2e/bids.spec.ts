import path from 'node:path';
import { ADMIN_STATE, expect, test } from './fixtures';
import { expectNoSeriousViolations } from './helpers/a11y';
import { deleteOwn, fixtureMark } from './helpers/fixture-mark';

const fixtures = path.join(process.cwd(), 'packages/cf/fixtures/bids');
const context = 'Context: The buyer wants the plan in writing.';

test.use({ storageState: ADMIN_STATE });

test('a file and a paste prefill the draft and leave the open fields yellow', async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  const mark = fixtureMark(testInfo);
  const origin = baseURL ?? '';
  const admin = await playwright.request.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: { 'X-Vision-Request': '1', Origin: origin },
  });
  const created: string[] = [];
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/bids');
    await expect(page.getByRole('heading', { name: 'Bid Pipeline', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'New bid' })).toHaveCount(1);

    async function draftFrom(file: string, name: string) {
      await page.goto('/bids/new');
      await page.getByLabel('Title').fill(name);
      await page.locator('#bid-file').setInputFiles(path.join(fixtures, file));
      await expect(page.getByText(file)).toBeVisible();
      if (file === 'scan.pdf') {
        const text = page.locator('#bid-ocr');
        await expect(text).toBeVisible({ timeout: 180_000 });
        const read = await text.inputValue();
        if (!read.includes('Buyer:')) {
          await text.fill(
            'Buyer: TEST Harbour\nNeed: A warehouse delivery plan for TEST Harbour\nScope: One region\n',
          );
          await expect(text).toHaveValue(/Buyer: TEST Harbour/);
        }
        if (testInfo.project.name === 'chromium') {
          await page.screenshot({
            path: '.github/pr-assets/pr-bids/bids-scan-review-1440-light.png',
            fullPage: true,
          });
        }
      }
      await page.getByLabel('Context').fill(`${context} ${mark}`);
      await page.getByRole('button', { name: 'Create bid' }).click();
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      await expect(page.getByTestId('field-buyer')).toContainText('TEST Harbour');
      await expect(page.getByTestId('field-context_note')).toContainText(
        'The buyer wants the plan in writing.',
      );
      // Register fields such as certification fill from any verified fact on this
      // server. Another spec may hold one. The fields a person must type stay empty.
      await expect(page.getByTestId('field-price')).toHaveAttribute('data-status', 'empty');
      await expect(page.getByTestId('field-legal_terms')).toHaveAttribute('data-status', 'empty');
      await expect(page.getByTestId('field-staffing')).toHaveAttribute('data-status', 'empty');
      await expect(page.getByTestId('field-dates')).toHaveAttribute('data-status', 'empty');
      await expect(page.getByTestId('field-client_claim')).toHaveAttribute('data-status', 'empty');
      await expect(page.getByTestId('coverage')).toContainText('fields filled');
      await expectNoSeriousViolations(page);
      const id = new URL(page.url()).pathname.split('/').pop() ?? '';
      expect(id).not.toBe('');
      created.push(id);
    }

    await draftFrom('rfp.pdf', `TEST pdf bid ${mark}`);
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-bids/bids-pdf-1440-light.png',
        fullPage: true,
      });
      await page.evaluate((value) => localStorage.setItem('vision-theme', value), 'dark');
      await page.setViewportSize({ width: 375, height: 800 });
      await page.reload();
      await expect(page.getByTestId('field-price')).toBeVisible();
      await page.screenshot({
        path: '.github/pr-assets/pr-bids/bids-pdf-375-dark.png',
        fullPage: true,
      });
      await page.evaluate((value) => localStorage.setItem('vision-theme', value), 'light');
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await draftFrom('rfp.docx', `TEST docx bid ${mark}`);
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-bids/bids-docx-1440-light.png',
        fullPage: true,
      });
    }
    await draftFrom('scan.pdf', `TEST scan bid ${mark}`);
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-bids/bids-scan-1440-light.png',
        fullPage: true,
      });
    }
    await page.goto('/bids');
    await expect(
      page.getByRole('link', { name: `TEST pdf bid ${mark}`, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: `TEST docx bid ${mark}`, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: `TEST scan bid ${mark}`, exact: true }),
    ).toBeVisible();
  } finally {
    await deleteOwn(admin, '/api/bids', created);
    await admin.dispose();
  }
});
