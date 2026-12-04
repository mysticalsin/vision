import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, signInNewMember, test } from './fixtures';
import { expectNoSeriousViolations } from './helpers/a11y';
import { seedPublishedVideo } from './helpers/seed';

// Screening rooms end to end, with synthetic people and stories only (`.example` domains): the rights check in
// the builder, a domain-locked link, a private question answered by staff and confirmed by the buyer.
const tag = randomBytes(3).toString('hex');
const TITLES = {
  withdrawn: `Withdrawn story ${tag}`,
  illustration: `Illustrative story ${tag}`,
};
const ids = {} as Record<keyof typeof TITLES, string>;
const BUYER = `ana.${tag}@buyer.example`;
const OUTSIDER = `dee.${tag}@elsewhere.example`;
const QUESTION = `What would onboarding cost for 40 entities? (${tag})`;
const ANSWER = 'Roughly six weeks; we will walk through the plan on Thursday.';

test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;
let owner: APIRequestContext;
let baseURL = '';
const room = {} as { id: string; token: string };

const rights = (status: string) => ({
  status,
  audience: null,
  channels: [],
  evidenceSource: null,
  evidenceDate: null,
  caveats: status === 'illustrative' ? 'Figures are illustrative' : null,
  approvedVersionId: null,
  reviewDueAt: null,
  expiresAt: null,
  ownerRole: 'Proof librarian',
});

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
      'CF-Connecting-IP': '10.252.252.1',
    },
  });
  ids.withdrawn = await seedPublishedVideo(admin, {
    title: TITLES.withdrawn,
    section: 'anonymised',
  });
  ids.illustration = await seedPublishedVideo(admin, {
    title: TITLES.illustration,
    section: 'anonymised',
  });
  for (const [key, status] of [
    ['withdrawn', 'revoked'],
    ['illustration', 'illustrative'],
  ] as const) {
    const res = await admin.put(`/api/admin/videos/${ids[key]}/rights`, { data: rights(status) });
    expect(res.ok(), await res.text()).toBe(true);
  }
  owner = (await signInNewMember(playwright, baseURL, 'rooms')).context;
});
test.afterAll(async () => {
  await owner?.dispose();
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

test.describe('choosing stories', () => {
  test.use({ storageState: ADMIN_STATE });

  test('the builder shows each story’s rights, refuses a withdrawn one and locks the link to exact domains', async ({
    page,
  }) => {
    await page.goto(`/screenings/new?videos=${ids.withdrawn},${ids.illustration}`);
    const verdicts = page.getByRole('list', { name: 'Sharing rights' });
    await expect(verdicts).toContainText(
      `${TITLES.withdrawn}: Sharing rights were withdrawn. Remove it to continue.`,
    );
    await expect(verdicts).toContainText('Shown to viewers as an illustration');
    await expect(verdicts).toContainText('Caveats: Figures are illustrative');
    const create = page.getByRole('button', { name: 'Create screening' }).last();
    await expect(create).toBeDisabled();

    await page.getByRole('button', { name: `Remove ${TITLES.withdrawn} from screening` }).click();
    await expect(verdicts).not.toContainText(TITLES.withdrawn);

    const lock = page.getByLabel('Limit to organisations (optional)');
    await lock.fill('*.buyer.example');
    await expect(page.getByText('Use exact domains (no * or @): *.buyer.example')).toBeVisible();
    await expect(create).toBeDisabled();
    await lock.fill('Buyer.Example');
    await expect(page.getByLabel('Summary').getByText('1 organisation + invited')).toBeVisible();
    await expect(create).toBeEnabled();

    await page.getByLabel('Title (optional)').fill(`Locked room ${tag}`);
    await create.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Screening created' })).toBeVisible();
    const link = await page.getByLabel('Screening link').inputValue();
    room.token = link.split('/s/')[1] ?? '';
    const analytics = page.getByRole('link', { name: 'View analytics' });
    room.id = (await analytics.getAttribute('href'))?.split('/screenings/')[1] ?? '';
    expect(room.id).toMatch(/^[0-9A-Z]{26}$/);
    await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();
  });
});

test.describe('the locked room', () => {
  test('an address outside the lock gets the same answer as an allowed one, and no code', async ({
    page,
  }) => {
    await page.goto(`/s/${room.token}`);
    // The lock is not advertised here. Naming it, or the sender, would tell a live token from a dead one.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await expect(page.getByText(/^Limited to invited people/)).toHaveCount(0);
    await page.getByLabel('Email address').fill(OUTSIDER);
    const since = Date.now();
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
    await expect(
      page.getByText(
        'If this address can view this link, a code is on its way. Otherwise ask the person who shared it.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);

    // A code to an allowed address arrives; by then an outside one would have too.
    const allowedSince = Date.now();
    const sent = await page.request.post(`/api/public/s/${room.token}/otp/request`, {
      data: { email: BUYER },
      headers: { 'X-Vision-Request': '1', Origin: new URL(page.url()).origin },
    });
    expect(sent.status()).toBe(202);
    await readCode(page.request, BUYER, allowedSince);
    const outbox = await page.request.get(
      `/api/dev/outbox?to=${encodeURIComponent(OUTSIDER)}&since=${since}`,
    );
    expect(await outbox.json()).toEqual([]);

    await page.getByRole('button', { name: 'Use a different email' }).click();
    await page.getByLabel('Email address').fill(OUTSIDER);
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.getByLabel('Digit 1 of 6').click();
    await page.keyboard.type('123456');
    await expect(page.getByRole('alert')).toContainText('That code is not valid or has expired');
    await expect(page.getByRole('alert')).not.toContainText(/limited|invited|buyer\.example/);
  });

  test('a buyer asks privately, staff answers from the queue, and the buyer confirms it resolved', async ({
    page,
    browser,
  }) => {
    await page.goto(`/s/${room.token}`);
    await verify(page, BUYER);
    await expect(page.getByRole('heading', { level: 1, name: TITLES.illustration })).toBeVisible();
    await expect(page.getByText('Illustration: not evidence from a named client')).toBeVisible();

    const panel = page.getByRole('region', { name: 'Ask a question' });
    await panel.getByLabel('Your question').fill(QUESTION);
    await panel.getByRole('button', { name: 'Send question' }).click();
    await expect(panel.getByText('Question sent. You will see the answer here.')).toBeVisible();
    await expect(panel.getByRole('list', { name: 'Your questions' })).toContainText(
      'Waiting for an answer',
    );

    const staff = await staffPage(browser, `/screenings/${room.id}`);
    await expect(
      staff.page.getByText(/Limited to buyer\.example and invited people/),
    ).toBeVisible();
    const queue = staff.page.getByRole('list', { name: 'Questions' });
    const item = queue.getByRole('listitem').filter({ hasText: QUESTION });
    await expect(item).toContainText(BUYER);
    await expect(item).toContainText('Needs an answer');
    await item.getByRole('textbox', { name: 'Answer' }).fill(ANSWER);
    await item.getByRole('button', { name: 'Send answer' }).click();
    await expect(item.getByText('Answer saved.')).toBeVisible();
    await staff.page.reload();
    await expect(
      staff.page
        .getByRole('list', { name: 'Questions' })
        .getByRole('listitem')
        .filter({ hasText: QUESTION }),
    ).toContainText('Answered, waiting for the viewer');

    await page.reload();
    const mine = page.getByRole('region', { name: 'Ask a question' });
    await expect(mine).toContainText(ANSWER);
    await mine.getByRole('button', { name: 'This answers my question' }).click();
    await expect(mine.getByRole('list', { name: 'Your questions' })).toContainText('Resolved');

    await staff.page.reload();
    await expect(
      staff.page
        .getByRole('list', { name: 'Questions' })
        .getByRole('listitem')
        .filter({ hasText: QUESTION }),
    ).toContainText('Resolved by the viewer');
    await staff.context.close();
  });

  test('optional watch analytics: nothing before a choice, Allow records watching, No, thanks records nothing', async ({
    browser,
  }) => {
    const people = [
      { email: `eve.${tag}@buyer.example`, choice: 'Allow' },
      { email: `fay.${tag}@buyer.example`, choice: 'No, thanks' },
    ] as const;
    for (const { email, choice } of people) {
      const context = await browser.newContext({
        baseURL,
        ignoreHTTPSErrors: true,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      const sent: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/events')) sent.push(r.url());
      });
      await page.goto(`/s/${room.token}`);
      await verify(page, email);
      const ask = page.getByRole('region', { name: 'Share how you watch?' });
      await expect(ask).toBeVisible();
      await expect(ask.getByRole('button', { name: 'Allow', exact: true })).toBeEnabled();
      expect(sent, `${email} before a choice`).toEqual([]);

      await ask.getByRole('button', { name: choice, exact: true }).click();
      await expect(ask).toBeHidden();
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      await expect
        .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime))
        .toBeGreaterThan(1);
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      if (choice === 'Allow') await expect.poll(() => sent.length).toBeGreaterThan(0);
      else expect(sent, `${email} after No, thanks`).toEqual([]);

      await page.reload();
      await expect(
        page.getByRole('heading', { level: 1, name: TITLES.illustration }),
      ).toBeVisible();
      await expect(page.getByRole('region', { name: 'Share how you watch?' })).toHaveCount(0);
      await context.close();
    }

    const detail = (await (await admin.get(`/api/shares/${room.id}`)).json()) as {
      timeline: { email: string; type: string }[];
    };
    const watched = (email: string) => detail.timeline.filter((t) => t.email === email);
    expect(watched(people[0].email).map((t) => t.type)).toEqual(expect.arrayContaining(['play']));
    expect(watched(people[1].email)).toEqual([]);
  });

  test('the only viewer, having declined tracking, is labelled Declined tracking', async ({
    browser,
  }) => {
    const created = await owner.post('/api/shares', {
      data: {
        videoIds: [ids.illustration],
        recipients: [],
        title: `Declined only ${tag}`,
        expiry: { kind: 'days', days: 7 },
        watermark: true,
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const share = (await created.json()) as { id: string; url: string };
    const token = share.url.split('/s/')[1] ?? '';
    const email = `no.${tag}@buyer.example`;

    const context = await browser.newContext({
      baseURL,
      ignoreHTTPSErrors: true,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    await page.goto(`/s/${token}`);
    await verify(page, email);
    await page
      .getByRole('region', { name: 'Share how you watch?' })
      .getByRole('button', { name: 'No, thanks', exact: true })
      .click();
    await context.close();

    const staff = await staffPage(browser, `/screenings/${share.id}`);
    await expect(staff.page.getByText('No views yet')).toHaveCount(0);
    await expect(staff.page.getByTestId('kpi-Viewers').locator('dd')).toHaveText('0');
    const row = staff.page.getByRole('table', { name: 'Viewers' }).getByRole('row').filter({
      hasText: email,
    });
    await expect(row).toBeVisible();
    const label = row.getByRole('rowheader').getByText('Declined tracking');
    await expect(label).toBeVisible();
    await expect(row.getByRole('cell').filter({ hasText: '—' })).toHaveCount(0);

    const show = async (mode: 'light' | 'dark', width: number, height: number) => {
      await staff.page.evaluate((value) => localStorage.setItem('vision-theme', value), mode);
      await staff.page.emulateMedia({ colorScheme: mode });
      await staff.page.setViewportSize({ width, height });
      await staff.page.reload();
      await expect(label).toBeVisible();
      await label.scrollIntoViewIfNeeded();
      if (process.env['QA_SHOTS'] === '1') {
        mkdirSync('/opt/cursor/artifacts', { recursive: true });
        await staff.page.screenshot({
          path: `/opt/cursor/artifacts/declined-${mode}-${width}.png`,
        });
      }
    };
    await show('light', 1440, 900);
    await show('dark', 1440, 900);
    await show('light', 375, 812);
    const box = await label.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    const overflow = await staff.page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await staff.context.close();
  });

  test('the room with its questions has no serious accessibility violations', async ({ page }) => {
    await page.goto(`/s/${room.token}`);
    await verify(page, BUYER);
    await expect(page.getByRole('region', { name: 'Ask a question' })).toBeVisible();
    await expectNoSeriousViolations(page);
  });
});

test.describe('room policy', () => {
  test.use({ storageState: ADMIN_STATE });

  test('the settings tab explains the rights gate and watch analytics and has no serious accessibility violations', async ({
    page,
  }) => {
    await page.goto('/admin/settings?tab=rooms');
    await expect(page.getByRole('heading', { level: 2, name: 'Screening rooms' })).toBeVisible();
    await expect(page.getByRole('radio', { name: /Block only recorded problems/ })).toBeChecked();
    await expect(page.getByRole('region', { name: 'Viewer watch analytics' })).toContainText(
      'recorded only after they allow it',
    );
    await expect(page.getByRole('radio')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Save policy' })).toBeDisabled();
    await expectNoSeriousViolations(page);
  });
});
