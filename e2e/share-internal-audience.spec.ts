import { randomBytes } from 'node:crypto';
import type { APIRequestContext, BrowserContext } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, signInNewMember, test, uniqueEmail } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';

// A link created while a story is external stops showing it on the share page once the audience
// is internal, and shows it again when the audience is external. Synthetic titles only.
const tag = randomBytes(3).toString('hex');
const HIDDEN = `Internal only briefing ${tag}`;
const KEPT = `External walkthrough ${tag}`;

test.use({ storageState: ADMIN_STATE });

let admin: APIRequestContext;
let baseURL = '';
let token = '';
let hiddenId = '';
let keptId = '';
let viewerEmail = '';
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

async function setAudience(audience: 'internal' | 'external') {
  await setVideoAudience(hiddenId, audience);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(300_000);
  // `baseURL` is per test. Reading it here would run this hook before every repeat and create a
  // share each time, which spends the hourly allowance.
  baseURL = String(test.info().project.use.baseURL ?? '');
  admin = await playwright.request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL,
      'CF-Connecting-IP': '10.251.251.51',
    },
  });
  hiddenId = await seedPublishedVideo(admin, { title: HIDDEN, section: 'anonymised' });
  keptId = await seedPublishedVideo(admin, { title: KEPT, section: 'anonymised' });
  // A fresh member, not the shared admin: the hourly screening allowance is per person.
  const owner = await signInNewMember(playwright, baseURL, 'lx1');
  const created = await owner.context.post('/api/shares', {
    data: {
      videoIds: [hiddenId, keptId],
      recipients: [],
      title: `LX1 screening ${tag}`,
      message: 'Two synthetic stories.',
      expiry: { kind: 'days', days: 30 },
      watermark: false,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  token = ((await created.json()) as { url: string }).url.split('/s/')[1] ?? '';
  await owner.context.dispose();

  viewerEmail = uniqueEmail('buyer');
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(`/s/${token}`);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
  ).toBeVisible();
  await page.getByLabel('Email address').fill(viewerEmail);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('Digit 1 of 6').click();
  await page.keyboard.type(await readCode(page.request, viewerEmail, since));
  await expect(page.getByRole('heading', { level: 1, name: HIDDEN })).toBeVisible();
  await expect(page.getByText(KEPT)).toBeVisible();
  viewerState = await context.storageState();
  await context.close();
});

test.afterAll(async () => {
  await admin?.dispose();
});

test('the share page hides an internal-only video and shows it again when it is external', async ({
  browser,
}) => {
  await setAudience('external');
  const context = await browser.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: viewerState,
  });
  const page = await context.newPage();
  await page.goto(`/s/${token}`);
  await expect(page.getByRole('heading', { level: 1, name: HIDDEN })).toBeVisible();
  await expect(page.getByText(KEPT)).toBeVisible();

  const landing = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
  const landingPage = await landing.newPage();
  await landingPage.goto(`/s/${token}`);
  await expect(
    landingPage.getByRole('heading', {
      level: 1,
      name: 'Verify your email to open this screening',
    }),
  ).toBeVisible();
  await expect(landingPage.getByText(HIDDEN)).toHaveCount(0);

  await setAudience('internal');
  await page.goto(`/s/${token}`);
  await expect(page.getByRole('heading', { level: 1, name: KEPT })).toBeVisible();
  await expect(page.getByText(HIDDEN)).toHaveCount(0);
  await landingPage.goto(`/s/${token}`);
  await expect(
    landingPage.getByRole('heading', {
      level: 1,
      name: 'Verify your email to open this screening',
    }),
  ).toBeVisible();
  await expect(landingPage.getByText(HIDDEN)).toHaveCount(0);
  await expect(landingPage.getByText(KEPT)).toHaveCount(0);

  await setAudience('external');
  await page.goto(`/s/${token}`);
  await expect(page.getByRole('heading', { level: 1, name: HIDDEN })).toBeVisible();
  await expect(page.getByText(KEPT)).toBeVisible();
  await landingPage.goto(`/s/${token}`);
  await expect(
    landingPage.getByRole('heading', {
      level: 1,
      name: 'Verify your email to open this screening',
    }),
  ).toBeVisible();

  await context.close();
  await landing.close();
});

test('an all-internal link keeps unverified visitors on verify and shows verified viewers the empty room', async ({
  browser,
}) => {
  await setVideoAudience(hiddenId, 'internal');
  await setVideoAudience(keptId, 'internal');
  try {
    // Before verification, an all-internal link is indistinguishable from any unknown token.
    const anon = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
    const anonPage = await anon.newPage();
    await anonPage.goto(`/s/${token}`);
    await expect(
      anonPage.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await expect(anonPage.getByText(HIDDEN)).toHaveCount(0);
    await expect(anonPage.getByText(KEPT)).toHaveCount(0);
    await anonPage.goto('/s/not-a-real-token');
    await expect(
      anonPage.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await anon.close();

    // After verification, the room shows the empty state and never reveals internal titles.
    const context = await browser.newContext({
      baseURL,
      ignoreHTTPSErrors: true,
      storageState: viewerState,
    });
    const page = await context.newPage();
    await page.goto(`/s/${token}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'These videos are no longer available' }),
    ).toBeVisible();
    await expect(page.getByText(/0 videos/)).toHaveCount(0);
    await expect(page.getByText(HIDDEN)).toHaveCount(0);
    await expect(page.getByText(KEPT)).toHaveCount(0);
    await expect(page.getByLabel('Email address')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Send code' })).toHaveCount(0);
    await context.close();
  } finally {
    await setVideoAudience(hiddenId, 'external');
    await setVideoAudience(keptId, 'external');
  }
});
