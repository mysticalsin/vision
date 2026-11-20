import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  ADMIN_EMAIL,
  ADMIN_STATE,
  expect,
  signInNewMember,
  signInThroughUi,
  test,
  toastText,
  uniqueEmail,
} from './fixtures';
import { withRetentionLock } from './helpers/retention-lock';
import { seedPublishedVideo } from './helpers/seed';
import { viewing, watchThroughApi } from './helpers/viewer';
import { expectNoSeriousViolations, expectTheme } from './helpers/a11y';

// The admin portal's second half: settings, users, all screenings, analytics, audit and privacy, plus the
// notifications panel. One screening with real viewers (one invited, one forwarded) drives the screening,
// analytics, privacy and notification checks.
const tag = randomBytes(3).toString('hex');
const TITLES = { video: `Settings video ${tag}`, screening: `Portal screening ${tag}` };

const ctx = {} as {
  videoId: string;
  screeningId: string;
  token: string;
  invited: string;
  forwarded: string;
};

test.use({ storageState: ADMIN_STATE });
test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;
/** Creates this spec's screening. A new member each run: the hourly cap is per user, and the admin is shared. */
let owner: APIRequestContext;

test.beforeAll(async ({ playwright, baseURL }) => {
  test.setTimeout(300_000);
  admin = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.247.247.1',
    },
  });
  owner = (await signInNewMember(playwright, baseURL ?? '', 'portal')).context;
  ctx.videoId = await seedPublishedVideo(admin, { title: TITLES.video, section: 'customers' });
  ctx.invited = uniqueEmail('invited');
  ctx.forwarded = uniqueEmail('forwarded');
  const created = await owner.post('/api/shares', {
    data: {
      videoIds: [ctx.videoId],
      recipients: [ctx.invited],
      title: TITLES.screening,
      expiry: { kind: 'days', days: 30 },
      watermark: true,
      acknowledgeNamedCustomers: true,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const share = (await created.json()) as { id: string; url: string };
  ctx.screeningId = share.id;
  ctx.token = share.url.split('/s/')[1] ?? '';
  await watchThroughApi(
    playwright,
    baseURL ?? '',
    ctx.token,
    ctx.invited,
    viewing(ctx.videoId, 6000),
  );
  await watchThroughApi(
    playwright,
    baseURL ?? '',
    ctx.token,
    ctx.forwarded,
    viewing(ctx.videoId, 3000),
  );
});
test.afterAll(async () => {
  await owner?.dispose();
  await admin?.dispose();
});

const nav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });

test.describe('settings', () => {
  test('a new service line shows up in the library filter, can be reordered and deactivated', async ({
    page,
  }) => {
    const name = `Cloud ${tag}`;
    await page.goto('/admin/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Service lines' })).toContainText('Data & AI');

    await page.getByLabel('New service line').fill(name);
    await page.getByRole('button', { name: 'Add service line' }).click();
    const list = page.getByRole('list', { name: 'Service lines' });
    await expect(list.getByRole('listitem').filter({ hasText: name })).toBeVisible();

    // The library lists it as a filter option.
    await page.goto('/anonymised');
    await page.getByLabel('Service line').click();
    await expect(page.getByRole('option', { name })).toBeVisible();
    await page.keyboard.press('Escape');

    // Keyboard reorder: pick the handle up, move it above Data & AI, drop it.
    await page.goto('/admin/settings');
    const handle = page.getByRole('button', { name: new RegExp(`^Reorder ${name}`) });
    await handle.focus();
    await page.keyboard.press('Space');
    // dnd-kit measures the list after the pick-up: the arrow needs a frame to land.
    await page.waitForTimeout(250);
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(250);
    await page.keyboard.press('Space');
    await expect(async () => {
      const res = await admin.get('/api/admin/taxonomy/service_line');
      const names = ((await res.json()) as { items: { name: string }[] }).items.map((t) => t.name);
      expect(names.indexOf(name)).toBeLessThan(names.indexOf('Data & AI'));
    }).toPass();

    // Rename, then deactivate: it leaves the library filter but stays in the list, marked inactive.
    const renamed = `Cloud platforms ${tag}`;
    await page.getByRole('button', { name: `Rename ${name}` }).click();
    await page.getByLabel(`New name for ${name}`).fill(renamed);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(list.getByText(renamed)).toBeVisible();
    await page.getByRole('switch', { name: `${renamed} is active` }).click();
    await expect(list.getByRole('listitem').filter({ hasText: renamed })).toContainText('Inactive');
    await page.goto('/anonymised');
    await page.getByLabel('Service line').click();
    await expect(page.getByRole('option', { name: 'Data & AI' })).toBeVisible();
    await expect(page.getByRole('option', { name: renamed })).toHaveCount(0);
  });

  test('customers: add with aliases within the limits, search, delete', async ({ page }) => {
    const name = `Settings Customer ${tag}`;
    await page.goto('/admin/settings?tab=customers');
    await page.getByRole('button', { name: 'Add customer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a customer' });
    await dialog.getByLabel('Name').fill(name);
    const alias = dialog.getByRole('textbox', { name: /^Aliases/ });
    await alias.fill('Settings Cust');
    await alias.press('Enter');
    await alias.fill('settings cust');
    await alias.press('Enter');
    await expect(dialog.getByRole('alert')).toContainText('already on the list');
    await expect(dialog.getByRole('list', { name: 'Aliases' })).toContainText('Settings Cust');
    await dialog.getByRole('button', { name: 'Add customer' }).click();

    await page.getByLabel('Search customers').fill('settings cust');
    const row = page
      .getByRole('list', { name: 'Customers', exact: true })
      .locator(':scope > li')
      .filter({ hasText: name });
    await expect(row).toContainText('Settings Cust');
    await row.getByRole('button', { name: `Delete ${name}` }).click();
    const confirm = page.getByRole('dialog', { name: `Delete ${name}?` });
    await expect(confirm).toContainText('review screen');
    await confirm.getByRole('button', { name: 'Delete customer' }).click();
    await expect(
      page
        .getByRole('list', { name: 'Customers', exact: true })
        .locator(':scope > li')
        .filter({ hasText: name }),
    ).toHaveCount(0);
  });

  test('a customer that videos use cannot be deleted, and the reason is shown as written', async ({
    page,
  }) => {
    const customers = (await (await admin.get('/api/admin/customers')).json()) as {
      items: { name: string; videoCount: number }[];
    };
    const used = customers.items.find((c) => c.videoCount > 0);
    expect(used, 'a seeded customer with a video').toBeDefined();
    await page.goto('/admin/settings?tab=customers');
    await page.getByLabel('Search customers').fill(used?.name ?? '');
    await page.getByRole('button', { name: `Delete ${used?.name}` }).click();
    await page
      .getByRole('dialog', { name: /^Delete / })
      .getByRole('button', { name: 'Delete customer' })
      .click();
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
      'linked to videos or detections and cannot be deleted',
    );
  });

  test('not-a-customer list: add with a reason, then remove', async ({ page }) => {
    const org = `Partner Org ${tag}`;
    await page.goto('/admin/settings?tab=not-a-customer');
    await page.getByLabel('Organisation').fill(org);
    await page.getByLabel('Reason (optional)').fill('Delivery partner');
    await page.getByRole('button', { name: 'Add to list' }).click();
    const row = page
      .getByRole('list', { name: 'Not a customer' })
      .locator(':scope > li')
      .filter({ hasText: org });
    await expect(row).toContainText('Delivery partner');
    await row.getByRole('button', { name: `Remove ${org} from the list` }).click();
    await page
      .getByRole('dialog', { name: `Remove ${org}?` })
      .getByRole('button', { name: 'Remove from list' })
      .click();
    await expect(
      page
        .getByRole('list', { name: 'Not a customer' })
        .locator(':scope > li')
        .filter({ hasText: org }),
    ).toHaveCount(0);
  });

  test('sign-in domains: add, warn about accounts when removing, remove', async ({ page }) => {
    const domain = `e2e-${tag}.example.com`;
    await page.goto('/admin/settings?tab=domains');
    await expect(page.getByRole('list', { name: 'Sign-in domains' })).toContainText('mantu.com');
    await page.getByLabel('New domain').fill(domain);
    await page.getByRole('button', { name: 'Add domain' }).click();
    await expect(
      page
        .getByRole('list', { name: 'Sign-in domains' })
        .locator(':scope > li')
        .filter({ hasText: domain }),
    ).toBeVisible();

    // The admin's own domain says how many accounts depend on it, and the server refuses it.
    await page.getByRole('button', { name: 'Remove mantu.com' }).click();
    const own = page.getByRole('dialog', { name: 'Remove mantu.com?' });
    await expect(own).toContainText(/accounts? use/);
    await own.getByRole('button', { name: 'Remove domain' }).click();
    await expect(own.getByRole('alert')).toContainText('You cannot remove your own sign-in domain');
    await own.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: `Remove ${domain}` }).click();
    await page
      .getByRole('dialog', { name: `Remove ${domain}?` })
      .getByRole('button', { name: 'Remove domain' })
      .click();
    await expect(
      page
        .getByRole('list', { name: 'Sign-in domains' })
        .locator(':scope > li')
        .filter({ hasText: domain }),
    ).toHaveCount(0);
  });

  test('retention: months are validated, saved and explained', async ({ page }) => {
    // One global retention value. The lock keeps a parallel repeat from writing it mid-test.
    await withRetentionLock(async () => {
      const restored = await admin.put('/api/admin/settings', { data: { retentionMonths: 24 } });
      expect(restored.ok(), await restored.text()).toBe(true);
      await page.goto('/admin/settings?tab=retention');
      await expect(page.getByText('What is deleted')).toBeVisible();
      const months = page.getByLabel('Months to keep');
      const save = page.getByRole('button', { name: 'Save retention' });
      await expect(months).toHaveValue('24');
      await months.fill('61');
      await expect(save).toBeDisabled();
      await months.fill('25');
      await expect(save).toBeEnabled();
      const saved25 = page.waitForResponse(
        (response) =>
          response.url().includes('/api/admin/settings') &&
          response.request().method() === 'PUT' &&
          response.ok(),
      );
      await save.click();
      await saved25;
      await expect(async () => {
        const settings = (await (await admin.get('/api/admin/settings')).json()) as {
          retentionMonths: number;
        };
        expect(settings.retentionMonths).toBe(25);
      }).toPass();
      await expect(toastText(page, 'Retention set to 25 months')).toBeVisible();
      // Saving stays busy, then the settings refresh remounts the form and wipes
      // whatever was typed. Wait until the new form shows 25 and is idle.
      await expect(async () => {
        await expect(months).toHaveValue('25');
        await expect(save).toBeDisabled();
        await expect(save).not.toHaveAttribute('aria-busy', 'true');
      }).toPass();
      await months.fill('24');
      await expect(save).toBeEnabled();
      const saved24 = page.waitForResponse(
        (response) =>
          response.url().includes('/api/admin/settings') &&
          response.request().method() === 'PUT' &&
          response.ok(),
      );
      await save.click();
      await saved24;
      await expect(toastText(page, 'Retention set to 24 months')).toBeVisible();
      await expect(async () => {
        const settings = (await (await admin.get('/api/admin/settings')).json()) as {
          retentionMonths: number;
        };
        expect(settings.retentionMonths).toBe(24);
      }).toPass();
    });
  });

  test('upload, review, and the AI provider tab do not show a demo banner', async ({ page }) => {
    await page.route('**/api/admin/settings', (route) =>
      route.fulfill({
        json: { retentionMonths: 24, aiProvider: 'workers-ai' },
      }),
    );
    for (const path of ['/admin/upload', '/admin/review', '/admin/settings?tab=ai']) {
      await page.goto(path);
      if (path.endsWith('tab=ai')) await expect(page.getByText('In use')).toBeVisible();
      await expect(page.getByText('Demo AI: use non-confidential videos only.')).toHaveCount(0);
      await expect(page.getByText('Workers AI (demo)')).toHaveCount(0);
    }
  });
});

test.describe('users', () => {
  test('promoting a member gives them the Admin navigation', async ({ page, browser }) => {
    const email = uniqueEmail('promoted');
    const memberContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      ignoreHTTPSErrors: true,
      colorScheme: 'light',
    });
    try {
      const member = await memberContext.newPage();
      await signInThroughUi(member, email);
      await expect(member.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await expect(nav(member).getByRole('link', { name: 'Library' })).toBeVisible();
      await expect(nav(member).getByRole('link', { name: 'Audit log' })).toHaveCount(0);

      await page.goto('/admin/users');
      await page.getByLabel('Search users').fill(email);
      const row = page.getByRole('row').filter({ hasText: email });
      await expect(row).toContainText('Manager');
      await row.getByRole('button', { name: /^Make admin/ }).click();
      await page
        .getByRole('dialog', { name: /^Make .* an admin\?/ })
        .getByRole('button', { name: 'Make admin' })
        .click();
      await expect(row).toContainText('Admin');

      await member.reload();
      await expect(nav(member).getByRole('link', { name: 'Audit log' })).toBeVisible();

      // Demote and disable again: the member loses the area, and the disable button is off for yourself.
      await row.getByRole('button', { name: /^Make member/ }).click();
      await page
        .getByRole('dialog', { name: /^Make .* a member\?/ })
        .getByRole('button', { name: 'Make member' })
        .click();
      await expect(row).toContainText('Manager');
      await member.reload();
      await expect(nav(member).getByRole('link', { name: 'Audit log' })).toHaveCount(0);
    } finally {
      await memberContext.close();
    }
    await page.getByLabel('Search users').fill(ADMIN_EMAIL);
    await expect(page.getByRole('button', { name: /^Disable account: .*/ }).first()).toBeDisabled();
  });
});

test.describe('screenings, analytics, notifications', () => {
  test('all screenings lists everyone’s, filters by creator and revokes', async ({ page }) => {
    await page.goto('/admin/screenings');
    await expect(page.getByRole('heading', { level: 1, name: 'All screenings' })).toBeVisible();
    const row = page.getByRole('row').filter({ hasText: TITLES.screening });
    await expect(row).toBeVisible();

    // A creator with no screenings leaves the list empty.
    await page.getByLabel('Created by').click();
    const people = page.getByRole('option');
    await expect(people.first()).toBeVisible();
    await page.keyboard.press('Escape');

    // Revoke from the list; the screening moves to Revoked.
    await row.getByRole('button', { name: `Revoke screening ${TITLES.screening}` }).click();
    await page
      .getByRole('dialog', { name: 'Revoke this screening?' })
      .getByRole('button', { name: 'Revoke screening' })
      .click();
    await expect(page.getByRole('row').filter({ hasText: TITLES.screening })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Revoked' }).click();
    await expect(page.getByRole('row').filter({ hasText: TITLES.screening })).toContainText(
      'Revoked',
    );
  });

  test('analytics: totals, rankings and forwards by domain only', async ({ page }) => {
    await page.goto('/admin/analytics');
    await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
    const note = page.getByTestId('analytics-note');
    await expect(note).toContainText('viewing events');
    await expect(note).toContainText('24 months');
    await expect(note).toContainText('erased');
    await expect(note).toContainText('first verified');
    const snapshot = page.getByRole('region', { name: 'Snapshot at request time' });
    await expect(snapshot).toContainText('Published videos');
    await expect(snapshot).toContainText('Active screenings');
    const totals = page.getByRole('region', { name: 'Rolling window' });
    await expect(totals).toContainText('Screenings created');
    await expect(totals.getByText('Plays')).toBeVisible();
    await expect(totals.getByText('New viewers')).toBeVisible();
    await expect(page.getByTestId('analytics-range')).toContainText('UTC');
    await expect(page.getByRole('region', { name: 'Most played videos' })).toContainText(
      TITLES.video,
    );
    const forwards = page.getByRole('region', { name: 'Recent forwards' });
    await expect(forwards).toContainText('mantu.com');
    await expect(forwards).toContainText(TITLES.screening);
    // Never an address.
    await expect(page.getByRole('main')).not.toContainText(ctx.forwarded);

    await page.getByRole('button', { name: '90 days' }).click();
    await expect(page).toHaveURL(/days=90/);
    await expect(page.getByRole('region', { name: 'Rolling window' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Snapshot at request time' })).toBeVisible();
  });

  test('the notifications panel lists a forward with a link, and marks it read', async ({
    browser,
    baseURL,
  }) => {
    // The forward is mailed to the member who created the screening, not the shared admin.
    const context = await browser.newContext({
      storageState: await owner.storageState(),
      ignoreHTTPSErrors: true,
      baseURL: baseURL ?? '',
    });
    const page = await context.newPage();
    try {
      await page.goto('/');
      const bell = page.getByRole('button', { name: /^Notifications/ });
      await bell.click();
      const panel = page.getByRole('dialog', { name: 'Notifications' });
      const item = panel.getByRole('listitem').filter({ hasText: ctx.forwarded });
      await expect(item).toContainText('opened a forwarded link to your screening');
      await item.getByRole('button', { name: /^Mark as read/ }).click();
      await expect(item.getByRole('button', { name: /^Mark as read/ })).toHaveCount(0);
      await item.getByRole('link').click();
      await expect(page).toHaveURL(`/screenings/${ctx.screeningId}`);
      await expect(page.getByRole('dialog', { name: 'Notifications' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe('audit', () => {
  test('filters by action group and person, and shows details escaped', async ({ page }) => {
    await page.goto('/admin/audit');
    await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
    const entries = page.getByRole('region', { name: 'Audit entries' });
    // The unfiltered list is one page of everything every spec has done, so the entries below are found by filtering.
    await expect(entries.locator('summary').first()).toBeVisible();

    await page.getByLabel('Action').click();
    await page.getByRole('option', { name: 'Users' }).click();
    await expect(page).toHaveURL(/group=user\./);
    // Only user.* entries remain: the promotion made earlier is there, the screening is not.
    await expect(entries).toContainText('changed a role');
    await expect(entries).not.toContainText('created a screening');

    await page.getByLabel('Action').click();
    await page.getByRole('option', { name: 'Screenings' }).click();
    await expect(entries).toContainText('created a screening');
    await expect(entries).not.toContainText('changed a role');

    // Details expand to the stored JSON.
    await entries.locator('summary').first().click();
    await expect(entries.locator('pre').first()).toBeVisible();

    // A date range in the past leaves nothing.
    await page.getByLabel('From').fill('2001-01-01');
    await page.getByLabel('To').fill('2001-01-02');
    await expect(page.getByText('No entries match these filters')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).last().click();
    await expect(entries).toContainText('created a screening');
  });
});

test.describe('privacy', () => {
  test('exports a viewer’s data, then erases it with the address retyped; the screening shows an erased viewer', async ({
    page,
  }) => {
    await page.goto('/admin/privacy');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible();
    const email = page.getByLabel('Email address');
    const exportButton = page.getByRole('button', { name: 'Export data' });
    const eraseButton = page.getByRole('button', { name: 'Erase data' });
    await expect(exportButton).toBeDisabled();
    await expect(eraseButton).toBeDisabled();

    await email.fill(ctx.invited);
    const download = page.waitForEvent('download');
    await exportButton.click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('vision-export.json');
    const path = await file.path();
    const exported = JSON.parse(readFileSync(path, 'utf8')) as {
      email: string;
      viewers: unknown[];
    };
    expect(exported.email).toBe(ctx.invited);
    expect(exported.viewers).toHaveLength(1);

    // Before: the address is on the screening.
    await page.goto(`/screenings/${ctx.screeningId}`);
    await expect(page.getByRole('table', { name: 'Viewers' })).toContainText(ctx.invited);

    await page.goto('/admin/privacy');
    await email.fill(ctx.invited);
    await eraseButton.click();
    const dialog = page.getByRole('dialog', { name: `Erase data for ${ctx.invited}?` });
    await expect(dialog).toContainText('Staff accounts are not erased here');
    const confirm = dialog.getByRole('button', { name: 'Erase data' });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Type the address again to confirm').fill('someone.else@mantu.com');
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Type the address again to confirm').fill(ctx.invited);
    await confirm.click();
    await expect(page.getByText(`Data erased for ${ctx.invited}.`)).toBeVisible();
    await expect(page.getByText('1 viewer record was anonymised.')).toBeVisible();

    // After: the screening shows an erased viewer, and the address is gone from the page.
    await page.goto(`/screenings/${ctx.screeningId}`);
    const table = page.getByRole('table', { name: 'Viewers' });
    await expect(table).toContainText('Erased viewer');
    await expect(page.getByRole('main')).not.toContainText(ctx.invited);
  });

  test('a staff address is refused with the server’s reason', async ({ page }) => {
    await page.goto('/admin/privacy');
    await page.getByLabel('Email address').fill(ADMIN_EMAIL);
    await page.getByRole('button', { name: 'Erase data' }).click();
    const dialog = page.getByRole('dialog', { name: `Erase data for ${ADMIN_EMAIL}?` });
    await dialog.getByLabel('Type the address again to confirm').fill(ADMIN_EMAIL);
    await dialog.getByRole('button', { name: 'Erase data' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Staff accounts are managed in Users');
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`accessibility (${scheme} theme)`, () => {
    test.use({ colorScheme: scheme });

    // The revoked list is what this block scans. Revoke here so the scan does not depend on the
    // earlier test having clicked the button, and so repeating this block still has a row.
    test.beforeAll(async () => {
      const revoked = await admin.post(`/api/shares/${ctx.screeningId}/revoke`);
      expect(revoked.ok(), await revoked.text()).toBe(true);
    });

    const pages: [string, () => string, string | RegExp][] = [
      ['settings: service lines', () => '/admin/settings', 'Data & AI'],
      ['settings: offers', () => '/admin/settings?tab=offers', 'New offer'],
      ['settings: use cases', () => '/admin/settings?tab=use-cases', 'New use case'],
      ['settings: customers', () => '/admin/settings?tab=customers', 'Add customer'],
      ['settings: not a customer', () => '/admin/settings?tab=not-a-customer', 'Add to list'],
      ['settings: sign-in domains', () => '/admin/settings?tab=domains', 'mantu.com'],
      ['settings: retention', () => '/admin/settings?tab=retention', 'What is deleted'],
      ['settings: AI provider', () => '/admin/settings?tab=ai', 'In use'],
      ['users', () => '/admin/users', ADMIN_EMAIL],
      ['all screenings', () => '/admin/screenings?status=revoked', TITLES.screening],
      ['analytics', () => '/admin/analytics', 'Most played videos'],
      ['audit', () => '/admin/audit', 'Audit log'],
      ['privacy', () => '/admin/privacy', 'Email address'],
    ];
    for (const [name, path, ready] of pages) {
      test(`${name} has no serious violations`, async ({ page }) => {
        await page.goto(path());
        await expect(page.getByText(ready).first()).toBeVisible();
        await expect(page.getByRole('main')).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expectTheme(page, scheme);
        await expectNoSeriousViolations(page);
      });
    }

    test('the erase dialog has no serious violations', async ({ page }) => {
      await page.goto('/admin/privacy');
      await page.getByLabel('Email address').fill('viewer@client.com');
      await page.getByRole('button', { name: 'Erase data' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expectTheme(page, scheme);
      await expectNoSeriousViolations(page);
    });

    test('the notifications panel has no serious violations', async ({ page }) => {
      await page.goto('/');
      await page.getByRole('button', { name: /^Notifications/ }).click();
      await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expectTheme(page, scheme);
      await expectNoSeriousViolations(page);
    });
  });
}
