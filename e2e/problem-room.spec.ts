import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, signInNewMember, test } from './fixtures';
import { notesForShare } from './helpers/quiet-notes';
import { seedPublishedVideo } from './helpers/seed';

// Staff mark a story synthetic, approve, and bind. The buyer starts a brief.
// Staff see that draft and release it. Release sends nothing.
const tag = randomBytes(3).toString('hex');
const TITLE = `Synthetic story ${tag}`;
const BUYER = `buyer.${tag}@example.test`;
const BRIEF = 'Synthetic brief edited in the browser walk';

test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;
/** New member per repeat. Share create is capped per user, so beforeAll would reuse one allowance. */
let owner: APIRequestContext;
let baseURL = '';
let videoId = '';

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
  videoId = await seedPublishedVideo(admin, {
    title: TITLE,
    section: 'anonymised',
    synthetic: true,
  });
  const rights = await admin.put(`/api/admin/videos/${videoId}/rights`, {
    data: {
      status: 'cleared',
      audience: 'external',
      channels: ['link'],
      evidenceSource: 'Synthetic permission record',
      evidenceDate: new Date().toISOString().slice(0, 10),
      caveats: 'Synthetic figures',
      approvedVersionId: null,
      reviewDueAt: null,
      expiresAt: null,
      ownerRole: 'Proof librarian',
    },
  });
  expect(rights.ok(), await rights.text()).toBe(true);
});

test.beforeEach(async ({ playwright }) => {
  owner = (await signInNewMember(playwright, baseURL, 'room')).context;
});

test.afterEach(async () => {
  await owner?.dispose();
});

test.afterAll(async () => {
  await admin?.dispose();
});

async function staffPage(browser: Browser, path: string) {
  const context = await browser.newContext({
    baseURL,
    storageState: ADMIN_STATE,
    ignoreHTTPSErrors: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(path);
  return { page, context };
}

async function verify(page: Page, email: string) {
  await page.getByLabel('Email address').fill(email);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  const code = await readCode(page.request, email, since);
  await page.getByLabel('Digit 1 of 6').click();
  await page.keyboard.type(code);
}

async function countQuiet(request: APIRequestContext, shareId: string) {
  const notes = await request.get('/api/notifications?limit=100');
  expect(notes.ok(), await notes.text()).toBe(true);
  const outbox = await request.get(`/api/dev/outbox?to=${encodeURIComponent(BUYER)}&since=0`);
  expect(outbox.ok(), await outbox.text()).toBe(true);
  const noteBody = (await notes.json()) as { items: { payload?: { shareId?: string } }[] };
  const mail = (await outbox.json()) as unknown[];
  return { notes: notesForShare(noteBody.items, shareId).length, mail: mail.length };
}

test('a playing video stays up, then staff release a draft and send nothing', async ({
  page,
  browser,
}) => {
  const created = await owner.post('/api/shares', {
    data: {
      videoIds: [videoId],
      recipients: [],
      title: `Problem room ${tag}`,
      expiry: { kind: 'days', days: 30 },
      watermark: true,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const share = (await created.json()) as { id: string; url: string };
  const token = share.url.split('/s/')[1] ?? '';

  const staff = await staffPage(browser, `/screenings/${share.id}`);
  const click = (name: string, path: string) =>
    Promise.all([
      staff.page.waitForResponse(
        (response) => response.url().includes(path) && response.request().method() === 'POST',
      ),
      staff.page.getByRole('button', { name }).click(),
    ]);

  await page.goto(`/s/${token}`);
  await verify(page, BUYER);
  await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  await expect(page.locator('video')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'These videos are no longer available' }),
  ).toHaveCount(0);

  await staff.page.getByLabel('Name').fill('Invoice delay');
  await staff.page.getByLabel('Statement').fill('Invoices wait on a missing match.');
  await staff.page.getByLabel('Assumption').fill('Days');
  await staff.page.getByLabel('Unit').fill('days');
  const approved = await click('Approve', '/problem-template');
  expect(approved[0].ok(), await approved[0].text()).toBe(true);
  const bound = await click('Bind', '/problem-proof');
  expect(bound[0].ok(), await bound[0].text()).toBe(true);

  await page.reload();
  await expect(page.getByLabel('Days')).toBeVisible();
  await page.getByLabel('Days').fill('12');
  await Promise.all([
    page.waitForResponse(
      (response) => response.url().includes('/room/assumptions') && response.ok(),
    ),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  await page.getByLabel('Champion brief').fill(BRIEF);
  await Promise.all([
    page.waitForResponse((response) => response.url().includes('/room/brief') && response.ok()),
    page.getByRole('button', { name: 'Save brief' }).click(),
  ]);
  await expect(page.getByText('draft')).toBeVisible();

  await staff.page.reload();
  await expect(staff.page.getByText(BRIEF)).toBeVisible();
  const before = await countQuiet(owner, share.id);
  const released = await Promise.all([
    staff.page.waitForResponse(
      (response) => response.url().includes('/release') && response.request().method() === 'POST',
    ),
    staff.page.getByRole('button', { name: 'Release' }).click(),
  ]);
  expect(released[0].ok(), await released[0].text()).toBe(true);
  await expect(staff.page.getByText('released')).toBeVisible();
  expect(await countQuiet(owner, share.id)).toEqual(before);
  await expect(staff.page.getByRole('button', { name: 'Release' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByText('released')).toHaveText('released');
  await expect(page.getByText(BRIEF)).toHaveText(BRIEF);
  await staff.context.close();
});
