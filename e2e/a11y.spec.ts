import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  ADMIN_EMAIL,
  ADMIN_STATE,
  expect,
  readCode,
  signInNewMember,
  signInThroughUi,
  test,
  uniqueEmail,
} from './fixtures';
import { expectNoSeriousViolations, expectTheme } from './helpers/a11y';
import { seedPublishedVideo } from './helpers/seed';

// axe (WCAG 2.0, 2.1 and 2.2, levels A and AA) on every route of the product, in the light and the dark theme:
// zero serious or critical violations. The routes are the ones in apps/web/src/router.tsx.
const tag = randomBytes(3).toString('hex');
const TITLES = {
  customers: `A11y customer story ${tag}`,
  anonymised: `A11y anonymised story ${tag}`,
  review: `A11y in review ${tag}`,
  screening: `A11y screening ${tag}`,
  knowledge: `A11y knowledge ${tag}`,
};

interface Ctx {
  customersVideo: string;
  anonymisedVideo: string;
  reviewVideo: string;
  customerId: string;
  screeningId: string;
  token: string;
  invited: string;
  knowledgeId: string;
}
const ctx = {} as Ctx;

// Seeded once per worker that runs a test of this file; the tests themselves stay independent of each other.
test.describe.configure({ mode: 'default' });

let admin: APIRequestContext;
/** Creates this spec's screening: a member of its own, so the per-user hourly limit is not shared. */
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
      'CF-Connecting-IP': `10.${1 + Math.floor(Math.random() * 253)}.246.1`,
    },
  });
  ctx.customersVideo = await seedPublishedVideo(admin, {
    title: TITLES.customers,
    section: 'customers',
  });
  ctx.anonymisedVideo = await seedPublishedVideo(admin, {
    title: TITLES.anonymised,
    section: 'anonymised',
  });
  // Not published, so it adds nothing to the search index the library tests share.
  ctx.reviewVideo = await seedPublishedVideo(admin, {
    title: TITLES.review,
    section: 'anonymised',
    publish: false,
  });
  const card = await admin.get(`/api/videos/${ctx.customersVideo}`);
  expect(card.ok(), await card.text()).toBe(true);
  const customer = ((await card.json()) as { customers: { id: string }[] }).customers[0];
  expect(customer, 'the seeded customers video names a customer').toBeDefined();
  ctx.customerId = customer?.id ?? '';

  ctx.invited = uniqueEmail('customer');
  owner = (await signInNewMember(playwright, baseURL ?? '')).context;
  const created = await owner.post('/api/shares', {
    data: {
      videoIds: [ctx.customersVideo, ctx.anonymisedVideo],
      recipients: [ctx.invited],
      title: TITLES.screening,
      message: 'Two short stories, in the order we discussed.',
      expiry: { kind: 'days', days: 30 },
      watermark: true,
      acknowledgeNamedCustomers: true,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const share = (await created.json()) as { id: string; url: string };
  ctx.screeningId = share.id;
  ctx.token = share.url.split('/s/')[1] ?? '';

  const knowledge = await admin.post('/api/admin/knowledge/items', {
    multipart: {
      file: {
        name: 'a11y-knowledge.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(`Northwind keeps the regional proposal ${tag}\n`),
      },
      title: TITLES.knowledge,
      kind: 'proposal',
      label: 'sales_knowledge',
      confidentiality: 'internal',
      region: 'EU',
      year: '2026',
    },
  });
  expect(knowledge.status(), await knowledge.text()).toBe(201);
  const item = (await knowledge.json()) as { item: { id: string } };
  ctx.knowledgeId = item.item.id;
});
test.afterAll(async () => {
  await owner.dispose();
  await admin.dispose();
});

/** A route, and the one thing on it that shows it has finished loading. */
interface Route {
  name: string;
  path: () => string;
  ready: (page: Page) => ReturnType<Page['locator']>;
  /** Set before the page loads, e.g. the reel the screening builder needs. */
  prepare?: (page: Page) => Promise<void>;
}
const heading = (name: string) => (page: Page) =>
  page.getByRole('heading', { level: 1, name, exact: true });
const player = (page: Page) => page.getByRole('button', { name: 'Play', exact: true });

const staffRoutes: Route[] = [
  { name: 'library', path: () => '/', ready: heading('Library') },
  { name: 'customers', path: () => '/customers', ready: heading('Customers') },
  {
    name: 'customer',
    path: () => `/customers/${ctx.customerId}`,
    ready: (p) => p.getByRole('article').filter({ hasText: TITLES.customers }),
  },
  { name: 'anonymised', path: () => '/anonymised', ready: heading('Anonymised') },
  {
    name: 'search',
    path: () => `/search?q=${encodeURIComponent('invoice')}`,
    ready: (p) => p.getByRole('article').first(),
  },
  { name: 'video', path: () => `/videos/${ctx.customersVideo}`, ready: player },
  { name: 'screenings list', path: () => '/screenings', ready: heading('My screenings') },
  {
    name: 'new screening',
    path: () => '/screenings/new',
    ready: heading('New screening'),
    prepare: async (page) => {
      await page.addInitScript(
        (ids) => sessionStorage.setItem('vision.reel', JSON.stringify(ids)),
        [ctx.customersVideo, ctx.anonymisedVideo],
      );
    },
  },
  {
    name: 'screening detail',
    path: () => `/screenings/${ctx.screeningId}`,
    ready: heading(TITLES.screening),
  },
  { name: 'bids', path: () => '/bids', ready: heading('Bid Pipeline') },
  { name: 'knowledge', path: () => '/knowledge', ready: heading('Knowledge') },
  {
    name: 'knowledge item',
    path: () => `/knowledge/${ctx.knowledgeId}`,
    ready: heading(TITLES.knowledge),
  },
];

const adminRoutes: Route[] = [
  { name: 'dashboard', path: () => '/admin', ready: heading('Dashboard') },
  { name: 'upload', path: () => '/admin/upload', ready: heading('Upload') },
  { name: 'review queue', path: () => '/admin/review', ready: heading('Review queue') },
  { name: 'review', path: () => `/admin/review/${ctx.reviewVideo}`, ready: player },
  { name: 'videos', path: () => '/admin/videos', ready: heading('Videos') },
  {
    name: 'video edit',
    path: () => `/admin/videos/${ctx.customersVideo}`,
    ready: heading(TITLES.customers),
  },
  {
    name: 'settings: service lines',
    path: () => '/admin/settings',
    ready: (p) => p.getByText('Data & AI'),
  },
  {
    name: 'settings: offers',
    path: () => '/admin/settings?tab=offers',
    ready: (p) => p.getByText('New offer'),
  },
  {
    name: 'settings: use cases',
    path: () => '/admin/settings?tab=use-cases',
    ready: (p) => p.getByText('New use case'),
  },
  {
    name: 'settings: customers',
    path: () => '/admin/settings?tab=customers',
    ready: (p) => p.getByText('Add customer'),
  },
  {
    name: 'settings: not a customer',
    path: () => '/admin/settings?tab=not-a-customer',
    ready: (p) => p.getByText('Add to list'),
  },
  {
    name: 'settings: sign-in domains',
    path: () => '/admin/settings?tab=privacy&part=staff-access',
    ready: (p) => p.getByText('mantu.com'),
  },
  {
    name: 'settings: retention',
    path: () => '/admin/settings?tab=privacy&part=retention',
    ready: (p) => p.getByText('What is deleted'),
  },
  {
    name: 'integrations: MCP connections',
    path: () => '/admin/settings?tab=integrations',
    ready: (p) => p.getByRole('heading', { name: 'MCP Connections' }),
  },
  {
    name: 'privacy and security: cookies',
    path: () => '/admin/settings?tab=privacy',
    ready: (p) => p.getByText('There is no cookie banner.'),
  },
  {
    name: 'settings: AI provider',
    path: () => '/admin/settings?tab=ai',
    ready: (p) => p.getByText('In use'),
  },
  { name: 'users', path: () => '/admin/users', ready: (p) => p.getByText(ADMIN_EMAIL) },
  { name: 'all screenings', path: () => '/admin/screenings', ready: heading('All screenings') },
  {
    name: 'analytics',
    path: () => '/admin/analytics',
    ready: (p) => p.getByText('Most played videos'),
  },
  { name: 'audit', path: () => '/admin/audit', ready: heading('Audit log') },
  { name: 'privacy', path: () => '/admin/privacy', ready: (p) => p.getByLabel('Email address') },
  { name: 'access', path: () => '/admin/access', ready: heading('Access') },
  {
    name: 'settings: screening rooms',
    path: () => '/admin/settings?tab=rooms',
    ready: (p) => p.getByRole('heading', { name: 'Screening rooms' }),
  },
];

/** Not an error page, not the sign-in page: what a failed load or a lost session would show instead of the route. */
async function expectRoute(page: Page, route: Route, scheme: 'light' | 'dark') {
  await route.prepare?.(page);
  await page.goto(route.path());
  await expect(route.ready(page).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('main')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(new URL(route.path(), page.url()).pathname);
  await expect(page.getByRole('heading', { level: 1, name: /not found/i })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Vision' })).toHaveCount(0);
  await expectTheme(page, scheme);
  await page.waitForLoadState('networkidle');
}

async function check(page: Page, route: Route, scheme: 'light' | 'dark') {
  await expectRoute(page, route, scheme);
  await expectNoSeriousViolations(page);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });

    test.describe('staff', () => {
      test.use({ storageState: ADMIN_STATE });
      for (const route of staffRoutes) {
        test(`${route.name} has no serious violations`, async ({ page }) => {
          await check(page, route, scheme);
        });
      }
    });

    test('an unknown address shows the not-found page', async ({ page }) => {
      await page.goto('/no-such-page');
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
      await expectTheme(page, scheme);
      await page.waitForLoadState('networkidle');
      await expectNoSeriousViolations(page);
    });

    test.describe('admin', () => {
      test.use({ storageState: ADMIN_STATE });
      for (const route of adminRoutes) {
        test(`${route.name} has no serious violations`, async ({ page }) => {
          await check(page, route, scheme);
        });
      }
    });

    test.describe('signed out and viewer', () => {
      test.use({ storageState: { cookies: [], origins: [] } });

      test('a member opening an admin page is told the section exists', async ({ page }) => {
        await signInThroughUi(page, uniqueEmail('member'));
        await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();
        await page.goto('/admin/upload');
        await expect(page.getByRole('heading', { name: 'This section exists' })).toBeVisible();
        await expectTheme(page, scheme);
        await page.waitForLoadState('networkidle');
        await expectNoSeriousViolations(page);
      });

      test('sign-in', async ({ page }) => {
        await page.goto('/sign-in');
        await expect(page.getByLabel('Work email')).toBeVisible();
        await expectTheme(page, scheme);
        await page.waitForLoadState('networkidle');
        await expectNoSeriousViolations(page);
      });

      test('viewer: landing, code step and room', async ({ page }) => {
        await page.goto(`/s/${ctx.token}`);
        await expect(page.getByLabel('Email address')).toBeVisible();
        await expectTheme(page, scheme);
        await page.waitForLoadState('networkidle');
        await expectNoSeriousViolations(page);

        await page.getByLabel('Email address').fill(ctx.invited);
        const since = Date.now();
        await page.getByRole('button', { name: 'Send code' }).click();
        await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
        const code = await readCode(page.request, ctx.invited, since);
        await page.waitForLoadState('networkidle');
        await expectNoSeriousViolations(page);

        await page.getByLabel('Digit 1 of 6').click();
        await page.keyboard.type(code);
        await expect(page.getByRole('heading', { level: 1, name: TITLES.customers })).toBeVisible();
        await expect(player(page)).toBeVisible({ timeout: 20_000 });
        await page.waitForLoadState('networkidle');
        await expectNoSeriousViolations(page);
      });

      test('viewer: ended and privacy notice', async ({ page }) => {
        await page.goto(`/s/${randomBytes(16).toString('base64url')}`);
        await expect(
          page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
        ).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expectNoSeriousViolations(page);

        await page.goto(`/s/${ctx.token}/privacy`);
        await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expectNoSeriousViolations(page);
      });
    });
  });
}
