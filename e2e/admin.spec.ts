import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, test, toastText, uniqueEmail } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';
import { expectNoSeriousViolations } from './helpers/a11y';
import { skipIfNoHlsPlayback } from './helpers/playback';

// The fake AI gives every video the same on-screen text: the fixture OCR contains "ACME Logistics", which the
// pipeline turns into one pending detection with an evidence frame.
const FIXTURE = new URL('../services/media/tests/fixtures/sample.mp4', import.meta.url);
const tag = randomBytes(3).toString('hex');
const TITLES = {
  uploaded: `Admin upload flow ${tag}`,
  blocked: `Anonymised gate ${tag}`,
  scan: `Review scan ${tag}`,
  published: `Published edit ${tag}`,
  doomed: `Delete me ${tag}`,
};
const ids = {} as Record<keyof typeof TITLES, string>;

test.use({ storageState: ADMIN_STATE });
test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;

test.beforeAll(async ({ playwright, baseURL }) => {
  test.setTimeout(300_000);
  admin = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.252.252.1',
    },
  });
  ids.blocked = await seedPublishedVideo(admin, {
    title: TITLES.blocked,
    section: 'anonymised',
    publish: false,
  });
  ids.scan = await seedPublishedVideo(admin, {
    title: TITLES.scan,
    section: 'anonymised',
    publish: false,
  });
  ids.published = await seedPublishedVideo(admin, {
    title: TITLES.published,
    section: 'customers',
  });
  ids.doomed = await seedPublishedVideo(admin, { title: TITLES.doomed, section: 'anonymised' });
});
test.afterAll(async () => {
  await admin.dispose();
});

/**
 * Dismisses every detection still pending, one at a time. The fixture's text matches every customer that earlier
 * runs created (each knows "ACME Logistics" as an alias), so a video can carry several pending detections.
 */
async function dismissRemaining(page: Page, reason: string) {
  const pending = page.locator('[data-testid=detection][data-status=pending]');
  while ((await pending.count()) > 0) {
    await pending
      .first()
      .getByRole('button', { name: /^Dismiss/ })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Dismiss detection' });
    await dialog.getByLabel('Reason').fill(reason);
    await dialog.getByRole('button', { name: 'Dismiss detection' }).click();
    await expect(dialog).toBeHidden();
  }
}

test.describe('upload, review, publish', () => {
  test('an uploaded video is reviewed, its customer confirmed, and published to Customers', async ({
    page,
    playwright,
    baseURL,
  }) => {
    test.setTimeout(360_000);
    const customerName = `ACME Logistics ${tag}`;

    // Upload the fixture through the drop zone.
    await page.goto('/admin/upload');
    await page.locator('input[type=file]').setInputFiles({
      name: `${TITLES.uploaded}.mp4`,
      mimeType: 'video/mp4',
      buffer: readFileSync(FIXTURE),
    });
    const card = page.getByRole('listitem').filter({ hasText: `${TITLES.uploaded}.mp4` });
    await expect(card.getByRole('progressbar')).toBeVisible();
    await expect(card.getByText('Uploaded', { exact: true })).toBeVisible({ timeout: 30_000 });

    // It processes, then waits for review (the card polls every five seconds).
    const review = card.getByRole('link', { name: 'Review', exact: true });
    await expect(review).toBeVisible({ timeout: 90_000 });
    await review.click();

    // The detection is listed with its evidence frame.
    await expect(page.getByRole('heading', { level: 1, name: TITLES.uploaded })).toBeVisible();
    const detection = page.getByTestId('detection').filter({ hasText: 'ACME Logistics' }).first();
    await expect(detection).toBeVisible();
    const frame = detection.getByRole('img', { name: /where "ACME Logistics" was detected/ });
    await expect(frame).toBeVisible();
    await expect
      .poll(() => frame.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);

    // Customers cannot be published before it is decided.
    await page.getByRole('radio', { name: /^Customers/ }).check();
    await expect(page.getByRole('button', { name: 'Publish to Customers' })).toBeDisabled();
    await expect(page.getByText(/still pending review/)).toBeVisible();

    // Confirm it as a new customer.
    await detection.getByRole('button', { name: /^Confirm customer/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm customer' });
    // Earlier seeds may already know this name (it is an alias of their customer): choose a new one anyway.
    await dialog.getByRole('radio', { name: 'A new customer' }).check();
    await dialog.getByLabel('Customer name').fill(customerName);
    await dialog.getByRole('button', { name: 'Confirm customer' }).click();
    await expect(dialog).toBeHidden();
    // Decided cards move below the pending ones, so look the card up by its state.
    await expect(
      page
        .locator('[data-testid=detection][data-status=confirmed]')
        .getByText('Confirmed', { exact: true }),
    ).toBeVisible();
    await dismissRemaining(page, 'Matched an unrelated customer in the fixture.');

    // Publish to Customers.
    await page.getByRole('radio', { name: /^Customers/ }).check();
    await expect(page.getByText('Ready to publish')).toBeVisible();
    await page.getByRole('button', { name: 'Publish to Customers' }).click();
    await expect(toastText(page, 'Published to Customers')).toBeVisible();
    await expect(page.getByRole('link', { name: 'View the video' })).toHaveAttribute(
      'href',
      /^\/videos\//,
    );

    // A member finds it under that customer. The member signs in through an isolated request context that
    // carries no storage state (never the admin's), so the admin session is untouched.
    const octet = () => 1 + Math.floor(Math.random() * 253);
    const member = await playwright.request.newContext({
      baseURL: baseURL ?? '',
      ignoreHTTPSErrors: true,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: {
        'X-Vision-Request': '1',
        Origin: baseURL ?? '',
        'CF-Connecting-IP': `10.${octet()}.${octet()}.${octet()}`,
      },
    });
    try {
      const email = uniqueEmail();
      const since = Date.now();
      expect((await member.post('/api/auth/otp/request', { data: { email } })).status()).toBe(202);
      const verified = await member.post('/api/auth/otp/verify', {
        data: { email, code: await readCode(member, email, since) },
      });
      expect(verified.ok()).toBe(true);
      const me = (await (await member.get('/api/me')).json()) as { user: { role: string } };
      expect(me.user.role).toBe('member');
      const customers = (await (await member.get('/api/library/customers')).json()) as {
        items: { id: string; name: string }[];
      };
      const customer = customers.items.find((c) => c.name === customerName);
      expect(customer, 'the new customer is listed for a member').toBeDefined();
      const library = (await (
        await member.get(`/api/library?customer=${customer?.id}`)
      ).json()) as {
        items: { title: string }[];
      };
      expect(library.items.map((v) => v.title)).toContain(TITLES.uploaded);
    } finally {
      await member.dispose();
    }
  });

  test('refuses a file that is not a video, and says why', async ({ page }) => {
    await page.goto('/admin/upload');
    await page.locator('input[type=file]').setInputFiles({
      name: 'notes.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4'),
    });
    await expect(page.getByRole('alert').filter({ hasText: 'notes.pdf' })).toContainText(
      'Use MP4, MOV, WebM or MKV',
    );
  });

  test('Anonymised is blocked while a detection is pending; dismissing it with a reason unblocks it', async ({
    page,
  }) => {
    await skipIfNoHlsPlayback(page);
    await page.goto(`/admin/review/${ids.blocked}`);
    // The player plays this unpublished version through an admin grant.
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
      timeout: 20_000,
    });
    const detection = page.getByTestId('detection').filter({ hasText: 'ACME Logistics' }).first();
    await expect(detection).toBeVisible();

    await page.getByRole('radio', { name: /^Anonymised/ }).check();
    const ack = page.getByRole('checkbox', { name: 'I confirm this video names no customer' });
    await expect(ack).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Publish to Anonymised' })).toBeDisabled();
    await expect(page.getByText(/still pending review/)).toBeVisible();

    // Dismissing needs a reason.
    await detection.getByRole('button', { name: /^Dismiss/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Dismiss detection' });
    await expect(dialog.getByRole('button', { name: 'Dismiss detection' })).toBeDisabled();
    await dialog.getByLabel('Reason').fill('The fixture mentions a partner, not a customer.');
    await dialog.getByRole('button', { name: 'Dismiss detection' }).click();
    await expect(dialog).toBeHidden();
    const dismissed = page.locator('[data-testid=detection][data-status=dismissed]').first();
    await expect(dismissed.getByText('Dismissed', { exact: true })).toBeVisible();
    await expect(dismissed.getByText(/The fixture mentions a partner/)).toBeVisible();

    // Now the acknowledgement is offered (once nothing else is pending), and publishing needs it.
    await dismissRemaining(page, 'The fixture mentions a partner, not a customer.');
    await expect(ack).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Publish to Anonymised' })).toBeDisabled();
    await ack.check();
    await page.getByRole('button', { name: 'Publish to Anonymised' }).click();
    await expect(toastText(page, 'Published to Anonymised')).toBeVisible();
    const live = (await (await admin.get(`/api/admin/videos/${ids.blocked}`)).json()) as {
      video: { status: string; section: string };
    };
    expect(live.video).toMatchObject({ status: 'published', section: 'anonymised' });
  });

  test("shows the server's reasons word for word when it refuses a publish", async ({ page }) => {
    await page.route('**/api/admin/videos/*/publish', (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'conflict',
            message: 'This version cannot be published yet',
            details: { reasons: ['Reason one from the server', 'Reason two from the server'] },
          },
        }),
      }),
    );
    // The detection is pending, so dismiss it on the server first to get to a publishable state in the UI.
    const review = (await (await admin.get(`/api/admin/videos/${ids.scan}/review`)).json()) as {
      detections: { id: string }[];
    };
    for (const d of review.detections) {
      await admin.post(`/api/admin/detections/${d.id}/resolve`, {
        data: { action: 'dismiss', reason: 'Refusal test' },
      });
    }
    await page.goto(`/admin/review/${ids.scan}`);
    // The page renders its form before the review data arrives and resets it then: wait for the data first.
    await expect(
      page.locator('[data-testid=detection][data-status=dismissed]').first(),
    ).toBeVisible();
    await page.getByRole('radio', { name: /^Anonymised/ }).check();
    await page.getByRole('checkbox', { name: 'I confirm this video names no customer' }).check();
    await page.getByRole('button', { name: 'Publish to Anonymised' }).click();
    await expect(page.getByText('Reason one from the server')).toBeVisible();
    await expect(page.getByText('Reason two from the server')).toBeVisible();
  });
});

test.describe('video management', () => {
  test('lists videos with the state of their latest version', async ({ page }) => {
    await page.goto('/admin/videos?state=published');
    const row = page.getByRole('listitem').filter({ hasText: TITLES.published });
    await expect(row).toBeVisible();
    await expect(row.getByText('Published', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Needs review' }).click();
    await expect(page).toHaveURL(/state=needs_review/);
    await expect(row).toBeHidden();
  });

  test('editing the details saves them', async ({ page }) => {
    await page.goto(`/admin/videos/${ids.published}`);
    const title = page.getByLabel('Title', { exact: true });
    await title.fill(`${TITLES.published} (edited)`);
    await page.getByRole('button', { name: 'Save details' }).click();
    await expect(toastText(page, 'Details saved')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('(edited)');
    await title.fill(TITLES.published);
    await page.getByRole('button', { name: 'Save details' }).click();
    await expect(page.getByRole('heading', { level: 1 })).not.toContainText('(edited)');
  });

  test('deleting needs the exact title typed', async ({ page }) => {
    await page.goto(`/admin/videos/${ids.doomed}`);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this video' });
    const confirm = dialog.getByRole('button', { name: 'Delete video' });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/Type the title to confirm/).fill(TITLES.doomed.slice(0, -1));
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/Type the title to confirm/).fill(TITLES.doomed);
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page).toHaveURL(/\/admin\/videos$/);
    expect((await admin.get(`/api/admin/videos/${ids.doomed}`)).status()).toBe(404);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`accessibility (${scheme} theme)`, () => {
    test.use({ colorScheme: scheme });

    const pages: [string, () => string, string | RegExp][] = [
      ['dashboard', () => '/admin', 'Recent activity'],
      ['upload', () => '/admin/upload', 'Drop finished videos here'],
      ['review queue', () => '/admin/review', TITLES.scan],
      ['videos', () => '/admin/videos', TITLES.published],
      ['video edit', () => `/admin/videos/${ids.published}`, 'Source files'],
      ['review', () => `/admin/review/${ids.scan}`, 'Customer names'],
    ];
    for (const [name, path, ready] of pages) {
      test(`${name} has no serious violations`, async ({ page }) => {
        await page.goto(path());
        await expect(page.getByText(ready).first()).toBeVisible();
        await expect(page.getByRole('main')).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expectNoSeriousViolations(page);
      });
    }
  });
}
