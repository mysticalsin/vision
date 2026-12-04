import { ADMIN_STATE, expect, test } from './fixtures';

const shareId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

test.use({ storageState: ADMIN_STATE });

test('a 160-character problem name stays on screen at 390 px', async ({ page }) => {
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
        items: [],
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
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/screenings/${shareId}`);
  const name = 'N'.repeat(160);
  const field = page.getByLabel('Name');
  await field.fill(name);
  await expect(field).toHaveAttribute('title', name);
  const box = await field.boundingBox();
  expect(box).not.toBeNull();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
});
