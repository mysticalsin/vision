import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import {
  ADMIN_STATE,
  expect,
  readCode,
  signInThroughUi,
  test,
  toastText,
  uniqueEmail,
} from './fixtures';
import { skipIfNoHlsPlayback } from './helpers/playback';

// The whole product in one story, through the real interface wherever there is one: an admin uploads two videos,
// reviews them (detection evidence, customer confirmation, dismissal) and publishes one to Customers and one to
// Anonymised; a member finds both, builds a two-video screening (named-customer acknowledgement included) and shares it;
// an invited viewer and a forwarded viewer watch it; the member reads the analytics; the admin revokes the screening
// from All screenings; the viewer lands on the ended page at the next action.
// Everything is created here under a unique tag, so the test depends on no other spec.
const FIXTURE = new URL('../services/media/tests/fixtures/sample.mp4', import.meta.url);
const tag = randomBytes(3).toString('hex');
const TITLES = {
  customers: `Journey customer story ${tag}`,
  anonymised: `Journey anonymised story ${tag}`,
  screening: `Journey screening ${tag}`,
};
const CUSTOMER = `Journey Customer ${tag}`;

test.use({ storageState: ADMIN_STATE });

/** A browser context of its own: no storage state (never the admin's) and its own network as far as rate limits go. */
async function isolatedContext(browser: Browser, baseURL: string) {
  const octet = () => 1 + Math.floor(Math.random() * 253);
  return browser.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: { cookies: [], origins: [] },
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'CF-Connecting-IP': `10.${octet()}.${octet()}.${octet()}` },
  });
}

/** Dismisses every detection still pending, one at a time (earlier seeds' customers know this fixture's text). */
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

/** Email, then the six code boxes: the viewer's sign-in on a screening link. */
async function enterRoom(page: Page, token: string, email: string, title: string) {
  await page.goto(`/s/${token}`);
  await page.getByLabel('Email address').fill(email);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  const code = await readCode(page.request, email, since);
  await page.getByLabel('Digit 1 of 6').click();
  await page.keyboard.type(code);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByRole('group', { name: /video player/i })).toBeVisible();
}

/**
 * Chooses Allow (optional watch analytics wait for it), presses play, waits until the player has reported it, then
 * pauses so the 10 s clip cannot end and move on.
 */
async function playAndWatch(page: Page) {
  const ask = page.getByRole('region', { name: 'Share how you watch?' });
  await ask.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(ask).toBeHidden();
  const play = page.getByRole('button', { name: 'Play', exact: true });
  await expect(play).toBeVisible({ timeout: 20_000 });
  const reported = page.waitForRequest(
    (r) =>
      r.method() === 'POST' &&
      r.url().endsWith('/events') &&
      r.postData()?.includes('"play"') === true,
  );
  await play.click();
  await reported;
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
}

/** Uploads the fixture as `<title>.mp4`, waits for the pipeline, and opens the video's review page. */
async function uploadAndOpenReview(admin: Page, title: string) {
  await admin.goto('/admin/upload');
  await admin.locator('input[type=file]').setInputFiles({
    name: `${title}.mp4`,
    mimeType: 'video/mp4',
    buffer: readFileSync(FIXTURE),
  });
  const card = admin.getByRole('listitem').filter({ hasText: `${title}.mp4` });
  await expect(card.getByText('Uploaded', { exact: true })).toBeVisible({ timeout: 60_000 });
  // The card polls the pipeline every five seconds.
  const review = card.getByRole('link', { name: 'Review', exact: true });
  await expect(review).toBeVisible({ timeout: 120_000 });
  await review.click();
  await expect(admin.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

test('upload, review, publish, share, watch, analyse, revoke', async ({
  page: admin,
  browser,
  baseURL,
}) => {
  await skipIfNoHlsPlayback(admin);
  test.setTimeout(480_000);
  const base = baseURL ?? '';
  const member = { email: uniqueEmail('member'), invitee: uniqueEmail('customer') };
  const forwarded = uniqueEmail('colleague');
  const screening = { id: '', token: '' };

  await test.step('admin uploads the first video with the uploader and reviews it: customer confirmed, published to Customers', async () => {
    await uploadAndOpenReview(admin, TITLES.customers);

    // On a fresh database nothing is known yet, so the name comes from the transcript and has no frame (the card says
    // so); once customers exist (other specs ran first) it is matched on screen and has one.
    const detection = admin.getByTestId('detection').first();
    await expect(detection).toBeVisible();
    await expect(detection).toContainText('ACME Logistics');
    await expect(detection).toContainText(/Confidence \d+%/);

    await admin.getByRole('radio', { name: /^Customers/ }).check();
    await expect(admin.getByRole('button', { name: 'Publish to Customers' })).toBeDisabled();
    await detection.getByRole('button', { name: /^Confirm customer/ }).click();
    const dialog = admin.getByRole('dialog', { name: 'Confirm customer' });
    await dialog.getByRole('radio', { name: 'A new customer' }).check();
    await dialog.getByLabel('Customer name').fill(CUSTOMER);
    await dialog.getByRole('button', { name: 'Confirm customer' }).click();
    await expect(dialog).toBeHidden();
    await dismissRemaining(admin, 'Matched an unrelated customer in the fixture.');

    await admin.getByRole('radio', { name: /^Customers/ }).check();
    await expect(admin.getByText('Ready to publish')).toBeVisible();
    await admin.getByRole('button', { name: 'Publish to Customers' }).click();
    await expect(toastText(admin, 'Published to Customers')).toBeVisible();
  });

  await test.step('admin reviews the second: the detection now matches the customer with its evidence frame, is dismissed, and the video is published as Anonymised', async () => {
    await uploadAndOpenReview(admin, TITLES.anonymised);

    // The first video made this customer known (the fixture text is one of its aliases): the match comes with the frame.
    const detection = admin.getByTestId('detection').filter({ hasText: CUSTOMER }).first();
    await expect(detection).toBeVisible();
    const frame = detection.getByRole('img', { name: /where "ACME Logistics" was detected/ });
    await expect(frame).toBeVisible();
    await expect
      .poll(() => frame.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);

    await admin.getByRole('radio', { name: /^Anonymised/ }).check();
    const ack = admin.getByRole('checkbox', { name: 'I confirm this video names no customer' });
    await expect(ack).toBeDisabled();
    await dismissRemaining(admin, 'The fixture mentions a partner, not a customer.');
    await expect(ack).toBeEnabled();
    await ack.check();
    await admin.getByRole('button', { name: 'Publish to Anonymised' }).click();
    await expect(toastText(admin, 'Published to Anonymised')).toBeVisible();
  });

  const memberContext = await isolatedContext(browser, base);
  const staff = await memberContext.newPage();

  await test.step('a member signs in, finds both videos and builds a two-video screening', async () => {
    await signInThroughUi(staff, member.email);
    await expect(staff.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();

    // The anonymised video is in its section; the customer one is under the customer the admin confirmed.
    await staff.goto('/anonymised');
    await expect(staff.getByRole('article').filter({ hasText: TITLES.anonymised })).toBeVisible();
    await staff.goto('/customers');
    await staff.getByRole('link', { name: new RegExp(CUSTOMER) }).click();
    const tile = staff.getByRole('article').filter({ hasText: TITLES.customers });
    await expect(tile).toBeVisible();
    await tile
      .getByRole('link', { name: new RegExp(TITLES.customers) })
      .first()
      .click();
    await expect(staff.getByRole('heading', { level: 1, name: TITLES.customers })).toBeVisible();
    await staff.getByRole('button', { name: 'Add to reel' }).click();

    // Search answers from what is said and shown in the videos (the fake AI gives every video the same words),
    // not from titles: it finds something, and the Anonymised section leads to the other video.
    const box = staff.getByRole('searchbox', { name: 'Search the library' });
    await box.fill('invoice');
    await box.press('Enter');
    await expect(staff.getByRole('article').first()).toBeVisible();
    await staff.goto('/anonymised');
    const hit = staff.getByRole('article').filter({ hasText: TITLES.anonymised });
    await expect(hit).toBeVisible();
    await hit
      .getByRole('link', { name: new RegExp(TITLES.anonymised) })
      .first()
      .click();
    await expect(staff.getByRole('heading', { level: 1, name: TITLES.anonymised })).toBeVisible();
    await staff.getByRole('button', { name: 'Add to reel' }).click();
    const tray = staff.getByRole('region', { name: 'Reel' });
    await expect(tray.getByText('2 videos in reel')).toBeVisible();
    await tray.getByRole('link', { name: 'Create screening' }).click();

    await expect(staff.getByRole('list', { name: 'Videos in screening' })).toContainText(
      TITLES.customers,
    );
    await expect(staff.getByRole('list', { name: 'Videos in screening' })).toContainText(
      TITLES.anonymised,
    );
    await staff.getByLabel('Title').fill(TITLES.screening);
    const recipients = staff.getByLabel('Add recipients');
    await recipients.fill(member.invitee);
    await recipients.press('Enter');
    await staff.getByRole('button', { name: 'Create screening' }).last().click();

    // The first video names a customer: nothing is created before the acknowledgement.
    const dialog = staff.getByRole('dialog', { name: 'This screening names customers' });
    await expect(dialog).toContainText(CUSTOMER);
    const confirm = dialog.getByRole('button', { name: 'Confirm and create' });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /allowed to show these customers/ }).check();
    await confirm.click();

    await expect(staff.getByRole('heading', { level: 1, name: 'Screening created' })).toBeVisible();
    const link = await staff.getByLabel('Screening link').inputValue();
    screening.token = link.split('/s/')[1] ?? '';
    expect(screening.token).toMatch(/^[\w-]{20,}$/);
    const analytics = staff.getByRole('link', { name: 'View analytics' });
    screening.id = (await analytics.getAttribute('href'))?.split('/screenings/')[1] ?? '';
    expect(screening.id).toMatch(/^[0-9A-Z]{26}$/);
  });

  const invitedContext = await isolatedContext(browser, base);
  const invited = await invitedContext.newPage();
  const forwardedContext = await isolatedContext(browser, base);
  const colleague = await forwardedContext.newPage();

  await test.step('the invited viewer and a forwarded viewer watch through the viewer interface', async () => {
    await enterRoom(invited, screening.token, member.invitee, TITLES.customers);
    await expect(invited.getByTestId('watermark')).toHaveText(member.invitee);
    const playlist = invited.getByRole('region', { name: TITLES.screening });
    await expect(playlist.getByRole('listitem')).toHaveCount(2);
    await playAndWatch(invited);

    await enterRoom(colleague, screening.token, forwarded, TITLES.customers);
    await expect(colleague.getByText(`Watching as ${forwarded}`)).toBeVisible();
    await playAndWatch(colleague);
  });

  await test.step('the member sees opens, plays and the forward in the analytics', async () => {
    await staff.goto(`/screenings/${screening.id}`);
    const kpi = (label: string) => staff.getByTestId(`kpi-${label}`).locator('dd');
    await expect(async () => {
      await staff.reload();
      await expect(kpi('Viewers')).toHaveText('2', { timeout: 2_000 });
      await expect(kpi('Plays')).toHaveText('2', { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(kpi('Forwards')).toHaveText('1');
    const table = staff.getByRole('table', { name: 'Viewers' });
    await expect(
      table.getByRole('row').filter({ hasText: member.invitee }).getByText('Invited'),
    ).toBeVisible();
    const row = table.getByRole('row').filter({ hasText: forwarded });
    await expect(row.getByText('Forwarded')).toBeVisible();
    await expect(row).toContainText('mantu.com');
    await expect(staff.getByRole('list', { name: 'Activity' })).toContainText(forwarded);

    // The invited viewer moves on to the second video of the screening.
    await invited
      .getByRole('region', { name: TITLES.screening })
      .getByRole('button', { name: new RegExp(TITLES.anonymised) })
      .click();
    await expect(invited.getByRole('heading', { level: 1, name: TITLES.anonymised })).toBeVisible();
    await expect(invited.getByText('Video 2 of 2')).toBeVisible();
  });

  await test.step('the admin revokes it from All screenings; the viewer sees the ended page', async () => {
    await admin.goto('/admin/screenings');
    const row = admin.getByRole('row').filter({ hasText: TITLES.screening });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: `Revoke screening ${TITLES.screening}` }).click();
    await admin
      .getByRole('dialog', { name: 'Revoke this screening?' })
      .getByRole('button', { name: 'Revoke screening' })
      .click();
    await expect(admin.getByRole('row').filter({ hasText: TITLES.screening })).toHaveCount(0);
    await admin.getByRole('tab', { name: 'Revoked' }).click();
    await expect(admin.getByRole('row').filter({ hasText: TITLES.screening })).toContainText(
      'Revoked',
    );

    // The next action is picking a video. The player's own refresh may reach the ended page first.
    await invited
      .getByRole('region', { name: TITLES.screening })
      .getByRole('button', { name: new RegExp(TITLES.customers) })
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    await expect(
      invited.getByRole('heading', { level: 1, name: 'This screening has ended' }),
    ).toBeVisible();
    await expect(invited.locator('video')).toHaveCount(0);

    await staff.goto(`/screenings/${screening.id}`);
    await expect(staff.getByTestId('share-status')).toHaveText('Revoked');
  });

  await Promise.all([memberContext.close(), invitedContext.close(), forwardedContext.close()]);
});
