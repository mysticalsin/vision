import { mkdirSync } from 'node:fs';
import { ADMIN_STATE, expect, test } from './fixtures';

// Before/after shots for the copy sweep. The full suite skips this file.
// QA_SHOTS=1 QA_PHASE=before|after playwright test e2e/ux-sweep-shots.spec.ts --project=chromium
const phase = process.env['QA_PHASE'] === 'before' ? 'before' : 'after';
const shotDir = '/opt/cursor/artifacts';

test.use({ storageState: ADMIN_STATE });
test.beforeEach(({ browserName }) => {
  test.skip(process.env['QA_SHOTS'] !== '1' || browserName !== 'chromium', 'chromium screenshots');
});

function shot(name: string) {
  mkdirSync(shotDir, { recursive: true });
  return `${shotDir}/ux-${phase}-${name}.png`;
}

const libraryVideo = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  title: 'Northwind freight story',
  section: 'anonymised',
  posterUrl: null,
  durationMs: 12_000,
  serviceLine: null,
  offer: null,
  language: 'en',
  customers: [],
  ownerName: null,
  publishedAt: 1,
};

const shareId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

test('search placeholder', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const box = page.getByRole('searchbox', { name: 'Search the library' });
  if (phase === 'before') await expect(box).toHaveAttribute('placeholder', /people/i);
  else {
    await expect(box).toHaveAttribute('placeholder', /video/i);
    await expect(box).not.toHaveAttribute('placeholder', /people/i);
  }
  await page.screenshot({ path: shot('search') });
});

test('new screening empty state and invitation copy', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.route('**/api/library**', (route) =>
    route.fulfill({ json: { items: [libraryVideo], nextCursor: null } }),
  );
  if (phase === 'after') {
    await page.route('**/api/shares/delivery**', (route) =>
      route.fulfill({ json: { mailer: 'disabled' } }),
    );
  }
  await page.goto('/screenings/new');
  await expect(page.getByText('Northwind freight story')).toBeVisible();
  if (phase === 'before') {
    await expect(
      page.getByText('No videos yet. Search the library below to add the first one.'),
    ).toBeVisible();
    await expect(page.getByText(/gets the link by email/i)).toBeVisible();
  } else {
    await expect(
      page.getByText('No videos yet. Search the library below to add the first one.'),
    ).toHaveCount(0);
    await expect(page.getByText(/email is off/i).first()).toBeVisible();
    await expect(page.getByText(/gets the link by email/i)).toHaveCount(0);
  }
  await page.screenshot({ path: shot('screening-new'), fullPage: true });
});

test('synthetic upload label', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/admin/upload');
  const box = page.getByRole('checkbox', { name: /synthetic/i });
  await expect(box).toBeVisible();
  if (phase === 'after') await expect(box).toHaveAccessibleName(/problem-room proof/i);
  await page.screenshot({ path: shot('upload') });
});

test('roles hide win and loss', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/admin/access?tab=roles');
  await expect(page.getByText('Bid manager')).toBeVisible();
  if (phase === 'before') await expect(page.getByText('Win and loss').first()).toBeVisible();
  else await expect(page.getByText('Win and loss')).toHaveCount(0);
  await page.screenshot({ path: shot('roles'), fullPage: true });
});

test('retention schedule copy', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/admin/privacy-security?part=retention');
  if (phase === 'before') {
    await expect(page.getByText(/daily scheduled job/i)).toBeVisible();
  } else {
    await expect(page.getByText(/do not schedule/i).first()).toBeVisible();
    await expect(page.getByText(/daily scheduled job/i)).toHaveCount(0);
  }
  await page.screenshot({ path: shot('retention'), fullPage: true });
});

test('problem room empty approve', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.route(`**/api/shares/${shareId}`, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({
      json: {
        share: {
          id: shareId,
          title: 'Synthetic problem room',
          message: null,
          createdBy: { id: '01ARZ3NDEKTSV4RRFFQ69G5FAB', name: 'Ada' },
          createdAt: Date.UTC(2026, 10, 1),
          expiresAt: Date.UTC(2026, 11, 1),
          revokedAt: null,
          flaggedAt: null,
          watermark: true,
          namedAckAt: null,
          domainLock: null,
          status: 'active',
        },
        items: [
          {
            videoId: '01ARZ3NDEKTSV4RRFFQ69G5FAC',
            title: 'Northwind freight story',
            posterUrl: null,
            status: 'available',
          },
        ],
        viewers: [],
        viewersTruncated: false,
        totals: {
          opens: 0,
          plays: 0,
          watchedMs: 0,
          viewers: 0,
          forwards: 0,
          averageCompletion: null,
        },
        videoCompletion: [],
        timeline: [],
        problemMetric: {
          asOf: Date.UTC(2026, 10, 12, 3, 0, 0),
          days30: { opens: 0, saves: 0 },
          days90: { opens: 0, saves: 0 },
          neverOpened: 0,
        },
        briefs: [],
      },
    });
  });
  await page.route(`**/api/shares/${shareId}/questions**`, (route) =>
    route.fulfill({
      json: {
        items: [],
        truncated: false,
        brief: { open: 0, awaitingConfirmation: 0, resolved: 0, text: '' },
      },
    }),
  );
  await page.goto(`/screenings/${shareId}`);
  const form = page.locator('section', { has: page.getByRole('button', { name: 'Approve' }) });
  await expect(form).toBeVisible();
  await page.getByRole('button', { name: 'Approve' }).click();
  if (phase === 'before') {
    await expect(form.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText('no rooms in this window').first()).toBeVisible();
  } else {
    await expect(form.getByRole('alert')).toBeVisible();
    await expect(page.getByText('No rooms opened in this window.').first()).toBeVisible();
  }
  await page.screenshot({ path: shot('problem-room'), fullPage: true });
});

test('unknown withdraw link', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/s/not-a-real-token');
  await expect(page.getByRole('heading', { name: 'This screening has ended' })).toBeVisible();
  await page.getByRole('button', { name: 'Withdraw' }).click();
  if (phase === 'before') await expect(page.getByText('Your choice was not saved.')).toBeVisible();
  else await expect(page.getByText('This link was not found.')).toBeVisible();
  await page.screenshot({ path: shot('withdraw') });
});

test('screen evidence with no frame', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const videoId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
  await page.route(`**/api/admin/videos/${videoId}/review**`, (route) =>
    route.fulfill({
      json: {
        video: {
          id: videoId,
          title: 'Northwind freight story',
          description: null,
          status: 'needs_review',
          section: null,
          currentVersionId: '01ARZ3NDEKTSV4RRFFQ69G5FAW',
          publishedVersionId: null,
          createdAt: 1,
          updatedAt: 1,
          publishedAt: null,
          currentVersion: { number: 1, status: 'needs_review', error: null },
          pendingDetections: 1,
          serviceLineId: null,
          offerId: null,
          language: null,
          ownerUserId: null,
        },
        version: {
          id: '01ARZ3NDEKTSV4RRFFQ69G5FAW',
          number: 1,
          status: 'needs_review',
          error: null,
          durationMs: 10_000,
          width: 1280,
          height: 720,
          sourceName: 'story.mp4',
          sourceSize: 1000,
          createdAt: 1,
          createdBy: null,
          hlsPrefix: null,
          posterKey: null,
        },
        analysis: null,
        detections: [
          {
            id: 'd1',
            text: 'Northwind',
            normalized: 'northwind',
            source: 'screen',
            startMs: 1000,
            confidence: 0.9,
            status: 'pending',
            matchedCustomerId: null,
            matchedCustomerName: null,
            resolutionNote: null,
            resolvedBy: null,
            resolvedAt: null,
            frameUrl: null,
          },
        ],
        suggestions: { serviceLineId: null, offerId: null, useCaseIds: [] },
      },
    }),
  );
  await page.goto(`/admin/review/${videoId}`);
  await expect(page.getByRole('heading', { name: 'Northwind freight story' })).toBeVisible();
  if (phase === 'before') await expect(page.getByText(/heard in speech/i)).toBeVisible();
  else {
    await expect(page.getByText('No frame: shown on screen')).toBeVisible();
    await expect(page.getByText(/heard in speech/i)).toHaveCount(0);
  }
  await page.screenshot({ path: shot('evidence') });
});
