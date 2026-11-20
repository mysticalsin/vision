import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, readMail, test, uniqueEmail } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';
import { viewing, watchThroughApi } from './helpers/viewer';
import { expectNoSeriousViolations, expectTheme } from './helpers/a11y';

// The fake AI gives every video the same transcript and a confirmed customer is attached at seed time, so every
// "customers" video names a customer and sharing it must go through the acknowledgement.
const tag = randomBytes(3).toString('hex');
const TITLES = {
  named: `Named customer story ${tag}`,
  second: `Second customer story ${tag}`,
  anon: `Anonymised walkthrough ${tag}`,
};
const ids = {} as Record<keyof typeof TITLES, string>;

test.use({ storageState: ADMIN_STATE });
test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;
let baseURL = '';

test.beforeAll(async ({ playwright, baseURL: base }) => {
  test.setTimeout(240_000);
  baseURL = base ?? '';
  admin = await playwright.request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL,
      'CF-Connecting-IP': '10.251.251.1',
    },
  });
  ids.named = await seedPublishedVideo(admin, { title: TITLES.named, section: 'customers' });
  ids.second = await seedPublishedVideo(admin, { title: TITLES.second, section: 'customers' });
  ids.anon = await seedPublishedVideo(admin, { title: TITLES.anon, section: 'anonymised' });
});
test.afterAll(async () => {
  await admin.dispose();
});

const reelIds = (page: Page) =>
  page.evaluate(() => JSON.parse(sessionStorage.getItem('vision.reel') ?? '[]') as string[]);

const created = {} as { id: string; token: string; invitee: string; forwarded: string };

test.describe('creating a screening', () => {
  test('reel tray: add, reorder with the keyboard buttons, remove and clear', async ({ page }) => {
    await page.goto(`/videos/${ids.named}`);
    const tray = page.getByRole('region', { name: 'Reel' });
    await expect(tray).toHaveCount(0);

    await page.getByRole('button', { name: 'Add to reel' }).click();
    await expect(tray.getByText('1 video in reel')).toBeVisible();

    await page.goto(`/videos/${ids.second}`);
    await page.getByRole('button', { name: 'Add to reel' }).click();
    await expect(tray.getByText('2 videos in reel')).toBeVisible();

    await tray.getByRole('button', { name: '2 videos in reel' }).click();
    const rows = tray.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(TITLES.named);

    await tray.getByRole('button', { name: `Move ${TITLES.named} down` }).click();
    await expect(rows.first()).toContainText(TITLES.second);
    expect(await reelIds(page)).toEqual([ids.second, ids.named]);
    // Focus stays on the control that moved the row.
    await expect(tray.getByRole('button', { name: `Move ${TITLES.named} up` })).toBeFocused();

    await tray.getByRole('button', { name: `Remove ${TITLES.second} from reel` }).click();
    await expect(tray.getByText('1 video in reel')).toBeVisible();

    await tray.getByRole('button', { name: 'Clear reel' }).click();
    await expect(tray).toHaveCount(0);
    expect(await reelIds(page)).toEqual([]);
  });

  test('a named video goes through the acknowledgement and ends on the link', async ({ page }) => {
    created.invitee = uniqueEmail('customer');
    created.forwarded = uniqueEmail('colleague');

    await page.goto(`/videos/${ids.named}`);
    await page.getByRole('button', { name: 'Add to reel' }).click();
    await page
      .getByRole('region', { name: 'Reel' })
      .getByRole('link', { name: 'Create screening' })
      .click();
    await expect(page).toHaveURL(/\/screenings\/new/);
    await expect(page.getByRole('heading', { level: 1, name: 'New screening' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Videos in screening' })).toContainText(
      TITLES.named,
    );

    // Recipients: a typed address, a pasted list (with a duplicate and a bad entry), and the chip errors.
    const recipients = page.getByLabel('Add recipients');
    await recipients.fill(created.invitee);
    await recipients.press('Enter');
    await expect(page.getByRole('button', { name: `Remove ${created.invitee}` })).toBeVisible();
    await recipients.fill('not-an-address');
    await recipients.press('Enter');
    await expect(page.getByText('“not-an-address” is not an email address')).toBeVisible();
    await recipients.fill(`${created.invitee}, Second.Person@Client.example`);
    await recipients.press('Enter');
    await expect(page.getByRole('button', { name: /^Remove \S+@\S+$/ })).toHaveCount(2);
    await expect(
      page.getByRole('button', { name: 'Remove second.person@client.example' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Remove second.person@client.example' }).click();
    await expect(page.getByRole('button', { name: /^Remove \S+@\S+$/ })).toHaveCount(1);

    await page.getByLabel('Message (optional)').fill('Here is the story we discussed.');
    await expect(page.getByText('31 / 2000')).toBeVisible();

    // Expiry: Custom date needs a date between tomorrow and five years out; Never warns.
    await page.getByRole('radio', { name: 'Never' }).check();
    await expect(page.getByText('Lifetime links stay valid until revoked')).toBeVisible();
    await page.getByRole('radio', { name: '30 days' }).check();
    await expect(page.getByText('Lifetime links stay valid until revoked')).toHaveCount(0);
    await page.getByRole('radio', { name: 'Custom date' }).check();
    const date = page.getByLabel('Expiry date');
    await expect(date).toHaveAttribute('min', /^\d{4}-\d{2}-\d{2}$/);
    await expect(date).toHaveAttribute('max', /^\d{4}-\d{2}-\d{2}$/);
    await page.getByRole('radio', { name: '30 days' }).check();

    await expect(page.getByRole('switch', { name: 'Watermark' })).toBeChecked();
    const since = Date.now();
    await page.getByRole('button', { name: 'Create screening' }).last().click();

    // 409: customers are named. Confirm stays off until the box is ticked.
    const dialog = page.getByRole('dialog', { name: 'This screening names customers' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(TITLES.named);
    await expect(dialog).toContainText(/E2E Customer/);
    const confirm = dialog.getByRole('button', { name: 'Confirm and create' });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /allowed to show these customers/ }).check();
    await confirm.click();

    await expect(page.getByRole('heading', { level: 1, name: 'Screening created' })).toBeVisible();
    const link = await page.getByLabel('Screening link').inputValue();
    expect(link).toMatch(/\/s\/[\w-]{20,}$/);
    created.token = link.split('/s/')[1] ?? '';
    await expect(page.getByText(/Invitation sent to 1 recipient/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open screening' })).toHaveAttribute(
      'href',
      new RegExp(`/s/${created.token}$`),
    );
    const analytics = page.getByRole('link', { name: 'View analytics' });
    created.id = (await analytics.getAttribute('href'))?.split('/screenings/')[1] ?? '';
    expect(created.id).toMatch(/^[0-9A-Z]{26}$/);

    // The reel is spent, and the invitation really went out.
    expect(await reelIds(page)).toEqual([]);
    await expect(page.getByRole('region', { name: 'Reel' })).toHaveCount(0);
    const invitation = await readMail(page.request, created.invitee, since);
    expect(invitation.text).toContain(`/s/${created.token}`);
  });

  test('Enter in the recipients or title field never creates the screening', async ({ page }) => {
    const posted: string[] = [];
    page.on('request', (r) => r.method() === 'POST' && posted.push(r.url()));
    await page.goto(`/screenings/new?videos=${ids.anon}`);
    const recipients = page.getByLabel('Add recipients');
    await recipients.fill(uniqueEmail('customer'));
    await recipients.press('Enter');
    await recipients.press('Enter');
    await page.getByLabel('Title (optional)').fill('Not yet');
    await page.getByLabel('Title (optional)').press('Enter');
    await page.getByLabel('Message (optional)').press('Enter');
    await page.waitForTimeout(500);
    expect(posted.filter((u) => u.includes('/api/shares'))).toEqual([]);
    await expect(page.getByRole('heading', { level: 1, name: 'New screening' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create screening' })).toBeEnabled();
  });

  test('an unnamed (anonymised) screening needs no acknowledgement and no recipients', async ({
    page,
  }) => {
    await page.goto(`/screenings/new?videos=${ids.anon}`);
    await expect(page.getByRole('list', { name: 'Videos in screening' })).toContainText(
      TITLES.anon,
    );
    await page.getByLabel('Title (optional)').fill(`Plain link ${tag}`);
    await page.getByRole('button', { name: 'Create screening' }).last().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Screening created' })).toBeVisible();
    await expect(page.getByText(/No invitations were sent/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();
  });
});

test.describe('my screenings and analytics', () => {
  test('the new screening is listed and opens its detail', async ({ page }) => {
    await page.goto('/screenings');
    await expect(page.getByRole('heading', { level: 1, name: 'My screenings' })).toBeVisible();
    const row = page.getByRole('row').filter({ hasText: TITLES.named });
    await expect(row).toBeVisible();
    await expect(row.getByText('Active')).toBeVisible();
    await row.getByRole('link', { name: TITLES.named }).click();
    await expect(page).toHaveURL(`/screenings/${created.id}`);
    await expect(page.getByRole('heading', { level: 1, name: TITLES.named })).toBeVisible();
    // Nobody has watched yet.
    await expect(page.getByText('No views yet')).toBeVisible();
  });

  test('after the viewer flow: one open, one play, and a forwarded viewer', async ({
    page,
    playwright,
  }) => {
    await watchThroughApi(
      playwright,
      baseURL,
      created.token,
      created.invitee,
      viewing(ids.named, 5000),
    );
    // The colleague the link was forwarded to verifies their email but does not press play.
    await watchThroughApi(playwright, baseURL, created.token, created.forwarded, []);

    await page.goto(`/screenings/${created.id}`);
    const kpi = (label: string) => page.getByTestId(`kpi-${label}`).locator('dd');
    await expect(kpi('Opens')).toHaveText('1');
    await expect(kpi('Plays')).toHaveText('1');
    await expect(kpi('Viewers')).toHaveText('2');
    await expect(kpi('Forwards')).toHaveText('1');
    await expect(kpi('Watch time')).toHaveText('5 s');

    const table = page.getByRole('table', { name: 'Viewers' });
    const invited = table.getByRole('row').filter({ hasText: created.invitee });
    await expect(invited.getByText('Invited')).toBeVisible();
    const forwarded = table.getByRole('row').filter({ hasText: created.forwarded });
    await expect(forwarded.getByText('Forwarded')).toBeVisible();
    await expect(forwarded).toContainText('mantu.com');

    // Per-video completion and the timeline, newest first.
    const completion = page.getByRole('img', { name: new RegExp(`${TITLES.named}: \\d+%`) });
    await completion.scrollIntoViewIfNeeded();
    await expect(completion).toBeVisible();
    const timeline = page.getByRole('list', { name: 'Activity' });
    await expect(timeline.getByRole('listitem').first()).toContainText(created.invitee);

    // The list now counts them.
    await page.goto('/screenings');
    const row = page.getByRole('row').filter({ hasText: TITLES.named });
    // Videos 1, viewers 2, opens 1, plays 1: exactly one cell reads 2.
    await expect(row.getByRole('cell').filter({ hasText: /^2$/ })).toHaveCount(1);
  });

  test('Copy link works from a fresh browser session, and is fetched on click only', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL,
      storageState: ADMIN_STATE,
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    const asked: string[] = [];
    page.on('request', (r) => r.url().includes('/link') && asked.push(r.url()));
    await page.goto(`/screenings/${created.id}`);
    await expect(page.getByRole('heading', { level: 1, name: TITLES.named })).toBeVisible();
    expect(asked, 'nothing is fetched on load').toEqual([]);

    await page.getByRole('button', { name: 'Copy link' }).click();
    const field = page.getByLabel('Screening link');
    await expect(field).toHaveValue(new RegExp(`/s/${created.token}$`));
    expect(asked).toHaveLength(1);
    await context.close();
  });

  test('extend changes the expiry, and revoke ends the screening', async ({ page }) => {
    await page.goto(`/screenings/${created.id}`);
    await page.getByRole('button', { name: 'Extend' }).click();
    // Extending never shortens: 7 days from now is earlier than the 30 days chosen at creation.
    await expect(page.getByRole('menuitem', { name: '7 days from now' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Never expires' }).click();
    await expect(page.getByText('Never expires').first()).toBeVisible();
    await expect(page.getByText('Lifetime link')).toBeVisible();

    await page.getByRole('button', { name: 'Revoke screening' }).click();
    const dialog = page.getByRole('dialog', { name: 'Revoke this screening?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Revoke screening' }).click();
    await expect(page.getByTestId('share-status')).toHaveText('Revoked');
    // Focus moves to the page heading, not to the button that is gone.
    await expect(page.getByRole('heading', { level: 1, name: TITLES.named })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Revoke screening' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Extend' })).toHaveCount(0);

    // The public link is dead.
    const landing = await page.request.get(`/api/public/s/${created.token}`);
    expect(await landing.json()).toEqual({ state: 'ended' });

    await page.goto('/screenings?status=revoked');
    await expect(page.getByRole('tab', { name: 'Revoked' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('row').filter({ hasText: TITLES.named })).toContainText('Revoked');
    await page.getByRole('tab', { name: 'Active' }).click();
    await expect(page.getByRole('row').filter({ hasText: TITLES.named })).toHaveCount(0);
  });

  test('an admin can switch to everyone’s screenings', async ({ page }) => {
    await page.goto('/screenings?status=all');
    await page.getByRole('button', { name: 'Everyone' }).click();
    await expect(page).toHaveURL(/scope=all/);
    await expect(page.getByRole('row').filter({ hasText: TITLES.named })).toBeVisible();
  });
});

test.describe('layout', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the builder, list and detail do not scroll sideways at phone width', async ({ page }) => {
    for (const path of [
      `/screenings/new?videos=${ids.anon}`,
      '/screenings',
      `/screenings/${created.id}`,
    ]) {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`accessibility (${scheme} theme)`, () => {
    test.use({ colorScheme: scheme });

    test('builder has no serious violations', async ({ page }) => {
      await page.goto(`/screenings/new?videos=${ids.anon}`);
      await expect(page.getByRole('heading', { level: 1, name: 'New screening' })).toBeVisible();
      await expect(page.getByRole('list', { name: 'Videos in screening' })).toContainText(
        TITLES.anon,
      );
      await page.getByRole('radio', { name: 'Never' }).check();
      await page.getByLabel('Add recipients').fill('bad');
      await page.getByLabel('Add recipients').press('Enter');
      await page.waitForLoadState('networkidle');
      await expectTheme(page, scheme);
      await expectNoSeriousViolations(page);
    });

    test('list has no serious violations', async ({ page }) => {
      await page.goto('/screenings?status=all');
      await expect(page.getByRole('row').filter({ hasText: TITLES.named })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expectTheme(page, scheme);
      await expectNoSeriousViolations(page);
    });

    test('detail has no serious violations', async ({ page }) => {
      await page.goto(`/screenings/${created.id}`);
      await expect(page.getByRole('table', { name: 'Viewers' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expectTheme(page, scheme);
      await expectNoSeriousViolations(page);
    });
  });
}
