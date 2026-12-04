import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Browser, BrowserContext, Page, Request } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, signInNewMember, test, uniqueEmail } from './fixtures';
import { emulatePageVisibility } from './helpers/page-visibility';
import { seedPublishedVideo } from './helpers/seed';

// A story revoked while the buyer is away leaves the reel when the document is shown again.
// The room then plays the next story, or the first one left, and the empty state only when none remain.
// Synthetic titles only.
const tag = randomBytes(3).toString('hex');
const FIRST = `Synthetic opening ${tag}`;
const SECOND = `Synthetic follow-up ${tag}`;

test.use({ storageState: ADMIN_STATE });
test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;
let baseURL = '';
let token = '';
let firstId = '';
let secondId = '';
let viewerState: Awaited<ReturnType<BrowserContext['storageState']>>;

const rights = (audience: 'internal' | 'external') => ({
  status: 'illustrative' as const,
  audience,
  channels: [] as string[],
  evidenceSource: null,
  evidenceDate: null,
  caveats: null,
  approvedVersionId: null,
  reviewDueAt: null,
  expiresAt: null,
  ownerRole: null,
});

async function setVideoAudience(videoId: string, audience: 'internal' | 'external') {
  const res = await admin.put(`/api/admin/videos/${videoId}/rights`, { data: rights(audience) });
  expect(res.ok(), await res.text()).toBe(true);
}

function isReel(request: Request): boolean {
  return (
    request.method() === 'GET' &&
    /\/api\/public\/s\/[^/]+\/reel$/.test(new URL(request.url()).pathname)
  );
}

/** Hides the page, runs `during`, and fails if that already reloads the reel. */
async function whileHidden(page: Page, during: () => Promise<void>) {
  await emulatePageVisibility(page, 'hidden');
  let fetched = false;
  const onRequest = (request: Request) => {
    if (isReel(request)) fetched = true;
  };
  page.on('request', onRequest);
  try {
    await during();
    await page.waitForTimeout(400);
  } finally {
    page.off('request', onRequest);
  }
  expect(fetched).toBe(false);
}

async function show(page: Page) {
  const reel = page.waitForResponse((response) => isReel(response.request()) && response.ok());
  await emulatePageVisibility(page, 'visible');
  await reel;
}

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(300_000);
  baseURL = String(test.info().project.use.baseURL ?? '');
  admin = await playwright.request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL,
      'CF-Connecting-IP': '10.251.251.61',
    },
  });
  firstId = await seedPublishedVideo(admin, { title: FIRST, section: 'anonymised' });
  secondId = await seedPublishedVideo(admin, { title: SECOND, section: 'anonymised' });
  const owner = await signInNewMember(playwright, baseURL, 'reel');
  const created = await owner.context.post('/api/shares', {
    data: {
      videoIds: [firstId, secondId],
      recipients: [],
      title: `Reel revocation ${tag}`,
      message: 'Two synthetic stories.',
      expiry: { kind: 'days', days: 30 },
      watermark: false,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  token = ((await created.json()) as { url: string }).url.split('/s/')[1] ?? '';
  await owner.context.dispose();

  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(`/s/${token}`);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
  ).toBeVisible();
  const email = uniqueEmail('buyer');
  await page.getByLabel('Email address').fill(email);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('Digit 1 of 6').click();
  await page.keyboard.type(await readCode(page.request, email, since));
  await expect(page.getByRole('heading', { level: 1, name: FIRST })).toBeVisible();
  await expect(page.getByText(SECOND)).toBeVisible();
  viewerState = await context.storageState();
  await context.close();
});

test.afterAll(async () => {
  await admin?.dispose();
});

async function openRoom(browser: Browser) {
  const context = await browser.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: viewerState,
  });
  const page = await context.newPage();
  await page.goto(`/s/${token}`);
  await expect(page.getByRole('heading', { level: 1, name: FIRST })).toBeVisible();
  return { context, page };
}

test('a revoked story disappears after the page is hidden and shown, and the next story plays', async ({
  browser,
}) => {
  await setVideoAudience(firstId, 'external');
  await setVideoAudience(secondId, 'external');
  const { context, page } = await openRoom(browser);
  try {
    await whileHidden(page, () => setVideoAudience(firstId, 'internal'));
    await expect(page.getByRole('heading', { level: 1, name: FIRST })).toBeVisible();
    await show(page);
    const heading = page.getByRole('heading', { level: 1, name: SECOND });
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(page.getByRole('heading', { name: FIRST })).toHaveCount(0);
    await expect(page.getByRole('button', { name: new RegExp(FIRST) })).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'These videos are no longer available' }),
    ).toHaveCount(0);
    await expect(
      page.getByText(`${FIRST} is no longer available. Now showing ${SECOND}.`),
    ).toBeVisible();
  } finally {
    await setVideoAudience(firstId, 'external');
    await context.close();
  }
});

test('the first remaining story plays when the last one is revoked, and an empty reel says so', async ({
  browser,
}) => {
  await setVideoAudience(firstId, 'external');
  await setVideoAudience(secondId, 'external');
  const { context, page } = await openRoom(browser);
  try {
    await page.getByRole('button', { name: new RegExp(SECOND) }).click();
    await expect(page.getByRole('heading', { level: 1, name: SECOND })).toBeVisible();
    await whileHidden(page, () => setVideoAudience(secondId, 'internal'));
    await show(page);
    await expect(page.getByRole('heading', { level: 1, name: FIRST })).toBeVisible();
    await expect(page.getByRole('heading', { name: SECOND })).toHaveCount(0);
    await expect(page.getByRole('button', { name: new RegExp(SECOND) })).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'These videos are no longer available' }),
    ).toHaveCount(0);

    await whileHidden(page, () => setVideoAudience(firstId, 'internal'));
    await show(page);
    const empty = page.getByRole('heading', {
      level: 1,
      name: 'These videos are no longer available',
    });
    await expect(empty).toBeVisible();
    await expect(empty).toBeFocused();
    await expect(page.getByRole('heading', { name: FIRST })).toHaveCount(0);
    await expect(page.getByText('These videos are no longer available. Ask')).toBeVisible();
  } finally {
    await setVideoAudience(firstId, 'external');
    await setVideoAudience(secondId, 'external');
    await context.close();
  }
});
