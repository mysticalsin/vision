import path from 'node:path';
import { ADMIN_STATE, expect, test } from './fixtures';
import { expectNoSeriousViolations } from './helpers/a11y';
import { withBidLock } from './helpers/bid-lock';

const fixtures = path.join(process.cwd(), 'packages/cf/fixtures/bids');
const context = 'Context: The buyer wants the plan in writing.';

test.use({ storageState: ADMIN_STATE });

test('a file and a paste prefill the draft and leave the open fields yellow', async ({
  page,
}, testInfo) =>
  withBidLock(async () => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/bids');
    await expect(page.getByRole('heading', { name: 'Bid Pipeline', exact: true })).toBeVisible();
    await expect(page.getByText('No bids')).toBeVisible();
    await expect(page.getByRole('link', { name: 'New bid' })).toHaveCount(1);
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-bids/bids-empty-1440-light.png',
        fullPage: true,
      });
    }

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
      await page.getByLabel('Context').fill(context);
      await page.getByRole('button', { name: 'Create bid' }).click();
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      await expect(page.getByTestId('field-buyer')).toContainText('TEST Harbour');
      await expect(page.getByTestId('field-context_note')).toContainText(
        'The buyer wants the plan in writing.',
      );
      await expect(page.getByTestId('field-price')).toHaveAttribute('data-status', 'empty');
      await expect(page.getByTestId('field-client_claim')).toHaveAttribute('data-status', 'empty');
      await expect(page.getByTestId('field-certification')).toHaveAttribute('data-status', 'empty');
      await expect(page.getByTestId('coverage')).toContainText('fields filled');
      await expectNoSeriousViolations(page);
    }

    await draftFrom('rfp.pdf', 'TEST pdf bid');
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
    await draftFrom('rfp.docx', 'TEST docx bid');
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-bids/bids-docx-1440-light.png',
        fullPage: true,
      });
    }
    await draftFrom('scan.pdf', 'TEST scan bid');
    if (testInfo.project.name === 'chromium') {
      await page.screenshot({
        path: '.github/pr-assets/pr-bids/bids-scan-1440-light.png',
        fullPage: true,
      });
    }
  }));
