import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, test } from './fixtures';
import { expectNoSeriousViolations } from './helpers/a11y';
import { seedPublishedVideo } from './helpers/seed';

// The champion brief end to end, with synthetic people, stories and figures only (`.example` domains, invented
// numbers): the seller starts it from the unvalidated template, the buyer corrects it in the room, the seller
// releases it. Nothing is sent to anyone.
const tag = randomBytes(3).toString('hex');
const STORY = `Synthetic brief story ${tag}`;
const TITLE = `Brief room ${tag}`;
const BUYER = `gil.${tag}@buyer.example`;
const PROBLEM = `Three teams rebuild the month-end pack by hand (${tag}).`;
const IMPACT = 'Decisions wait two days for the numbers.';

test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;
let baseURL = '';
const room = {} as { id: string; token: string };

test.beforeAll(async ({ playwright, baseURL: base }) => {
  test.setTimeout(240_000);
  baseURL = base ?? '';
  admin = await playwright.request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: { 'X-Vision-Request': '1', Origin: baseURL, 'CF-Connecting-IP': '10.253.253.1' },
  });
  const videoId = await seedPublishedVideo(admin, { title: STORY, section: 'anonymised' });
  const res = await admin.post('/api/shares', {
    data: {
      videoIds: [videoId],
      recipients: [],
      title: TITLE,
      expiry: { kind: 'days', days: 7 },
      watermark: true,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const body = (await res.json()) as { id: string; url: string };
  room.id = body.id;
  room.token = body.url.split('/s/')[1] ?? '';
});
test.afterAll(async () => {
  await admin.dispose();
});

async function staffPage(browser: Browser) {
  const context = await browser.newContext({
    baseURL,
    storageState: ADMIN_STATE,
    ignoreHTTPSErrors: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(`/screenings/${room.id}`);
  await expect(page.getByRole('heading', { level: 2, name: 'Champion brief', exact: true })).toBeVisible();
  return { page, context };
}

async function enterRoom(page: Page) {
  await page.goto(`/s/${room.token}`);
  await page.getByLabel('Email address').fill(BUYER);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  const code = await readCode(page.request, BUYER, since);
  await page.getByLabel('Digit 1 of 6').click();
  await page.keyboard.type(code);
  await expect(page.getByRole('heading', { level: 1, name: STORY })).toBeVisible();
}

const range = (scope: Page, label: string) => scope.getByRole('group', { name: label });

test('the seller starts a draft from the unvalidated template; the buyer cannot see it yet', async ({
  browser,
  page,
}) => {
  const staff = await staffPage(browser);
  const templates = staff.page.getByRole('list', { name: 'Problem templates' });
  await expect(templates).toContainText('Manual reporting effort');
  await expect(templates).toContainText('UNVALIDATED');
  await templates.getByRole('button', { name: 'Start brief from “Manual reporting effort”' }).click();

  await expect(staff.page.getByText('Draft: only your team sees it')).toBeVisible();
  const estimate = staff.page.getByLabel('Estimate');
  await expect(estimate).toContainText('Unknown: needs People who assemble the reports');
  await staff.page.getByLabel('The problem').fill(PROBLEM);
  const people = range(staff.page, 'People who assemble the reports');
  await people.getByLabel('From').fill('2');
  await people.getByLabel('To').fill('4');
  const hours = range(staff.page, 'Hours each of them spends on it per week');
  await hours.getByLabel('From').fill('5');
  await hours.getByLabel('To').fill('10');
  await range(staff.page, 'Working weeks per year').getByLabel('From').fill('46');
  await expect(estimate).toContainText('460 to 1,840 hours');
  await expect(estimate).toContainText('Return on the price');
  await staff.page.getByRole('button', { name: 'Save brief' }).click();
  await expect(people).toContainText('Stated by the seller');

  await enterRoom(page);
  await expect(page.getByRole('region', { name: 'Ask a question' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Champion brief' })).toHaveCount(0);
  await staff.context.close();
});

test('shared with the link, the buyer corrects it; the seller sees what the buyer stated', async ({
  browser,
  page,
}) => {
  const staff = await staffPage(browser);
  await staff.page.getByRole('button', { name: 'Share with viewers' }).click();
  await expect(staff.page.getByText('Shared with the viewers of this link')).toBeVisible();

  await enterRoom(page);
  const panel = page.getByRole('region', { name: 'Champion brief' });
  await expect(panel).toContainText('UNVALIDATED');
  await expect(panel.getByLabel('The problem')).toHaveValue(PROBLEM);
  await panel.getByLabel('Impact').fill(IMPACT);
  const cost = range(page, 'Loaded cost of one hour of their time');
  await cost.getByLabel('From').fill('50');
  await cost.getByLabel('To').fill('80');
  await expect(panel.getByLabel('Estimate')).toContainText("23,000 to 147,200 (buyer's currency)");
  await panel.getByRole('button', { name: 'Save changes' }).click();
  await expect(panel.getByText('Saved. The sender sees your changes.')).toBeVisible();
  await expectNoSeriousViolations(page);

  await staff.page.reload();
  await expect(staff.page.getByLabel('Impact')).toHaveValue(IMPACT);
  await expect(range(staff.page, 'Loaded cost of one hour of their time')).toContainText(
    'Stated by the buyer',
  );
  await expect(range(staff.page, 'People who assemble the reports')).toContainText(
    'Stated by the seller',
  );
  await expect(staff.page.getByText(`Last changed by the buyer (${BUYER})`)).toBeVisible();
  await expectNoSeriousViolations(staff.page);
  await staff.context.close();
});

test('the seller releases it: the text is fixed, labelled and cites no uncleared proof', async ({
  browser,
  page,
}) => {
  const staff = await staffPage(browser);
  await staff.page.getByRole('button', { name: 'Release brief' }).click();
  const confirm = staff.page.getByRole('group', { name: 'Release the brief' });
  await expect(confirm).toContainText('Nothing is sent to anyone.');
  await confirm.getByRole('button', { name: 'Release now' }).click();
  await expect(staff.page.getByText('Released: fixed, nobody edits it any more')).toBeVisible();
  const text = staff.page.getByLabel('Champion brief text');
  await expect(text).toHaveValue(/UNVALIDATED: the "Manual reporting effort" template \(v1\)/);
  await expect(text).toHaveValue(/No story with cleared sharing rights is attached yet\./);
  await expect(text).toHaveValue(/Loaded cost of one hour of their time: 50 to 80 \(buyer's currency\), stated by the buyer/);
  await expect(text).toHaveValue(/Return on the price: unknown \(needs: /);
  await expect(text).not.toHaveValue(new RegExp(STORY));
  await expect(staff.page.getByRole('button', { name: 'Save brief' })).toHaveCount(0);

  await enterRoom(page);
  const panel = page.getByRole('region', { name: 'Champion brief' });
  await expect(panel).toContainText('It no longer changes.');
  await expect(panel).toContainText(PROBLEM);
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await expect(panel.getByRole('button')).toHaveCount(0);
  await staff.context.close();
});
