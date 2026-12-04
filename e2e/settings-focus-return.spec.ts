import { randomBytes } from 'node:crypto';
import { ADMIN_STATE, expect, test } from './fixtures';

const tag = randomBytes(3).toString('hex');

test.use({ storageState: ADMIN_STATE });

test('closing the add-customer dialog returns focus to the opener', async ({ page }) => {
  await page.goto('/admin/settings?tab=customers');
  const opener = page.getByRole('button', { name: 'Add customer' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Add a customer' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();

  await opener.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('removing a synthetic use case lands focus on the add field or the list', async ({ page }) => {
  const name = `Focus use case ${tag}`;
  await page.goto('/admin/settings?tab=use-cases');
  await page.getByLabel('New use case').fill(name);
  await page.getByRole('button', { name: 'Add use case' }).click();
  await expect(page.getByRole('button', { name: `Remove ${name}` })).toBeVisible();
  const trigger = page.getByRole('button', { name: `Remove ${name}` });
  await trigger.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove use case' }).click();
  await expect(page.getByRole('button', { name: `Remove ${name}` })).toHaveCount(0);
  await expect(page.getByLabel('New use case')).toBeFocused();
});
