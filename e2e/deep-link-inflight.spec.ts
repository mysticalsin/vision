import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';
import { seedPublishedVideo } from './helpers/seed';

// packages/cf/fixtures/media/hls/480p/index.m3u8:
//   seg_00000.ts  EXTINF 6.0  → [0, 6)
//   seg_00001.ts  EXTINF 3.9  → [6, 9.9]
// ?t= is milliseconds. 7000 is 7s, inside seg_00001 and clear of both edges.
// Holding that response is the contract: the playhead must not jump to 7 while the
// bytes that contain it are still in flight, and it must land on 7 once they arrive.
// Holding seg_00001 for a time seg_00000 already covers (2s, 4s) is not that contract.
// This test does not go red if the old hls.js startPosition seek is put back. That seek waits
// until the segment that contains t has buffered, so the playhead stays put while seg_00001 is
// held and then lands on 7. The far start past the forward buffer, and a viewer seek that must
// cancel a pending resume, are covered by resume-seek.test.ts, which fails on those old behaviours.

const START_MS = 7000;
const START_SECONDS = 7;

test.use({ storageState: ADMIN_STATE });

let admin: APIRequestContext;
let videoId: string;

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
  videoId = await seedPublishedVideo(admin, {
    title: 'Deep link while its own segment is loading',
    section: 'customers',
  });
});

test.afterAll(async () => {
  await admin.dispose();
});

interface Playhead {
  currentTime: number;
  readyState: number;
  seeking: boolean;
  buffered: Array<[number, number]>;
  error: string | null;
}

const readPlayhead = (page: Page) =>
  page.locator('video').evaluate((el): Playhead => {
    const video = el as HTMLVideoElement;
    const alert = el.closest('[role="group"]')?.querySelector('[role="alert"]');
    return {
      currentTime: video.currentTime,
      readyState: video.readyState,
      seeking: video.seeking,
      buffered: Array.from({ length: video.buffered.length }, (_, i) => [
        video.buffered.start(i),
        video.buffered.end(i),
      ]),
      error: alert?.textContent?.replace(/\s+/g, ' ').trim() || null,
    };
  });

/** Holds the segment that contains the deep-link time. The returned function lets it proceed. */
async function holdContainingSegment(page: Page, path: string): Promise<() => void> {
  let release = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  let seen = false;
  const media: string[] = [];
  page.on('request', (request) => {
    if (/\.ts(?:\?|$)/.test(request.url())) media.push(new URL(request.url()).pathname);
  });
  await page.route('**/*seg_00001.ts*', async (route) => {
    seen = true;
    try {
      await opened;
      await route.continue();
    } catch {
      await route.abort().catch(() => undefined);
    }
  });

  await page.goto(path);
  await expect(page.getByRole('group', { name: /video player/i })).toBeVisible();
  const deadline = Date.now() + 20_000;
  while (!seen && Date.now() < deadline) await page.waitForTimeout(100);
  expect(seen, `seg_00001.ts was not requested.\n${media.join('\n')}`).toBe(true);
  return release;
}

test('?t=7000 stays off 7s while seg_00001 is in flight, then lands on 7s', async ({ page }) => {
  const release = await holdContainingSegment(page, `/videos/${videoId}?t=${START_MS}`);
  try {
    // Long enough for a seek that does not wait for this segment to move the playhead.
    const until = Date.now() + 2_500;
    while (Date.now() < until) {
      const during = await readPlayhead(page);
      expect(during.error, JSON.stringify(during)).toBeNull();
      expect(during.currentTime, JSON.stringify(during)).toBeLessThan(1);
      await page.waitForTimeout(200);
    }
    release();
    await expect
      .poll(async () => (await readPlayhead(page)).currentTime, { timeout: 15_000 })
      .toBeGreaterThan(START_SECONDS - 0.5);
    const landed = await readPlayhead(page);
    expect(landed.error, JSON.stringify(landed)).toBeNull();
    expect(landed.currentTime, JSON.stringify(landed)).toBeLessThan(START_SECONDS + 0.5);
  } finally {
    release();
  }
});
