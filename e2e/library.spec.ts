import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, signInThroughUi, test, uniqueEmail } from './fixtures';
import { DATA_AI_SERVICE_LINE, seedPublishedVideo } from './helpers/seed';
import { expectNoSeriousViolations, expectTheme } from './helpers/a11y';

// Four published videos (two sections, two languages) and one that is still in review. The fake AI gives every
// video the same transcript, "This demo shows how ACME Logistics automated invoice matching.", and a 10 s clip.
const tag = randomBytes(3).toString('hex');
const TITLES = {
  frenchAnon: `Facture anonymisée ${tag}`,
  englishAnon: `Onboarding anonymised ${tag}`,
  dataAi: `Invoice matching, Data and AI ${tag}`,
  customer: `Support automation ${tag}`,
  review: `Still in review ${tag}`,
  // Published last, so this spec's own featured video has a rail word in its title. The home
  // test has to find the Anonymised rail even when that is what /api/library?limit=1 returns.
  featured: `Journey anonymised story ${tag}`,
};
const ids = {} as Record<keyof typeof TITLES, string>;

interface Card {
  id: string;
  title: string;
  customers: { id: string; name: string }[];
}

test.use({ storageState: ADMIN_STATE });
test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;

test.beforeAll(async ({ playwright, baseURL }) => {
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
  ids.frenchAnon = await seedPublishedVideo(admin, {
    title: TITLES.frenchAnon,
    section: 'anonymised',
    language: 'fr',
  });
  ids.englishAnon = await seedPublishedVideo(admin, {
    title: TITLES.englishAnon,
    section: 'anonymised',
    language: 'en',
  });
  ids.dataAi = await seedPublishedVideo(admin, {
    title: TITLES.dataAi,
    section: 'customers',
    language: 'en',
    serviceLineId: DATA_AI_SERVICE_LINE,
  });
  ids.customer = await seedPublishedVideo(admin, {
    title: TITLES.customer,
    section: 'customers',
    language: 'en',
  });
  ids.review = await seedPublishedVideo(admin, {
    title: TITLES.review,
    section: 'customers',
    publish: false,
  });
  ids.featured = await seedPublishedVideo(admin, {
    title: TITLES.featured,
    section: 'anonymised',
  });
});
test.afterAll(async () => {
  await admin.dispose();
});

async function card(id: string): Promise<Card> {
  const res = await admin.get(`/api/videos/${id}`);
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as Card;
}

/** Playwright's own video element, once the player has loaded the stream. */
async function openVideo(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('group', { name: /video player/i })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
    timeout: 20_000,
  });
}
const playhead = (page: Page) =>
  page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);

test.describe('home', () => {
  test('features the latest video and lists the rails', async ({ page }) => {
    // Other specs publish videos all the time: the hero is checked against the answer the page itself got.
    const answered = page.waitForResponse(
      (r) => r.request().method() === 'GET' && /\/api\/library\?limit=1$/.test(r.url()),
    );
    await page.goto('/');
    const latest = (await (await answered).json()) as { items: Card[] };
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();

    const hero = page.getByRole('region', { name: latest.items[0]?.title ?? '' });
    await expect(hero).toBeVisible();
    await expect(hero.getByRole('link', { name: /^Watch/ })).toHaveAttribute(
      'href',
      `/videos/${latest.items[0]?.id}`,
    );
    await expect(hero.getByRole('link', { name: /^Share/ })).toHaveAttribute(
      'href',
      `/screenings/new?videos=${latest.items[0]?.id}`,
    );

    // Exact names: a featured title such as "Journey anonymised story …" contains the rail
    // word, and a substring match then resolves to the hero heading and the rail heading.
    for (const name of ['Latest', 'Data & AI', 'Customers', 'Anonymised']) {
      await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
    }
    // The anonymised videos are in their rail, with a poster that has alt text and loads lazily.
    const rail = page.getByRole('region', { name: 'Anonymised', exact: true });
    const own = rail.getByRole('article').filter({ hasText: TITLES.englishAnon });
    await expect(own).toBeVisible();
    await expect(own.getByRole('img')).toHaveAttribute('loading', 'lazy');
    await expect(own.getByRole('img')).toHaveAttribute('alt', /Poster for/);
  });

  test('a rail scrolls with the keyboard', async ({ page }) => {
    await page.goto('/');
    const rail = page.getByRole('region', { name: 'Customers', exact: true });
    const links = rail.locator('article > a');
    await expect(links.nth(1)).toBeAttached();
    await links.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(links.nth(1)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(links.first()).toBeFocused();
    await expect(rail.getByRole('button', { name: 'Scroll Customers right' })).toBeVisible();
  });
});

test.describe('sections', () => {
  test('customers are tiles that open their videos', async ({ page }) => {
    const { customers } = await card(ids.dataAi);
    const customer = customers[0];
    expect(customer, 'the seeded customer video names a customer').toBeDefined();

    await page.goto('/customers');
    await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
    const tile = page.getByRole('link', { name: new RegExp(customer?.name ?? '') });
    await expect(tile).toContainText('1 video');
    await tile.click();

    await expect(page).toHaveURL(`/customers/${customer?.id}`);
    await expect(page.getByRole('heading', { level: 1, name: customer?.name ?? '' })).toBeVisible();
    await expect(page.getByRole('article').filter({ hasText: TITLES.dataAi })).toBeVisible();
    await expect(page.getByRole('article').filter({ hasText: TITLES.customer })).toHaveCount(0);
  });

  test('the anonymised page lists anonymised videos only, and never one in review', async ({
    page,
  }) => {
    await page.goto('/anonymised');
    await expect(page.getByRole('heading', { level: 1, name: 'Anonymised' })).toBeVisible();
    for (const title of [TITLES.frenchAnon, TITLES.englishAnon]) {
      await expect(page.getByRole('article').filter({ hasText: title })).toBeVisible();
    }
    for (const title of [TITLES.dataAi, TITLES.customer, TITLES.review]) {
      await expect(page.getByRole('article').filter({ hasText: title })).toHaveCount(0);
    }
    // Nothing unpublished is in the API either.
    const all = (await (await admin.get('/api/library?limit=100')).json()) as { items: Card[] };
    expect(all.items.map((v) => v.id)).not.toContain(ids.review);
  });

  test('filtering by language narrows the grid, lives in the URL and survives a reload', async ({
    page,
  }) => {
    await page.goto('/anonymised');
    const grid = page.getByRole('article');
    await expect(grid.filter({ hasText: TITLES.englishAnon })).toBeVisible();

    await page.getByLabel('Language').click();
    await page.getByRole('option', { name: 'French' }).click();
    await expect(page).toHaveURL(/[?&]language=fr\b/);
    await expect(grid.filter({ hasText: TITLES.frenchAnon })).toBeVisible();
    await expect(grid.filter({ hasText: TITLES.englishAnon })).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: /\d+ videos?$/ })).toBeVisible();

    await page.reload();
    await expect(page.getByLabel('Language')).toContainText('French');
    await expect(grid.filter({ hasText: TITLES.frenchAnon })).toBeVisible();
    await expect(grid.filter({ hasText: TITLES.englishAnon })).toHaveCount(0);

    await page.getByRole('button', { name: 'Clear all filters' }).click();
    await expect(page).not.toHaveURL(/language=/);
    await expect(grid.filter({ hasText: TITLES.englishAnon })).toBeVisible();
  });

  test('a filter the page does not offer is ignored, not applied invisibly', async ({ page }) => {
    const { customers } = await card(ids.dataAi);
    await page.goto(`/anonymised?customer=${customers[0]?.id}`);
    for (const title of [TITLES.frenchAnon, TITLES.englishAnon]) {
      await expect(page.getByRole('article').filter({ hasText: title })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Clear all filters' })).toHaveCount(0);
  });

  test('a filter with no match says so and offers a way out', async ({ page }) => {
    await page.goto('/anonymised?language=de');
    await expect(
      page.getByRole('heading', { name: 'No videos match these filters' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Clear all filters' }).first().click();
    await expect(page.getByRole('article').first()).toBeVisible();
  });
});

test.describe('search', () => {
  test('finds the seeded videos from the top bar and highlights the match', async ({ page }) => {
    await page.goto('/customers');
    const box = page.getByRole('searchbox', { name: 'Search the library' });
    await box.fill('invoice');
    await box.press('Enter');
    await expect(page).toHaveURL(/\/search\?q=invoice$/);

    for (const title of [TITLES.dataAi, TITLES.customer, TITLES.frenchAnon]) {
      const result = page.getByRole('article').filter({ hasText: title });
      await expect(result).toBeVisible();
      await expect(result.locator('mark').first()).toHaveText(/invoice/i);
    }
    await expect(page.getByRole('article').filter({ hasText: TITLES.review })).toHaveCount(0);
  });

  test('typing on the page searches after a pause, and a result jumps to its timestamp', async ({
    page,
  }) => {
    // The fake pipeline's best hit is the summary, which has no timestamp: make it a transcript hit at 0:04.
    await page.route('**/api/search?*', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { items: { ms: number }[] };
      await route.fulfill({
        response: res,
        json: { items: body.items.map((hit) => ({ ...hit, kind: 'transcript', ms: 4_000 })) },
      });
    });
    await page.goto('/search');
    await expect(page.getByRole('heading', { name: 'Search the library' })).toBeVisible();

    const requests: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/search')) requests.push(r.url());
    });
    await page.getByRole('searchbox', { name: 'Search for videos' }).pressSequentially('invoice', {
      delay: 40,
    });
    await expect(page).toHaveURL(/\/search\?q=invoice$/);
    await expect(page.getByRole('article').filter({ hasText: TITLES.customer })).toBeVisible();
    // The keystrokes are debounced: one request per pause, never one per key (seven). A slow machine may add one.
    expect(requests.length).toBeLessThan(4);
    expect(requests.at(-1)).toContain('q=invoice');

    await page
      .getByRole('article')
      .filter({ hasText: TITLES.customer })
      .getByRole('link', { name: /Jump to 0:04/ })
      .click();
    await expect(page).toHaveURL(`/videos/${ids.customer}?t=4000`);
    await expect(page.getByRole('group', { name: /video player/i })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect.poll(() => playhead(page), { timeout: 10_000 }).toBeGreaterThan(3.5);
    expect(await playhead(page)).toBeLessThan(5);
  });

  test('says when nothing matches', async ({ page }) => {
    // The fake embeddings always have a nearest neighbour, so an empty answer is staged.
    await page.route('**/api/search?*', (route) => route.fulfill({ json: { items: [] } }));
    await page.goto('/search?q=zzqxv');
    await expect(page.getByRole('heading', { name: 'No videos match “zzqxv”' })).toBeVisible();
  });
});

test.describe('video page', () => {
  test('shows the summary, details, share and reel actions', async ({ page }) => {
    const { customers } = await card(ids.dataAi);
    await openVideo(page, `/videos/${ids.dataAi}`);

    await expect(page.getByRole('heading', { level: 1, name: TITLES.dataAi })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Summary' })).toBeVisible();
    await expect(page.getByText(/automated invoice matching/).first()).toBeVisible();
    const details = page.getByRole('region', { name: 'Details' });
    await expect(details.getByText('Data & AI')).toBeVisible();
    await expect(details.getByText('Customers', { exact: true }).first()).toBeVisible();
    await expect(details.getByRole('link', { name: customers[0]?.name ?? '' })).toHaveAttribute(
      'href',
      `/customers/${customers[0]?.id}`,
    );

    await expect(page.getByRole('link', { name: 'Share' })).toHaveAttribute(
      'href',
      `/screenings/new?videos=${ids.dataAi}`,
    );

    const reel = () => page.evaluate(() => sessionStorage.getItem('vision.reel'));
    await page.getByRole('button', { name: 'Add to reel' }).click();
    expect(JSON.parse((await reel()) ?? '[]')).toEqual([ids.dataAi]);
    await page.getByRole('button', { name: 'Remove from reel' }).click();
    expect(JSON.parse((await reel()) ?? '[]')).toEqual([]);
  });

  test('chapters and transcript lines seek the player, and the playing line is highlighted', async ({
    page,
  }) => {
    await page.route(`**/api/videos/${ids.customer}`, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as object;
      await route.fulfill({
        response: res,
        json: {
          ...body,
          chapters: [
            { startMs: 0, title: 'Introduction' },
            { startMs: 5_000, title: 'The demo' },
          ],
          transcript: [
            { startMs: 0, endMs: 3_000, text: 'Welcome to the demo of invoice matching.' },
            { startMs: 3_000, endMs: 6_000, text: 'Every supplier invoice is read automatically.' },
            { startMs: 6_000, endMs: 10_000, text: 'Exceptions go to a person for review.' },
          ],
        },
      });
    });
    await openVideo(page, `/videos/${ids.customer}?t=2000`);
    // `t` is where playback starts.
    await expect.poll(() => playhead(page), { timeout: 10_000 }).toBeGreaterThan(1.5);

    const transcript = page.getByRole('region', { name: 'Transcript' });
    await expect(transcript.getByRole('button', { name: /Welcome to the demo/ })).toHaveAttribute(
      'aria-current',
      'true',
    );

    await transcript.getByRole('button', { name: /Exceptions go to a person/ }).click();
    await expect.poll(() => playhead(page)).toBeGreaterThan(5.5);
    await expect(
      transcript.getByRole('button', { name: /Exceptions go to a person/ }),
    ).toHaveAttribute('aria-current', 'true');

    await page
      .getByRole('region', { name: 'Chapters' })
      .getByRole('button', { name: /Introduction/ })
      .click();
    await expect.poll(() => playhead(page)).toBeLessThan(1.5);

    // The transcript search filters the lines and marks the words.
    await transcript.getByRole('searchbox', { name: 'Search the transcript' }).fill('supplier');
    await expect(transcript.getByText('1 line matches')).toBeVisible();
    await expect(transcript.getByRole('listitem')).toHaveCount(1);
    await expect(transcript.locator('mark')).toHaveText('supplier');
    await transcript.getByRole('button', { name: 'Clear transcript search' }).click();
    await expect(transcript.getByRole('listitem')).toHaveCount(3);
  });

  for (const [label, size] of [
    ['desktop', { width: 1280, height: 720 }],
    ['a 390 px phone', { width: 390, height: 844 }],
  ] as const) {
    test(`the playing transcript line stays in view in a long transcript on ${label}`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await page.route(`**/api/videos/${ids.customer}`, async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as object;
        // 100 lines across the 10 s clip: far taller than the panel, so the list has to follow the playhead.
        const transcript = Array.from({ length: 100 }, (_, i) => ({
          startMs: i * 100,
          endMs: i * 100 + 100,
          text: `Line ${i}: a sentence long enough to wrap onto a second line in the narrow transcript panel.`,
        }));
        await route.fulfill({ response: res, json: { ...body, transcript } });
      });
      await openVideo(page, `/videos/${ids.customer}?t=9000`);

      const transcript = page.getByRole('region', { name: 'Transcript' });
      const list = transcript.getByRole('list');
      const active = transcript.locator('button[aria-current="true"]');
      await expect(active).toContainText(/Line 9\d:/);
      // Wait for the follow-scroll, then the playing line must lie inside the list's visible area.
      await expect
        .poll(() => list.evaluate((el) => el.scrollTop), { timeout: 5_000 })
        .toBeGreaterThan(0);
      await expect
        .poll(async () => {
          const [row, box] = await Promise.all([active.boundingBox(), list.boundingBox()]);
          if (!row || !box) return false;
          return row.y >= box.y - 1 && row.y + row.height <= box.y + box.height + 1;
        })
        .toBe(true);
    });
  }

  test('an unknown video is a not-found page', async ({ page }) => {
    await page.goto('/videos/01JSEED00000000000000AAAA0');
    await expect(page.getByRole('heading', { name: 'Video not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Go to the library' }).click();
    await expect(page).toHaveURL('/');
  });

  test('a member cannot open a video that is still in review', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      baseURL: baseURL ?? '',
      ignoreHTTPSErrors: true,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { 'CF-Connecting-IP': `10.${1 + Math.floor(Math.random() * 253)}.7.7` },
    });
    const page = await context.newPage();
    await signInThroughUi(page, uniqueEmail());
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();

    await page.goto(`/videos/${ids.review}`);
    await expect(page.getByRole('heading', { name: 'Video not found' })).toBeVisible();
    await page.goto('/search?q=invoice');
    await expect(page.getByRole('article').filter({ hasText: TITLES.customer })).toBeVisible();
    await expect(page.getByRole('article').filter({ hasText: TITLES.review })).toHaveCount(0);
    await context.close();
  });
});

test.describe('phone layout', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the featured poster play button does not cover the title', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();
    const poster = page
      .locator('a[aria-hidden="true"]')
      .filter({ has: page.locator('img[alt^="Poster for"]') })
      .first();
    await expect(poster).toBeVisible();
    const play = poster.locator('span.rounded-full');
    const boxes = await Promise.all([poster.boundingBox(), play.boundingBox()]);
    const [posterBox, playBox] = boxes;
    expect(posterBox).not.toBeNull();
    expect(playBox).not.toBeNull();
    if (!posterBox || !playBox) return;
    // The fixture poster draws "ACME Logistics" across the middle. The play control must sit outside that band.
    const titleTop = posterBox.y + posterBox.height * 0.35;
    const titleBottom = posterBox.y + posterBox.height * 0.65;
    const overlaps = playBox.y < titleBottom && playBox.y + playBox.height > titleTop;
    expect(overlaps).toBe(false);
  });
});

test.describe('mobile', () => {
  test('choosing a navigation link closes the sheet and moves focus to the content', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page
      .getByRole('dialog')
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link', { name: 'Customers' })
      .click();
    await expect(page).toHaveURL('/customers');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('main')).toBeFocused();
  });

  test('the library has no sideways scroll at 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    for (const path of [
      '/',
      '/customers',
      '/anonymised',
      `/videos/${ids.customer}`,
      '/search?q=invoice',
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

    const pages: [string, () => string, string | RegExp][] = [
      ['home', () => '/', 'Featured'],
      ['customers', () => '/customers', 'Customers'],
      ['anonymised', () => '/anonymised?language=fr', TITLES.frenchAnon],
      ['search results', () => '/search?q=invoice', TITLES.customer],
      ['video', () => `/videos/${ids.customer}`, TITLES.customer],
    ];
    for (const [name, path, ready] of pages) {
      test(`${name} has no serious violations`, async ({ page }) => {
        await page.goto(path());
        await expect(page.getByText(ready).first()).toBeVisible();
        await expect(page.getByRole('main')).toBeVisible();
        // Let posters, rails and the player settle before the scan.
        await page.waitForLoadState('networkidle');
        await expectTheme(page, scheme);
        await expectNoSeriousViolations(page);
      });
    }

    test('a customer page has no serious violations', async ({ page }) => {
      const { customers } = await card(ids.dataAi);
      await page.goto(`/customers/${customers[0]?.id}`);
      await expect(page.getByRole('article').filter({ hasText: TITLES.dataAi })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expectTheme(page, scheme);
      await expectNoSeriousViolations(page);
    });
  });
}
