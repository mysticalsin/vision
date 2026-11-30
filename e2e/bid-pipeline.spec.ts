import { ADMIN_STATE, expect, test } from './fixtures';

const RFP = `Buyer: TEST Harbour
Need: A warehouse delivery plan for TEST Harbour
Scope: One region
`;

test.use({ storageState: ADMIN_STATE });

test('staff drop an RFP and save a provider key', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const secret = `x${testInfo.project.name}`.replace(/[^a-z0-9]/gi, 'x').padEnd(24, 'x');
  await page.goto('/bids');
  await expect(page.getByRole('heading', { name: 'Bid Pipeline', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Montu' })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Mantu' })).toBeAttached();
  await expect(page.getByRole('option', { name: 'Amaris' })).toBeAttached();
  await expect(page.getByRole('option', { name: 'Anthropic' })).toBeAttached();
  await expect(page.getByRole('option', { name: 'Gemini' })).toBeAttached();
  await expect(page.getByLabel('Provider')).toBeVisible();
  await expect(page.getByLabel('Key')).toBeVisible();

  await page.getByLabel('Provider').selectOption('gemini');
  await page.getByLabel('Key').fill(secret);
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes('/api/bids/model-key') && response.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: 'Save key' }).click();
  const response = await saved;
  const body = await response.text();
  expect(response.ok()).toBe(true);
  expect(body).toContain('"provider":"gemini"');
  expect(body).not.toContain(secret);
  await expect(page.getByText('A Gemini key is saved.')).toBeVisible();
  await expect(page.getByLabel('Key')).toHaveValue('');

  const name = `harbour-${testInfo.project.name}.txt`;
  await page.locator('#rfp-file').setInputFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(RFP),
  });
  await expect(page.getByTestId('field-buyer')).toContainText('TEST Harbour');
  const past = page.getByTestId('past-work');
  await expect(past).toBeVisible();
  await expect(past).toHaveAttribute('data-origin', 'local-sample');
  await expect(past).toContainText('Spotlight Rev is not connected');
  await expect(past).not.toContainText('Stories on this page were pulled from Spotlight Rev.');
  await expect(past).toContainText('Mantu');
  await expect(past).not.toContainText('Montu');

  await page.goto('/bids');
  await expect(page.getByText('A Gemini key is saved.')).toBeVisible();
  await expect(page.getByLabel('Key')).toHaveValue('');
  await expect(page.getByTestId('bids-page')).not.toContainText(secret);
});
