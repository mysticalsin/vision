import { ADMIN_STATE, expect, test } from './fixtures';

const RFP = `Buyer: TEST Harbour
Need: A warehouse delivery plan for TEST Harbour
Scope: One region
`;

const DOCUMENT_URL = 'https://docs.example/warehouse.pdf';
const SPOTLIGHT_ORIGIN = 'https://spotlight.example.test';

test.use({ storageState: ADMIN_STATE });
test.describe.configure({ mode: 'serial' });

function boxesOverlap(
  a: { left: number; right: number; top: number; bottom: number },
  b: { left: number; right: number; top: number; bottom: number },
): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

async function expectFilmClearOfNotice(page: import('@playwright/test').Page): Promise<void> {
  const placed = await page.evaluate(() => {
    const film = document.querySelector('video')?.getBoundingClientRect();
    const sheet = document.querySelector('.story-cookie')?.getBoundingClientRect();
    return {
      film: film
        ? {
            left: film.left,
            right: film.right,
            top: film.top,
            bottom: film.bottom,
            height: film.height,
          }
        : null,
      sheet: sheet
        ? { left: sheet.left, right: sheet.right, top: sheet.top, bottom: sheet.bottom }
        : null,
    };
  });
  expect(placed.film).not.toBeNull();
  expect(placed.sheet).not.toBeNull();
  expect(placed.film!.height).toBeGreaterThan(40);
  expect(boxesOverlap(placed.film!, placed.sheet!)).toBe(false);
}

test('public pages keep the local film and record an open only after Accept', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/landing-opens')) {
      posts.push(request.url());
    }
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/for/mantu');
  const video = page.locator('video');
  const notice = page.getByRole('dialog', { name: 'Accept tracking?' });
  await expect(video).toHaveAttribute('src', '/landings/mantu.mp4');
  await expect(notice).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refuse' })).toBeVisible();
  await expectFilmClearOfNotice(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(notice).toBeVisible();
  await expect(video).toBeVisible();
  await expectFilmClearOfNotice(page);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole('button', { name: 'Refuse' }).click();
  await expect(notice).toHaveCount(0);
  expect(posts).toEqual([]);

  await page.goto('/for/montu');
  await expect(page.getByRole('heading', { name: 'This page is not available.' })).toBeVisible();
  await page.goto('/for/amaris');
  await expect(page.getByText('Amaris is part of Mantu. Mantu is the company.')).toBeVisible();
  await expect(page.getByText('Amaris is part of Mantu, not a customer.')).toBeVisible();
  await expect(page.locator('video')).toHaveAttribute('src', '/landings/amaris.mp4');
  expect(posts).toEqual([]);

  await page.evaluate(() => localStorage.removeItem('vision-landing-refused'));
  await page.goto('/for/mantu');
  await expect(notice).toBeVisible();
  await page.getByRole('button', { name: 'Accept' }).click();
  await expect(notice).toHaveCount(0);
  expect(posts).toEqual([]);
  await page.getByLabel('Your name').fill('Ada');
  const stored = page.waitForResponse(
    (response) =>
      response.url().includes('/api/landing-opens') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Save my name' }).click();
  const response = await stored;
  expect(response.ok()).toBe(true);
  expect(posts).toHaveLength(1);
  const listed = await page.request.get('/api/landing-opens');
  expect(listed.ok()).toBe(true);
  const body = (await listed.json()) as { opens: { name: string; page: string }[] };
  expect(body.opens.some((open) => open.name === 'Ada' && open.page === 'mantu')).toBe(true);
});

test('Bid Pipeline is in the navigator and a dropped RFP stays on the local sample', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/bids');
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByRole('link', { name: 'Bid Pipeline' })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(nav.getByRole('link', { name: 'Bid Pipeline' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 1440, height: 900 });
  let bidId: string | null = null;
  try {
    await page.locator('#rfp-file').setInputFiles({
      name: 'harbour-chrome.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(RFP),
    });
    await expect(page.getByTestId('field-buyer')).toContainText('TEST Harbour');
    bidId = /\/bids\/([^/?#]+)/.exec(page.url())?.[1] ?? null;
    const past = page.getByTestId('past-work');
    await expect(past).toHaveAttribute('data-origin', 'local-sample');
    await expect(past).toContainText('Spotlight Rev is not connected');
    await expect(past).not.toContainText('Stories on this page were pulled from Spotlight');
    await expect(past).not.toContainText('These citations were pulled from Spotlight Ref.');
    await expect(past).toContainText('Mantu');
    await expect(past).not.toContainText('Montu');
    await expect(page.locator('video')).toHaveCount(0);
  } finally {
    if (bidId) {
      const origin = new URL(page.url()).origin;
      await page.request
        .delete(`/api/bids/${bidId}`, {
          headers: { 'X-Vision-Request': '1', Origin: origin },
        })
        .catch(() => undefined);
    }
  }
});

test('a saved Spotlight Ref row cites the fake reference and does not play the document', async ({
  page,
  playwright,
  baseURL,
}) => {
  const admin = await playwright.request.newContext({
    baseURL: baseURL ?? '',
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL ?? '',
      'CF-Connecting-IP': '10.246.246.2',
    },
  });
  const me = (await (await admin.get('/api/me')).json()) as { user: { id: string } };
  const allowed = await admin.post('/api/admin/connections/allowlist', {
    data: { origin: SPOTLIGHT_ORIGIN },
  });
  expect([201, 409]).toContain(allowed.status());
  const created = await admin.post('/api/admin/connections', {
    data: {
      name: 'Spotlight Ref',
      description: 'Fake transport for the Chrome pass.',
      serverType: 'http',
      serverUrl: `${SPOTLIGHT_ORIGIN}/mcp`,
      authMethod: 'token',
      token: 'chrome-pass-token-0123456789abcdef',
      permission: 'read_only',
      clientFacingAllowed: false,
      dataSources: ['case_studies'],
      allowedUses: ['knowledge_ingestion'],
      responsibleUserId: me.user.id,
      active: true,
    },
  });
  const createdBody = await created.text();
  expect(created.status(), createdBody).toBe(201);
  const connection = JSON.parse(createdBody) as { id: string };
  try {
    const tested = await admin.post(`/api/admin/connections/${connection.id}/test`);
    const testedBody = await tested.text();
    expect(tested.ok(), testedBody).toBe(true);
    const testedJson = JSON.parse(testedBody) as {
      connection: { status: string; tools: string[] };
    };
    expect(testedJson.connection.status).toBe('connected');
    expect(testedJson.connection.tools).toContain('spotlight_ref');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/bids');
    await page.locator('#rfp-file').setInputFiles({
      name: 'harbour-spotlight.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(RFP),
    });
    const past = page.getByTestId('past-work');
    await expect(past).toHaveAttribute('data-origin', 'spotlight-rev');
    await expect(past).toContainText('Warehouse cutover');
    await expect(past).toContainText('One region went live.');
    await expect(past).toContainText('These citations were pulled from Spotlight Ref.');
    await expect(past).not.toContainText(DOCUMENT_URL);
    await expect(page.locator(`video[src="${DOCUMENT_URL}"]`)).toHaveCount(0);

    await page.goto('/for/mantu');
    await expect(page.locator('video')).toHaveAttribute('src', '/landings/mantu.mp4');
    await expect(page.locator('video')).not.toHaveAttribute('src', DOCUMENT_URL);
  } finally {
    const removed = await admin.delete(`/api/admin/connections/${connection.id}`);
    expect(removed.status()).toBe(204);
    await admin.dispose();
  }
});
