import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Browser, Locator, Page, Request } from '@playwright/test';
import { ADMIN_STATE, expect, readCode, signInNewMember, test, uniqueEmail } from './fixtures';
import {
  elementFullscreenShimInstalled,
  installElementFullscreenShim,
} from './helpers/element-fullscreen';
import { seedPublishedVideo } from './helpers/seed';
import { expectNoSeriousViolations } from './helpers/a11y';

// The customer's side of a screening, end to end: landing, email, code, room, ended page. The e2e Worker issues
// 10 s playback grants and every video is the same 10 s clip, so a full playback also lives through a grant refresh.
const tag = randomBytes(3).toString('hex');
const TITLES = {
  one: `Invoice matching, start to finish ${tag}`,
  two: `Supplier onboarding in two weeks ${tag}`,
  three: `Cloud migration playbook ${tag}`,
};
const ids = {} as Record<keyof typeof TITLES, string>;
const MESSAGE = 'Two short stories from similar programmes, in the order we discussed.';
const SHARE_TITLE = `Automation stories ${tag}`;

test.describe.configure({ mode: 'serial' });

let admin: APIRequestContext;
/** Creates and revokes this spec's screenings: a member of its own, so the per-user hourly limit is not shared. */
let owner: APIRequestContext;
let baseURL = '';

interface Screening {
  id: string;
  token: string;
  invited: string;
}
const main = {} as Screening;
const mixed = {} as Screening;

async function createShare(videoIds: string[], title: string): Promise<Screening> {
  const invited = uniqueEmail('customer');
  const res = await owner.post('/api/shares', {
    data: {
      videoIds,
      recipients: [invited],
      title,
      message: MESSAGE,
      expiry: { kind: 'days', days: 30 },
      watermark: true,
      acknowledgeNamedCustomers: true,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const body = (await res.json()) as { id: string; url: string };
  return { id: body.id, token: body.url.split('/s/')[1] ?? '', invited };
}

test.beforeAll(async ({ playwright, baseURL: base }) => {
  test.setTimeout(300_000);
  baseURL = base ?? '';
  admin = await playwright.request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: ADMIN_STATE,
    extraHTTPHeaders: {
      'X-Vision-Request': '1',
      Origin: baseURL,
      'CF-Connecting-IP': '10.250.250.1',
    },
  });
  owner = (await signInNewMember(playwright, baseURL)).context;
  for (const key of Object.keys(TITLES) as (keyof typeof TITLES)[]) {
    ids[key] = await seedPublishedVideo(admin, { title: TITLES[key], section: 'customers' });
  }
  Object.assign(main, await createShare([ids.one, ids.two], SHARE_TITLE));
  // The second video of this screening is archived: viewers see it greyed and playback skips it.
  Object.assign(mixed, await createShare([ids.one, ids.three, ids.two], `Mixed ${tag}`));
  const archived = await admin.post(`/api/admin/videos/${ids.three}/archive`);
  expect(archived.ok(), await archived.text()).toBe(true);
});
test.afterAll(async () => {
  await owner.dispose();
  await admin.dispose();
});

/** Email, then the six code boxes typed one after the other (which also exercises auto-submit). */
async function requestCode(page: Page, email: string): Promise<string> {
  await page.getByLabel('Email address').fill(email);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  return readCode(page.request, email, since);
}
async function typeCode(page: Page, code: string) {
  await page.getByLabel('Digit 1 of 6').click();
  await page.keyboard.type(code);
}
async function enterRoom(page: Page, token: string, email: string, title = TITLES.one) {
  await page.goto(`/s/${token}`);
  await typeCode(page, await requestCode(page, email));
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByRole('group', { name: /video player/i })).toBeVisible();
}

async function browserStores(page: Page) {
  return page.evaluate(() => ({
    local: Object.keys(localStorage).sort(),
    session: Object.keys(sessionStorage).sort(),
  }));
}

/** Optional watch analytics wait for the viewer's choice: tests that read reported events choose Allow. */
async function allowAnalytics(page: Page) {
  const ask = page.getByRole('region', { name: 'Share how you watch?' });
  await ask.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(ask).toBeHidden();
}

const play = async (page: Page) => {
  const button = page.getByRole('button', { name: 'Play', exact: true });
  await expect(button).toBeVisible({ timeout: 20_000 });
  await button.click();
};
const time = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);

async function staffDetail(browser: Browser, shareId: string) {
  const context = await browser.newContext({
    baseURL,
    storageState: ADMIN_STATE,
    ignoreHTTPSErrors: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(`/screenings/${shareId}`);
  return { page, context, kpi: (label: string) => page.getByTestId(`kpi-${label}`).locator('dd') };
}

test.describe('landing and verification', () => {
  test('the landing asks for email and keeps the sender, title and message off', async ({
    page,
  }) => {
    await page.goto(`/s/${main.token}`);
    await expect(page).toHaveTitle('Vision · Mantu');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await expect(page.getByText(SHARE_TITLE)).toHaveCount(0);
    await expect(page.getByText(MESSAGE)).toHaveCount(0);
    await expect(page.getByText(/^Available until /)).toHaveCount(0);
    await expect(page.getByText(/6-digit code/)).toBeVisible();
    await expect(page.getByLabel('Email address')).toBeVisible();
    // The short privacy notice sits on the email step, and links to the full one.
    await expect(page.getByText(/shortened IP address/)).toBeVisible();
    await expect(page.getByText(/24 months/)).toBeVisible();
    const full = page.getByRole('link', { name: 'Read the full privacy notice' });
    await expect(full).toHaveAttribute('href', `/s/${main.token}/privacy`);
    await expect(full).toHaveAttribute('target', '_blank');
    // Nothing leads into the staff app.
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(
      page.locator('a[href="/"], a[href^="/sign-in"], a[href^="/screenings"]'),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: /theme/i })).toHaveCount(0);
  });

  test('the full privacy notice states what is collected, why, how long, and who to ask', async ({
    page,
  }) => {
    await page.goto(`/s/${main.token}/privacy`);
    await expect(page).toHaveTitle('Vision · Mantu');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    for (const heading of [
      'Who is responsible',
      'What we collect',
      'Why we collect it',
      'How long we keep it',
      'Your rights and how to reach us',
    ]) {
      await expect(page.getByRole('heading', { level: 2, name: heading })).toBeVisible();
    }
    await expect(page.getByText(/Mantu Group is the controller/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'privacy@mantu.com' })).toHaveAttribute(
      'href',
      'mailto:privacy@mantu.com',
    );
    await expect(page.getByRole('link', { name: 'Back to the screening' })).toHaveAttribute(
      'href',
      `/s/${main.token}`,
    );
  });

  test('a wrong code gives one generic error and clears the boxes; the email can be changed', async ({
    page,
  }) => {
    await page.goto(`/s/${main.token}`);
    const email = uniqueEmail('customer');
    const code = await requestCode(page, email);
    await typeCode(page, code === '000000' ? '111111' : '000000');
    await expect(page.getByRole('alert')).toContainText('That code is not valid or has expired');
    await expect(page.getByLabel('Digit 1 of 6')).toHaveValue('');
    await expect(page.getByText(/Resend code in \d+ s/)).toBeVisible();
    await page.getByRole('button', { name: 'Use a different email' }).click();
    await expect(page.getByLabel('Email address')).toHaveValue(email);
  });

  test('an invited viewer verifies and watches; the sender sees one open and one play', async ({
    page,
    browser,
  }) => {
    await enterRoom(page, main.token, main.invited);
    await allowAnalytics(page);

    // The watermark is the viewer's own email, over the picture.
    await expect(page.getByTestId('watermark')).toHaveText(main.invited);
    await expect(page.getByText(`Watching as ${main.invited}`)).toBeVisible();
    // Playlist, the sender and how to reach them; no staff links.
    const playlist = page.getByRole('region', { name: SHARE_TITLE });
    await expect(playlist.getByRole('listitem')).toHaveCount(2);
    await expect(playlist.getByRole('button', { name: new RegExp(TITLES.one) })).toHaveAttribute(
      'aria-current',
      'true',
    );
    const sender = page.getByRole('region', { name: 'Shared by' });
    await expect(sender.getByText(MESSAGE)).toBeVisible();
    await expect(sender.getByRole('link', { name: 'Reply by email' })).toHaveAttribute(
      'href',
      /^mailto:[^?]+@[^?]+\?subject=Re%3A/,
    );
    await expect(sender.getByText(/^Available until /)).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);

    await play(page);
    await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(1);

    // A verified session survives a reload: straight to the room, no email step.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: TITLES.one })).toBeVisible();
    await expect(page.getByLabel('Email address')).toHaveCount(0);

    const staff = await staffDetail(browser, main.id);
    await expect(async () => {
      await staff.page.reload();
      await expect(staff.kpi('Plays')).toHaveText('1', { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    // One open per page load for the first video: the reload above made it two.
    await expect(staff.kpi('Opens')).toHaveText('2');
    const row = staff.page.getByRole('table', { name: 'Viewers' }).getByRole('row').filter({
      hasText: main.invited,
    });
    await expect(row.getByText('Invited')).toBeVisible();
    await staff.context.close();
  });

  test('saves nothing in the browser before Allow', async ({ page }) => {
    const share = await createShare([ids.one], `Storage before ${tag}`);
    await enterRoom(page, share.token, share.invited, TITLES.one);
    await play(page);
    await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(1);
    expect(await browserStores(page)).toEqual({ local: [], session: [] });
    const viewer = (await page.context().cookies()).find((c) => c.name === '__Host-vision_viewer');
    expect(viewer?.httpOnly).toBe(true);
  });

  test('a Deny or a withdrawal clears viewer storage and keeps the viewer cookie', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('vision-theme', 'dark');
      localStorage.setItem('vision.uploads', '{}');
      sessionStorage.setItem('vision.watched', '{"seed":{"ratio":1,"done":true}}');
      sessionStorage.setItem('vision.reel', '["seed"]');
    });
    const share = await createShare([ids.one], `Storage deny ${tag}`);
    await enterRoom(page, share.token, share.invited, TITLES.one);
    await page.getByRole('button', { name: 'No, thanks' }).click();
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
    await expect.poll(() => browserStores(page)).toEqual({ local: [], session: [] });

    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Withdraw' })).toBeVisible();
    await play(page);
    await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(1);
    await expect.poll(async () => (await browserStores(page)).session).toContain('vision.watched');
    await page.getByRole('button', { name: 'Withdraw' }).click();
    await expect.poll(() => browserStores(page)).toEqual({ local: [], session: [] });
    const viewer = (await page.context().cookies()).find((c) => c.name === '__Host-vision_viewer');
    expect(viewer?.httpOnly).toBe(true);
  });

  test('a viewer withdraws consent and can allow it again', async ({ page }) => {
    test.setTimeout(120_000);
    const sent: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/events')) sent.push(r.postData() ?? '');
    });
    const share = await createShare([ids.one], `Withdrawal ${tag}`);
    await enterRoom(page, share.token, share.invited);
    await expect(page.getByText('You can withdraw this at any time.')).toBeVisible();
    expect(sent).toEqual([]);
    await allowAnalytics(page);

    await expect(page.getByRole('button', { name: 'Withdraw' })).toBeVisible();
    await play(page);
    await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(1);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => sent.some((body) => body.includes('"progress"'))).toBe(true);
    const recorded = sent.length;

    // A resume is not a new play, so this watches the request log: nothing leaves while withdrawn.
    await page.getByRole('button', { name: 'Withdraw' }).click();
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
    await play(page);
    await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(2);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    expect(sent).toHaveLength(recorded);

    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Withdraw' })).toBeVisible();
    const mark = time(page);
    await play(page);
    await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(await mark);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => sent.length).toBeGreaterThan(recorded);
  });

  test('a forwarded email verifies and is recorded as forwarded', async ({ page, browser }) => {
    const colleague = uniqueEmail('colleague');
    await enterRoom(page, main.token, colleague);

    const staff = await staffDetail(browser, main.id);
    const row = staff.page.getByRole('table', { name: 'Viewers' }).getByRole('row').filter({
      hasText: colleague,
    });
    await expect(row.getByText('Forwarded')).toBeVisible();
    await expect(staff.kpi('Forwards')).toHaveText('1');
    await staff.context.close();
  });
});

type HitPoint = { x: number; y: number; space: 'video' | 'viewport' };

/**
 * '' when `point` is the video element itself: `elementFromPoint` returns that node, and a
 * right-click there (video space only) delivers `contextmenu` to it. Otherwise false.
 * `data-context-hit="self"` and `proof.ran` are set only on the success path.
 */
async function videoContextHit(
  page: Page,
  video: Locator,
  point: HitPoint,
  proof: { ran: boolean; name: string },
): Promise<'' | false> {
  const handle = await video.elementHandle();
  if (!handle) {
    proof.name = 'missing';
    return false;
  }
  const probed = await page.evaluate(
    ({ node, point }) => {
      const rect = node.getBoundingClientRect();
      const x = point.space === 'video' ? rect.left + point.x : point.x;
      const y = point.space === 'video' ? rect.top + point.y : point.y;
      const top = document.elementFromPoint(x, y);
      return { same: top === node, name: top instanceof Element ? top.localName : 'nothing' };
    },
    { node: handle, point },
  );
  proof.name = probed.name;
  if (!probed.same) {
    await handle.evaluate((node, name) => node.setAttribute('data-context-hit', name), probed.name);
    return false;
  }
  if (point.space !== 'video') return false;
  const clickName = page.evaluate(
    (node) =>
      new Promise<string>((resolve) => {
        document.addEventListener(
          'contextmenu',
          (event) => {
            const target = event.target;
            if (target === node) resolve('');
            else resolve(target instanceof Element ? target.localName : 'nothing');
          },
          { capture: true, once: true },
        );
      }),
    handle,
  );
  await video.click({ button: 'right', position: { x: point.x, y: point.y } });
  const landed = await clickName;
  if (landed !== '') {
    proof.name = landed;
    await handle.evaluate((node, name) => node.setAttribute('data-context-hit', name), landed);
    return false;
  }
  proof.name = 'self';
  proof.ran = true;
  await handle.evaluate((node) => node.setAttribute('data-context-hit', 'self'));
  return '';
}

test.describe('the room', () => {
  test('follows the playlist: Up next counts down, can be cancelled, skips unavailable videos', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const opened: { videoId: string; type: string }[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/events')) {
        opened.push(r.postDataJSON() as { videoId: string; type: string });
      }
    });
    await enterRoom(page, mixed.token, uniqueEmail('customer'));
    await allowAnalytics(page);

    // The archived video keeps its place, greyed, and cannot be chosen.
    const playlist = page.getByRole('region', { name: `Mixed ${tag}` });
    const gone = playlist.getByRole('button', { name: new RegExp(TITLES.three) });
    await expect(gone).toBeDisabled();
    await expect(gone).toContainText('No longer available');

    await play(page);
    const upNext = page.getByTestId('up-next');
    await expect(upNext).toBeVisible({ timeout: 25_000 });
    await expect(upNext).toContainText('Up next in');
    await expect(upNext).toContainText(TITLES.two);
    await expect(upNext).not.toContainText(TITLES.three);

    // Cancel stays on the finished video.
    await upNext.getByRole('button', { name: 'Cancel' }).click();
    await expect(upNext).toHaveCount(0);
    await page.waitForTimeout(6_000);
    await expect(page.getByRole('heading', { level: 1, name: TITLES.one })).toBeVisible();
    await expect(playlist.getByRole('button', { name: new RegExp(TITLES.one) })).toContainText(
      'Now playing',
    );

    // Replaying to the end and doing nothing moves on after five seconds.
    await page.getByRole('button', { name: 'Replay' }).click();
    await expect(upNext).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole('heading', { level: 1, name: TITLES.two })).toBeVisible({
      timeout: 12_000,
    });
    await expect(playlist.getByRole('button', { name: new RegExp(TITLES.one) })).toContainText(
      'Watched',
    );
    await expect(page.getByText('Video 3 of 3')).toBeVisible();
    // One open for the first video, one for the one it moved on to.
    expect(opened.filter((e) => e.type === 'open').map((e) => e.videoId)).toEqual([
      ids.one,
      ids.two,
    ]);
  });

  test('fullscreen survives auto-advance, with Up next still on screen', async ({
    page,
    browserName,
  }) => {
    test.setTimeout(120_000);
    // Installed for a browser whose element fullscreen does not work. The browser's own method
    // runs first, and the stand-in takes over only when that call fails. The player's container
    // is still what stays fullscreen across the next video.
    await installElementFullscreenShim(page);
    const reports: { videoId: string; type: string }[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/events')) {
        reports.push(r.postDataJSON() as { videoId: string; type: string });
      }
    });
    await enterRoom(page, main.token, uniqueEmail('customer'));
    await allowAnalytics(page);
    const player = page.getByRole('group', { name: /video player/i });
    await page.getByRole('button', { name: 'Fullscreen' }).click();
    await expect(player).toHaveAttribute('data-fullscreen', 'true');
    if (browserName === 'chromium') {
      expect(await elementFullscreenShimInstalled(page)).toBe(false);
    }
    await play(page);

    // Up next lives inside the fullscreen container, so it is on screen, and Cancel has focus.
    const upNext = page.getByTestId('up-next');
    await expect(upNext).toBeVisible({ timeout: 25_000 });
    expect(await upNext.evaluate((el) => document.fullscreenElement?.contains(el))).toBe(true);
    await expect(upNext.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(page.getByRole('status').filter({ hasText: 'Up next:' })).toContainText(
      TITLES.two,
    );

    // It moves on by itself, in the same fullscreen player, and starts playing.
    await expect(page.getByRole('heading', { level: 1, name: TITLES.two })).toBeVisible({
      timeout: 12_000,
    });
    await expect(player).toHaveAttribute('data-fullscreen', 'true');
    expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    await expect(upNext).toHaveCount(0);
    await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(0.5);

    // Bookkeeping stays per video: one open each, and the first video's complete is its own.
    expect(reports.filter((e) => e.type === 'open').map((e) => e.videoId)).toEqual([
      ids.one,
      ids.two,
    ]);
    expect(reports.filter((e) => e.type === 'complete').map((e) => e.videoId)).toEqual([ids.one]);
    expect(reports.filter((e) => e.type === 'play').map((e) => e.videoId)).toEqual([
      ids.one,
      ids.two,
    ]);
  });

  test('picking another video in the playlist opens it', async ({ page }) => {
    await enterRoom(page, main.token, uniqueEmail('customer'));
    await page
      .getByRole('region', { name: SHARE_TITLE })
      .getByRole('button', { name: new RegExp(TITLES.two) })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: TITLES.two })).toBeVisible();
    await expect(page.getByText('Video 2 of 2')).toBeVisible();
  });

  test('the player and the playlist sit side by side inside a desktop window', async ({ page }) => {
    await enterRoom(page, main.token, uniqueEmail('customer'));
    const player = await page.getByRole('group', { name: /video player/i }).boundingBox();
    const playlist = await page.getByRole('region', { name: SHARE_TITLE }).boundingBox();
    expect(player).not.toBeNull();
    expect(playlist).not.toBeNull();
    expect(player?.width).toBeLessThanOrEqual(1200);
    expect(playlist?.x).toBeGreaterThan((player?.x ?? 0) + (player?.width ?? 0));
    const width = page.viewportSize()?.width ?? 0;
    const edges = await page
      .locator('main')
      .locator('section, ol > li, header')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right)));
    expect(Math.max(...edges)).toBeLessThanOrEqual(width);
  });

  test('a screening revoked while it is open ends on the next action', async ({ page }) => {
    const revocable = await createShare([ids.one, ids.two], `Revocable ${tag}`);
    await enterRoom(page, revocable.token, revocable.invited);
    const revoked = await owner.post(`/api/shares/${revocable.id}/revoke`);
    expect(revoked.ok(), await revoked.text()).toBe(true);

    // The next action is picking another video. The player's own refresh may get there first (the page is already
    // on the ended page then, and the playlist is gone): either way the viewer ends up on it.
    await page
      .getByRole('region', { name: `Revocable ${tag}` })
      .getByRole('button', { name: new RegExp(TITLES.two) })
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    await expect(
      page.getByRole('heading', { level: 1, name: 'This screening has ended' }),
    ).toBeVisible();
    await expect(page.getByText('Ask the person who shared it for a new link.')).toBeVisible();
    await expect(page.locator('video')).toHaveCount(0);
  });

  test('a lost session goes back to the email step with a notice, and verifying again returns', async ({
    page,
  }) => {
    const email = uniqueEmail('customer');
    await enterRoom(page, main.token, email);
    await page.context().clearCookies();
    await page
      .getByRole('region', { name: SHARE_TITLE })
      .getByRole('button', { name: new RegExp(TITLES.two) })
      .click();
    await expect(page.getByText(/Your session ended/)).toBeVisible();
    await expect(page.getByLabel('Email address')).toBeVisible();
    await typeCode(page, await requestCode(page, email));
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('group', { name: /video player/i })).toBeVisible();
  });

  test('right-click on the video offers no way to save it', async ({ page }) => {
    await enterRoom(page, main.token, uniqueEmail('customer'));
    const video = page.locator('video');
    const prevented = await video.evaluate((el) => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(prevented).toBe(true);
    // The corner of the picture is this video node. The center is the play icon.
    // elementFromPoint and the contextmenu target both have to be that node. Success
    // is the empty string, which toBeTruthy() rejects. The mark and proof.ran are
    // written only on that path, so deleting the expect leaves both unset.
    const proof = { ran: false, name: 'unset' };
    expect(
      await videoContextHit(page, video, { x: 8, y: 8, space: 'video' }, proof),
      `hit <${proof.name}>`,
    ).toBe('');
    expect(proof.ran).toBe(true);
    await expect(video).toHaveAttribute('data-context-hit', 'self');
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect(await video.evaluate((el: HTMLVideoElement) => el.controls)).toBe(false);
    expect(await video.getAttribute('controlslist')).toContain('nodownload');
    await expect(page.locator('a[download]')).toHaveCount(0);
  });

  test('no request from a screening page carries a Referer', async ({ page }) => {
    // The listener only records requests. Their headers are read after it is removed, so every header read is awaited
    // before the test ends; a read started from the listener would race the end of the test (`Test ended`).
    const seen: Request[] = [];
    const record = (r: Request) => seen.push(r);
    page.on('request', record);
    const landing = await page.goto(`/s/${main.token}`);
    expect(landing?.headers()['referrer-policy']).toBe('no-referrer');
    expect(await page.evaluate(() => document.referrer)).toBe('');
    await typeCode(page, await requestCode(page, uniqueEmail('customer')));
    await expect(page.getByRole('heading', { level: 1, name: TITLES.one })).toBeVisible();
    await play(page);
    await expect.poll(() => time(page), { timeout: 15_000 }).toBeGreaterThan(0.5);
    const privacy = await page.goto(`/s/${main.token}/privacy`);
    expect(privacy?.headers()['referrer-policy']).toBe('no-referrer');
    expect(await page.evaluate(() => document.referrer)).toBe('');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    page.off('request', record);

    const requests = await Promise.all(
      seen.map(async (r) => ({ url: r.url(), referer: (await r.allHeaders())['referer'] })),
    );
    expect(requests.length).toBeGreaterThan(10);
    expect(requests.some((r) => r.url.includes('/api/public/s/'))).toBe(true);
    expect(requests.some((r) => r.url.includes('/api/play/'))).toBe(true);
    // Chromium keeps Referer in the provisional header map as an empty string when it did not send the header, and
    // allHeaders() returns that string for a memory-cache hit (no raw headers). Absent and empty leak nothing. The
    // document policy and document.referrer above are the other half. A non-empty value would be the token leaving.
    expect(requests.filter((r) => r.referer !== undefined && r.referer !== '')).toEqual([]);
  });
});

test.describe('ended', () => {
  test('an unknown link shows the same email step as a live one', async ({ page }) => {
    await page.goto(`/s/${randomBytes(16).toString('base64url')}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await expect(page.getByLabel('Email address')).toBeVisible();
    await expect(page.getByText('This screening has ended')).toHaveCount(0);
    await expect(page.getByRole('navigation')).toHaveCount(0);
  });

  test('an expired link is played back as the same email step', async ({ page }) => {
    // The e2e server cannot move its clock. The API tests cover expiry. Here the page is shown the unauthenticated
    // answer: the same verify body a live link returns, and a reel that asks for email.
    await page.route(`**/api/public/s/${main.token}`, (route) =>
      route.fulfill({ json: { state: 'verify' } }),
    );
    await page.route(`**/api/public/s/${main.token}/reel`, (route) =>
      route.fulfill({
        status: 401,
        json: { error: { code: 'unauthenticated', message: 'Verify your email to continue' } },
      }),
    );
    await page.goto(`/s/${main.token}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await expect(page.getByText(SHARE_TITLE)).toHaveCount(0);
  });

  test('a revoked link shows the same email step on a fresh visit', async ({ page }) => {
    const gone = await createShare([ids.one], `Withdrawn ${tag}`);
    const revoked = await owner.post(`/api/shares/${gone.id}/revoke`);
    expect(revoked.ok()).toBe(true);
    await page.goto(`/s/${gone.token}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await expect(page.getByText(`Withdrawn ${tag}`)).toHaveCount(0);
  });
});

test.describe('phone layout', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('landing, code step, room and ended page fit 390 px, the playlist below the player', async ({
    page,
  }) => {
    const noSidewaysScroll = async (label: string) => {
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, label).toBeLessThanOrEqual(0);
    };
    await page.goto(`/s/${main.token}`);
    await expect(page.getByLabel('Email address')).toBeVisible();
    await noSidewaysScroll('landing');
    const email = uniqueEmail('customer');
    const code = await requestCode(page, email);
    await noSidewaysScroll('code step');
    await typeCode(page, code);
    await expect(page.getByRole('heading', { level: 1, name: TITLES.one })).toBeVisible();
    await noSidewaysScroll('room');

    const player = await page.getByRole('group', { name: /video player/i }).boundingBox();
    const playlist = await page.getByRole('region', { name: SHARE_TITLE }).boundingBox();
    expect(player).not.toBeNull();
    expect(playlist).not.toBeNull();
    expect(player?.width).toBeGreaterThan(340);
    expect(player?.width).toBeLessThanOrEqual(390);
    expect(playlist?.y).toBeGreaterThan((player?.y ?? 0) + (player?.height ?? 0));
    // The backdrop clips whatever sticks out, so the page never scrolls sideways even when a card is cut off:
    // measure every block of the room against the screen instead.
    const edges = await page
      .locator('main')
      .locator('section, ol > li, header')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right)));
    expect(edges.length).toBeGreaterThan(5);
    expect(Math.max(...edges)).toBeLessThanOrEqual(390);

    await page.goto(`/s/${randomBytes(16).toString('base64url')}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await noSidewaysScroll('ended');
  });
});

test.describe('accessibility', () => {
  test('landing, code step, room and ended page have no serious violations', async ({ page }) => {
    await page.goto(`/s/${main.token}`);
    await expect(page.getByLabel('Email address')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expectNoSeriousViolations(page);

    const code = await requestCode(page, uniqueEmail('customer'));
    await page.waitForLoadState('networkidle');
    await expectNoSeriousViolations(page);

    await typeCode(page, code);
    await expect(page.getByRole('heading', { level: 1, name: TITLES.one })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await page.waitForLoadState('networkidle');
    await expectNoSeriousViolations(page);

    await page.goto(`/s/${randomBytes(16).toString('base64url')}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Verify your email to open this screening' }),
    ).toBeVisible();
    await expectNoSeriousViolations(page);

    await page.goto(`/s/${main.token}/privacy`);
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    await expectNoSeriousViolations(page);
  });
});
