import { randomBytes } from 'node:crypto';
import { ADMIN_STATE, expect, test } from './fixtures';

// Synthetic service lines only. The seeded Data & AI row stays, so this checks a middle row and a last row.
const tag = randomBytes(3).toString('hex');
const names = [`North Focus ${tag}`, `West Focus ${tag}`, `East Focus ${tag}`];

test.use({ storageState: ADMIN_STATE });

test('deleting a service line keeps keyboard focus on a neighbouring row', async ({ page }) => {
  await page.goto('/admin/settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  for (const name of names) {
    await page.getByLabel('New service line').fill(name);
    await page.getByRole('button', { name: 'Add service line' }).click();
    await expect(page.getByRole('button', { name: `Remove ${name}` })).toBeVisible();
  }

  const remove = (name: string) => page.getByRole('button', { name: `Remove ${name}` });
  const west = names[1] ?? '';
  const opener = remove(west);
  await opener.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(opener).toBeFocused();

  await opener.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(':focus')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  const labels = await page
    .getByRole('button', { name: /^Remove / })
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''));
  const index = labels.indexOf(`Remove ${west}`);
  expect(index).toBeGreaterThan(0);
  const next = index < labels.length - 1 ? labels[index + 1] : labels[index - 1];
  expect(next).toBeTruthy();

  await opener.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove service line' }).click();
  await expect(page.getByRole('button', { name: `Remove ${west}` })).toHaveCount(0);
  await expect(page.getByRole('button', { name: next ?? '' })).toBeFocused();

  const after = await page
    .getByRole('button', { name: /^Remove / })
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''));
  const last = after[after.length - 1] ?? '';
  expect(last.startsWith('Remove ')).toBe(true);
  const previous = after[after.length - 2] ?? '';
  await page.getByRole('button', { name: last }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove service line' }).click();
  await expect(page.getByRole('button', { name: last })).toHaveCount(0);
  await expect(page.getByRole('button', { name: previous })).toBeFocused();
});
