import { mkdirSync } from 'node:fs';
import { type APIRequestContext, type Page } from '@playwright/test';
import { ADMIN_EMAIL, ADMIN_STATE, expect, test } from './fixtures';
import {
  pictureInPictureBlocked,
  pictureInPictureRefused,
  remotePlaybackBlocked,
} from './helpers/media-locks';
import { seedPublishedVideo } from './helpers/seed';

// The e2e Worker issues playback grants that live 10 s (PLAYBACK_GRANT_TTL_SECONDS in wrangler.jsonc, env e2e) and
// the fixture video is 10 s long, so every full playback lives through at least one grant refresh.
const CHAPTERS = [
  { startMs: 0, title: 'Introduction' },
  { startMs: 3_000, title: 'The demo' },
  { startMs: 6_500, title: 'Results' },
];

interface PlayerEvent {
  type: string;
  positionMs: number;
  watchedDeltaMs: number;
}
declare global {
  interface Window {
    __events: PlayerEvent[];
    __csp: string[];
    __pipRefusal: string | undefined;
  }
}

test.use({ storageState: ADMIN_STATE });
test.describe.configure({ mode: 'serial' });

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
      'CF-Connecting-IP': '10.251.251.1',
    },
  });
  videoId = await seedPublishedVideo(admin, { title: 'Player fixture', section: 'customers' });
});
test.afterAll(async () => {
  await admin.dispose();
});

/** Opens the staff video page with the three-chapter list the fake pipeline does not produce. */
async function openVideo(page: Page, { chapters = true } = {}) {
  await page.addInitScript(() => {
    window.__events = [];
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
    document.addEventListener('vision:player', (e) =>
      window.__events.push((e as CustomEvent<PlayerEvent>).detail),
    );
  });
  if (chapters) {
    await page.route(`**/api/videos/${videoId}`, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as object;
      await route.fulfill({ response: res, json: { ...body, chapters: CHAPTERS } });
    });
  }
  await page.goto(`/videos/${videoId}`);
  await expect(page.getByRole('group', { name: /video player/i })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
    timeout: 20_000,
  });
}

const video = (page: Page) => page.locator('video');
const time = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentTime);
const events = (page: Page) => page.evaluate(() => window.__events);

test('plays through grant refreshes without an interruption and reports play, progress and complete', async ({
  page,
}) => {
  const grantRequests: string[] = [];
  const statuses: number[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/playback-grant')) grantRequests.push(r.url());
  });
  page.on('response', (r) => {
    if (r.url().includes('/api/play/')) statuses.push(r.status());
  });
  await openVideo(page);

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  // A 10 s clip: the generous timeout is for a loaded machine (the test is about the grant refresh, not speed).
  await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(8.5);

  // The grant was replaced before it ran out; nothing was refused and the error panel never showed.
  expect(grantRequests.length).toBeGreaterThanOrEqual(2);
  expect(statuses.length).toBeGreaterThan(0);
  expect(statuses.filter((s) => s >= 400)).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);

  await expect(page.getByRole('button', { name: 'Replay' })).toBeVisible({ timeout: 10_000 });
  const seen = await events(page);
  expect(seen.map((e) => e.type)).toEqual(expect.arrayContaining(['play', 'progress', 'complete']));
  expect(seen[0]).toMatchObject({ type: 'play' });
  expect(seen.at(-1)).toMatchObject({ type: 'complete' });
  const watched = seen.reduce((sum, e) => sum + e.watchedDeltaMs, 0);
  expect(watched).toBeGreaterThan(7_500);
  expect(watched).toBeLessThan(13_000);
  for (const e of seen) expect(e.watchedDeltaMs).toBeLessThanOrEqual(15_000);

  // The CSP (no inline <style>, scripts and workers from self/blob only) was never violated, and the player
  // injected no <style> element or constructed stylesheet.
  expect(await page.evaluate(() => window.__csp)).toEqual([]);
  expect(
    await page.evaluate(() => ({
      styles: document.querySelectorAll('style').length,
      adopted: document.adoptedStyleSheets.length,
    })),
  ).toEqual({ styles: 0, adopted: 0 });

  // Playing again after the end is a new view.
  await page.getByRole('button', { name: 'Replay' }).click();
  await expect
    .poll(async () => (await events(page)).filter((e) => e.type === 'play').length)
    .toBe(2);
});

test('recovers from a refused segment by refreshing the grant once and retrying', async ({
  page,
}) => {
  let refused = 0;
  let grants = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/playback-grant')) grants += 1;
  });
  await page.route(/\/api\/play\/[^/]+\/\d+p\/seg_00000\.ts/, async (route) => {
    if (refused === 0) {
      refused += 1;
      await route.fulfill({
        status: 403,
        json: { error: { code: 'forbidden', message: 'Invalid or expired playback grant' } },
      });
    } else await route.continue();
  });
  await openVideo(page);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(2);
  expect(refused).toBe(1);
  expect(grants).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('keyboard shortcuts and slider semantics', async ({ page }) => {
  await openVideo(page);
  const player = page.getByRole('group', { name: /video player/i });
  await player.focus();

  await page.keyboard.press('Space');
  await expect.poll(() => time(page), { timeout: 10_000 }).toBeGreaterThan(0.5);
  await page.keyboard.press('k');
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

  const before = await time(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => time(page)).toBeGreaterThan(before + 4);
  await page.keyboard.press('j');
  await expect.poll(() => time(page)).toBeLessThan(0.5);
  await page.keyboard.press('l');
  await expect.poll(() => time(page)).toBeGreaterThan(9.5);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => time(page)).toBeLessThan(6);

  const volume = () => video(page).evaluate((v: HTMLVideoElement) => v.volume);
  await page.keyboard.press('ArrowDown');
  await expect.poll(volume).toBeCloseTo(0.95, 2);
  await page.keyboard.press('ArrowUp');
  await expect.poll(volume).toBeCloseTo(1, 2);

  const muted = () => video(page).evaluate((v: HTMLVideoElement) => v.muted);
  await page.keyboard.press('m');
  await expect.poll(muted).toBe(true);
  await expect(page.getByRole('button', { name: 'Unmute' })).toBeVisible();
  await page.keyboard.press('m');
  await expect.poll(muted).toBe(false);

  // The seek bar is a real slider with a readable value.
  const seek = page.getByRole('slider', { name: 'Seek' });
  await expect(seek).toHaveAttribute('aria-valuetext', /^\d+:\d{2} of 0:10$/);
  await seek.focus();
  await seek.press('End');
  await expect(seek).toHaveAttribute('aria-valuetext', '0:10 of 0:10');
  await seek.press('Home');
  await expect(seek).toHaveAttribute('aria-valuetext', '0:00 of 0:10');
  await seek.press('ArrowRight');
  await expect(seek).toHaveAttribute('aria-valuetext', '0:05 of 0:10');
});

test('chapters, speed and quality menus', async ({ page }) => {
  await openVideo(page);
  await expect(page.getByTestId('chapter-tick')).toHaveCount(2);

  await page.getByRole('button', { name: 'Chapters' }).click();
  const menu = page.getByRole('menu', { name: 'Chapters' });
  await expect(menu.getByRole('menuitem')).toHaveText([/Introduction/, /The demo/, /Results/]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => time(page)).toBeGreaterThan(2.9);
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Chapters' })).toBeFocused();

  await page.getByRole('button', { name: /Playback speed/ }).click();
  await page.getByRole('menuitemradio', { name: '2×' }).click();
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(2);
  await expect(page.getByRole('button', { name: 'Playback speed, 2×' })).toBeVisible();

  await page.getByRole('button', { name: 'Quality' }).click();
  await expect(page.getByRole('menuitemradio', { name: /^Auto/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByRole('menuitemradio', { name: '480p', exact: true }).click();
  await page.getByRole('button', { name: 'Quality' }).click();
  await expect(page.getByRole('menuitemradio', { name: '480p', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('offers no way to download the video', async ({ page }) => {
  await openVideo(page);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => time(page), { timeout: 10_000 }).toBeGreaterThan(0.5);

  const facts = await video(page).evaluate((v: HTMLVideoElement) => {
    const ctx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    v.dispatchEvent(ctx);
    const webkit = v as HTMLVideoElement & {
      webkitSupportsPresentationMode?: (mode: string) => boolean;
    };
    const webkitPresentationMode =
      typeof webkit.webkitSupportsPresentationMode === 'function' &&
      webkit.webkitSupportsPresentationMode('picture-in-picture');
    return {
      controlsList: v.getAttribute('controlslist'),
      pip: {
        disablePictureInPicture: v.disablePictureInPicture as boolean | undefined,
        attribute: v.getAttribute('disablepictureinpicture'),
        requestPictureInPicture: typeof v.requestPictureInPicture === 'function',
        pictureInPictureEnabled: 'pictureInPictureEnabled' in document,
        webkitPresentationMode,
      },
      remote: {
        disableRemotePlayback: v.disableRemotePlayback as boolean | undefined,
        attribute: v.getAttribute('disableremoteplayback'),
        remote: 'remote' in v,
      },
      hasControls: v.hasAttribute('controls'),
      contextMenuPrevented: ctx.defaultPrevented,
      src: v.currentSrc,
      mse: 'MediaSource' in window || 'ManagedMediaSource' in window,
    };
  });
  expect(facts.controlsList).toContain('nodownload');
  expect(facts.controlsList).toContain('noremoteplayback');
  expect(pictureInPictureBlocked(facts.pip)).toBe(true);
  expect(remotePlaybackBlocked(facts.remote)).toBe(true);
  if (facts.pip.requestPictureInPicture) {
    await video(page).evaluate((v: HTMLVideoElement) => {
      v.addEventListener(
        'click',
        () => {
          void v.requestPictureInPicture().then(
            () => {
              window.__pipRefusal = 'entered';
            },
            (error: unknown) => {
              const caught = error as DOMException;
              window.__pipRefusal = `${caught.name}\n${caught.message}`;
            },
          );
        },
        { once: true },
      );
    });
    await video(page).click({ force: true });
    await expect.poll(() => page.evaluate(() => window.__pipRefusal)).toBeTruthy();
    const refused = await page.evaluate(() => window.__pipRefusal ?? '');
    const breakAt = refused.indexOf('\n');
    const name = breakAt === -1 ? refused : refused.slice(0, breakAt);
    const message = breakAt === -1 ? '' : refused.slice(breakAt + 1);
    expect(name).toBe('InvalidStateError');
    expect(pictureInPictureRefused(name, message)).toBe(true);
  }
  expect(facts.hasControls).toBe(false);
  expect(facts.contextMenuPrevented).toBe(true);
  // Media Source Extensions play from a blob: there is no media URL to save.
  if (facts.mse) expect(facts.src).toMatch(/^blob:/);
  await expect(page.getByRole('button', { name: /download/i })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: /download/i })).toHaveCount(0);
});

test('the watermark carries the viewer email, faint and unclickable', async ({ page }) => {
  await openVideo(page);
  const mark = page.getByTestId('watermark');
  await expect(mark).toHaveText(ADMIN_EMAIL);
  const style = await mark.evaluate((el) => {
    const s = getComputedStyle(el);
    return { color: s.color, pointerEvents: s.pointerEvents, position: s.position };
  });
  expect(style.pointerEvents).toBe('none');
  expect(style.position).toBe('absolute');
  // White with a dark halo, faint through the element's opacity rather than its colour.
  expect(style.color).toMatch(/^rgb\(255, 255, 255\)$/);
  expect(await mark.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.4');
  // A click on the mark reaches the video underneath.
  const box = (await mark.boundingBox())!;
  await page.mouse.click(box.x + 4, box.y + box.height / 2);
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true);
});

/** Resolves after the browser has painted what was just changed (WebKit screenshots can lag a style change). */
const painted = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );

/** The largest luminance difference (0 to 255) between two screenshots of the same area, decoded in the page. */
async function maxLuminanceDelta(page: Page, a: Buffer, b: Buffer): Promise<number> {
  const pngs = [a.toString('base64'), b.toString('base64')];
  return page.evaluate(async (images) => {
    // <img> elements, not fetch: the page's CSP allows data: images but not data: requests.
    const pixels = await Promise.all(
      images.map(async (b64) => {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('screenshot did not decode'));
          img.src = `data:image/png;base64,${b64}`;
        });
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no 2d context');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      }),
    );
    const [x, y] = pixels;
    if (!x || !y || x.length !== y.length) throw new Error('screenshots differ in size');
    const luma = (d: Uint8ClampedArray, i: number) =>
      0.2126 * (d[i] ?? 0) + 0.7152 * (d[i + 1] ?? 0) + 0.0722 * (d[i + 2] ?? 0);
    let max = 0;
    for (let i = 0; i < x.length; i += 4) max = Math.max(max, Math.abs(luma(x, i) - luma(y, i)));
    return max;
  }, pngs);
}

test('the watermark can be read over a white frame and over a dark one', async ({ page }) => {
  await openVideo(page);
  const mark = page.getByTestId('watermark');
  const box = (await mark.boundingBox())!;
  const clip = {
    x: Math.max(0, box.x - 4),
    y: Math.max(0, box.y - 4),
    width: box.width + 8,
    height: box.height + 8,
  };
  // The same area with and without the mark: how far the mark moves the pixels, whatever is underneath.
  const contrast = async () => {
    const withMark = await page.screenshot({ clip, type: 'png' });
    await mark.evaluate((el) => (el.style.visibility = 'hidden'));
    await painted(page);
    const without = await page.screenshot({ clip, type: 'png' });
    await mark.evaluate((el) => (el.style.visibility = ''));
    await painted(page);
    return maxLuminanceDelta(page, withMark, without);
  };

  // Poster frame (white in the fixture): white text alone would vanish here, the halo makes it show.
  expect(await contrast()).toBeGreaterThan(60);

  // Hide the picture: the dark player background is what is left.
  await video(page).evaluate((v) => (v.style.visibility = 'hidden'));
  await painted(page);
  expect(await contrast()).toBeGreaterThan(60);
});

test('fullscreen takes the container, so the watermark stays on screen', async ({ page }) => {
  await openVideo(page);
  await page.getByRole('button', { name: 'Fullscreen' }).click();
  const player = page.getByRole('group', { name: /video player/i });
  await expect(player).toHaveAttribute('data-fullscreen', 'true');
  await expect(page.getByRole('button', { name: 'Exit fullscreen' })).toBeVisible();
  // Where the browser has element fullscreen, it is the container (with watermark and video inside), not the video.
  const real = await page.evaluate(() => {
    const el = document.fullscreenElement;
    if (!el) return null;
    return {
      isVideo: el.tagName === 'VIDEO',
      hasWatermark: !!el.querySelector('[data-testid="watermark"]'),
      hasVideo: !!el.querySelector('video'),
    };
  });
  if (real) expect(real).toEqual({ isVideo: false, hasWatermark: true, hasVideo: true });
  await expect(page.getByTestId('watermark')).toBeVisible();
  await page.keyboard.press('f');
  await expect(player).toHaveAttribute('data-fullscreen', 'false');
});

test('controls hide while playing and return on movement, pause or keyboard focus', async ({
  page,
}) => {
  await openVideo(page);
  const player = page.getByRole('group', { name: /video player/i });
  await expect(player).toHaveAttribute('data-controls', 'visible');

  await page.mouse.move(400, 300);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(player).toHaveAttribute('data-controls', 'hidden', { timeout: 6_000 });

  await page.mouse.move(420, 320);
  await expect(player).toHaveAttribute('data-controls', 'visible');
  await expect(player).toHaveAttribute('data-controls', 'hidden', { timeout: 6_000 });

  // A keyboard user who tabs into the controls keeps them on screen.
  await player.focus();
  await page.keyboard.press('Tab');
  await expect(player).toHaveAttribute('data-controls', 'visible');
  await page.waitForTimeout(3_200);
  await expect(player).toHaveAttribute('data-controls', 'visible');

  // Paused: always visible.
  await page.keyboard.press('k');
  await page.mouse.move(10, 10);
  await page.waitForTimeout(3_200);
  await expect(player).toHaveAttribute('data-controls', 'visible');
});

test('pausing flushes a progress event with the time actually played', async ({ page }) => {
  await openVideo(page);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => time(page), { timeout: 10_000 }).toBeGreaterThan(2);
  await page.getByRole('group', { name: /video player/i }).focus();
  await page.keyboard.press('k');
  await expect.poll(async () => (await events(page)).some((e) => e.type === 'progress')).toBe(true);
  const all = await events(page);
  const last = all.at(-1);
  expect(last?.type).toBe('progress');
  // A stall on a busy machine splits the playing time over several progress events: add them up. It was played from 0
  // and paused straight after the playhead passed 2 s, so the total is not nothing and cannot exceed what the
  // playhead covered by much (the player counts wall time while it believes it is playing).
  const watched = all
    .filter((e) => e.type === 'progress')
    .reduce((sum, e) => sum + e.watchedDeltaMs, 0);
  const position = last?.positionMs ?? 0;
  // The event's position is where the picture stopped (whatever the speed of the machine), not a made-up number.
  expect(Math.abs(position - (await time(page)) * 1000)).toBeLessThan(600);
  expect(watched).toBeGreaterThan(50);
  expect(watched).toBeLessThanOrEqual(position + 5_000);
});

test('a failed grant shows a friendly error with a retry that works', async ({ page }) => {
  let fail = true;
  await page.route(`**/api/videos/${videoId}/playback-grant`, async (route) => {
    if (fail) {
      await route.fulfill({
        status: 500,
        json: { error: { code: 'internal', message: 'Something went wrong. Try again.' } },
      });
    } else await route.continue();
  });
  await page.addInitScript(() => {
    window.__events = [];
  });
  await page.goto(`/videos/${videoId}`);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('This video is not available', { timeout: 20_000 });
  fail = false;
  await alert.getByRole('button', { name: 'Try again' }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
    timeout: 20_000,
  });
});

// Review screenshots (not part of the normal run): SCREENSHOTS=1 npm run e2e -- player --project=chromium
test('screenshots', async ({ page }) => {
  test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 to refresh the review screenshots');
  const OUT = 'apps/web/screenshots/task-19';
  mkdirSync(OUT, { recursive: true });
  const shot = (name: string, target = page) =>
    target.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 80 });
  await page.setViewportSize({ width: 1280, height: 800 });
  await openVideo(page);
  const player = page.getByRole('group', { name: /video player/i });

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => time(page), { timeout: 10_000 }).toBeGreaterThan(4);
  await page.mouse.move(640, 400);
  await page.waitForTimeout(250);
  await shot('playing-with-controls');

  await page.getByRole('button', { name: 'Chapters' }).click();
  await page.waitForTimeout(250);
  await shot('chapters-menu');
  await page.keyboard.press('Escape');

  await player.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await player.screenshot({ path: `${OUT}/watermark-player.jpg`, type: 'jpeg', quality: 85 });

  const failing = await page.context().newPage();
  await failing.route(`**/api/videos/${videoId}/playback-grant`, (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'No' } } }),
  );
  await failing.setViewportSize({ width: 1280, height: 800 });
  await failing.goto(`/videos/${videoId}`);
  await expect(failing.getByRole('alert')).toBeVisible({ timeout: 20_000 });
  await shot('error-state', failing);
});
