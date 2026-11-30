/**
 * One headed journey per role. Later journeys use the people and videos created by earlier ones,
 * so the spec runs them serially on one fresh database.
 */
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  ADMIN_EMAIL,
  ADMIN_NAV,
  MANAGER_NAV,
  MEMBER_NAV,
  captureAnalytics,
  check,
  dashCount,
  dismissRemaining,
  expectTiles,
  formatUtc,
  navLabels,
  norm,
  officeZip,
  openRoleContext,
  pdfText,
  phrasePng,
  readCode,
  sameList,
  scannedPdf,
  setKnowledgeFields,
  signIn,
  signOut,
  sleep,
  tileValue,
  uploadAndReview,
  waitJob,
  type Session,
} from './helpers';

export async function signInOut(session: Session): Promise<void> {
  const admin = session.admin;
  await signIn(admin, ADMIN_EMAIL);
  await admin.getByRole('heading', { name: 'Library' }).waitFor({ state: 'attached' });
  await signOut(admin);
  await signIn(admin, ADMIN_EMAIL);
  await admin.getByRole('heading', { name: 'Library' }).waitFor({ state: 'attached' });
  await admin.getByRole('link', { name: 'Settings', exact: true }).click();
  await admin.getByRole('tab', { name: 'Privacy and security' }).click();
  await admin.getByRole('tab', { name: 'Staff access' }).click();
  const domains = admin.getByRole('list', { name: 'Sign-in domains' });
  if ((await domains.getByText('example.invalid', { exact: true }).count()) === 0) {
    await admin.getByLabel('New domain').fill('example.invalid');
    await admin.getByRole('button', { name: 'Add domain' }).click();
    await admin
      .getByRole('region', { name: /^Notifications/ })
      .getByText('example.invalid can now sign in')
      .waitFor();
  }
  await domains.getByText('example.invalid', { exact: true }).waitFor();
}

export async function navigation(session: Session): Promise<void> {
  const admin = session.admin;
  const labels = await navLabels(admin);
  check(
    sameList(labels, ADMIN_NAV),
    `admin nav was [${labels.join(', ')}], expected [${ADMIN_NAV.join(', ')}]`,
  );
  const expectHeading: Record<string, string> = {
    '/': 'Library',
    '/customers': 'Customers',
    '/anonymised': 'Anonymised',
    '/search': 'Search',
    '/screenings': 'My screenings',
    '/bids': 'Bid Pipeline',
    '/bids/studio': 'Landing page studio',
    '/bids/facts': 'Company facts',
    '/knowledge': 'Knowledge',
    '/admin': 'Dashboard',
    '/admin/upload': 'Upload',
    '/admin/review': 'Review queue',
    '/admin/videos': 'Videos',
    '/admin/screenings': 'All screenings',
    '/admin/analytics': 'Analytics',
    '/admin/users': 'Users',
    '/admin/settings': 'Settings',
    '/admin/audit': 'Audit log',
    '/admin/privacy': 'Privacy',
    '/admin/access': 'Access',
  };
  for (const [href, heading] of Object.entries(expectHeading)) {
    await admin.goto(href);
    if (heading === 'Library') {
      await admin.getByRole('heading', { name: 'Library' }).waitFor({ state: 'attached' });
    } else {
      await admin.getByRole('heading', { level: 1, name: heading }).waitFor();
    }
  }
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.goto('/');
  await admin.getByRole('button', { name: 'Open navigation' }).click();
  await admin
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Library' })
    .waitFor();
  await admin.setViewportSize({ width: 1440, height: 900 });
}

export async function analyticsEmpty(session: Session): Promise<void> {
  const admin = session.admin;
  const empty = await captureAnalytics(admin, 30);
  await expectTiles(admin, empty);
  check(
    empty.totals.publishedVideos === 0,
    `published videos ${empty.totals.publishedVideos} before any upload`,
  );
  check(empty.totals.screeningsCreated === 0, 'screenings already exist on a fresh database');
  check(empty.totals.opens === 0 && empty.totals.plays === 0, 'events exist before anyone watched');
  check(empty.totals.watchedMs === 0, 'watch time is not zero');
  await admin.getByText('No video has been played in this window.').waitFor();
  await admin.getByText('No video has been shared in this window.').waitFor();
  await admin.getByText('Nobody has created a screening in this window.').waitFor();
  await admin.getByText('No forwarded viewer first verified in this window.').waitFor();
  const range = norm(await admin.getByTestId('analytics-range').innerText());
  check(range.includes(norm(formatUtc(empty.since))), `range missing since: ${range}`);
  check(range.includes(norm(formatUtc(empty.now))), `range missing now: ${range}`);
  check(Math.abs(empty.now - empty.since - 30 * 86_400_000) < 2_000, '30-day span is not 30×24h');
  for (const days of [90, 365]) {
    const json = await captureAnalytics(admin, days);
    await expectTiles(admin, json);
    check(json.days === days, `response days ${json.days}`);
    check(
      Math.abs(json.now - json.since - days * 86_400_000) < 2_000,
      `${days}-day span is not ${days}×24h`,
    );
    const pressed = await admin
      .getByRole('button', { name: `${days} days` })
      .getAttribute('aria-pressed');
    check(pressed === 'true', `${days} days is not pressed`);
    check(json.totals.publishedVideos === 0, 'a longer window invented videos');
  }
  await admin.goto('/admin/analytics?days=7');
  await admin.getByTestId('analytics-range').getByText('30 × 24 hours').waitFor();
  const pressed = await admin.getByRole('button', { name: '30 days' }).getAttribute('aria-pressed');
  check(pressed === 'true', 'days=7 did not fall back to 30 days');
  const fail = (route: { fulfill(options: object): Promise<void> }) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'e2e', message: 'Synthetic analytics failure' } }),
    });
  await admin.route('**/api/admin/analytics*', fail);
  await admin.reload();
  await admin.getByRole('heading', { name: 'Analytics could not be loaded' }).waitFor();
  await admin.getByText('Synthetic analytics failure').waitFor();
  await admin.unroute('**/api/admin/analytics*', fail);
  await admin.getByRole('button', { name: 'Try again' }).click();
  await admin.getByText('Published videos', { exact: true }).waitFor();
  const recovered = await tileValue(admin, 'Published videos');
  check(recovered.value === '0', `retry showed ${recovered.value}`);
}

export async function videoUpload(session: Session): Promise<void> {
  const admin = session.admin;
  await uploadAndReview(admin, session.videoTitle);
  const detection = admin.getByTestId('detection').first();
  await detection.waitFor();
  check(
    (await detection.innerText()).includes('ACME Logistics'),
    'the first detection did not name ACME Logistics',
  );
  await admin.getByRole('radio', { name: /^Customers/ }).check();
  await detection.getByRole('button', { name: /^Confirm customer/ }).click();
  const dialog = admin.getByRole('dialog', { name: 'Confirm customer' });
  await dialog.getByRole('radio', { name: 'A new customer' }).check();
  await dialog.getByLabel('Customer name').fill(session.customer);
  await dialog.getByRole('button', { name: 'Confirm customer' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await dismissRemaining(admin, 'Not a customer in this physical run.');
  await admin.getByRole('radio', { name: /^Customers/ }).check();
  await admin.getByText('Ready to publish').waitFor();
  await admin.getByRole('button', { name: 'Publish to Customers' }).click();
  await admin
    .getByRole('region', { name: /^Notifications/ })
    .getByText('Published to Customers')
    .waitFor();
  session.ledger.publishedVideos += 1;

  await uploadAndReview(admin, session.anonTitle);
  await admin.getByRole('radio', { name: /^Anonymised/ }).check();
  await dismissRemaining(admin, 'The fixture mentions a partner, not a customer.');
  const ack = admin.getByRole('checkbox', { name: 'I confirm this video names no customer' });
  await ack.waitFor();
  await ack.check();
  await admin.getByRole('button', { name: 'Publish to Anonymised' }).click();
  await admin
    .getByRole('region', { name: /^Notifications/ })
    .getByText('Published to Anonymised')
    .waitFor();
  session.ledger.publishedVideos += 1;

  await admin.goto('/admin');
  await admin.getByRole('heading', { name: 'Dashboard' }).waitFor();
  const published = await dashCount(admin, 'Published');
  const failed = await dashCount(admin, 'Failed');
  const active = await dashCount(admin, 'Screenings active');
  check(
    published === session.ledger.publishedVideos,
    `dashboard published ${published}, seeded ${session.ledger.publishedVideos}`,
  );
  check(failed === 0, `dashboard failed ${failed}`);
  check(active === 0, `dashboard screenings ${active} before a share`);
}

export async function managerNav(session: Session): Promise<void> {
  const page = await openRoleContext(session, 2);
  await signIn(page, session.managerEmail);
  await page.getByRole('heading', { name: 'Library' }).waitFor({ state: 'attached' });
  const labels = await navLabels(page);
  check(
    sameList(labels, MANAGER_NAV),
    `manager nav was [${labels.join(', ')}], expected [${MANAGER_NAV.join(', ')}]`,
  );
  await page.goto('/admin');
  await page.getByRole('heading', { name: 'Page not found' }).waitFor();
  await page.goto('/knowledge');
  await page.getByRole('heading', { name: 'Page not found' }).waitFor();
  await page.goto('/customers');
  await page.getByRole('link', { name: new RegExp(session.customer) }).click();
  await page.getByRole('article').filter({ hasText: session.videoTitle }).waitFor();
  await page.goto('/anonymised');
  await page.getByRole('article').filter({ hasText: session.anonTitle }).waitFor();
}

/** `markKnown` runs immediately before the assertion that fails while E2E-1 is open. */
export async function memberRole(session: Session, markKnown: () => void): Promise<void> {
  const admin = session.admin;
  const page = await openRoleContext(session, 3);
  await signIn(page, session.memberEmail);
  const firstNav = await navLabels(page);
  check(firstNav.includes('My screenings'), `new account nav [${firstNav.join(', ')}]`);
  check(!firstNav.includes('Dashboard'), 'a new account can see admin');

  await admin.goto('/admin/access?tab=roles');
  await admin.getByRole('heading', { name: 'Access' }).waitFor();
  const form = admin
    .locator('form')
    .filter({ has: admin.getByRole('button', { name: 'Create role' }) });
  await form.getByLabel('Name').fill('Member');
  await form.getByLabel('Reason').fill('Physical test member role');
  await form.getByRole('button', { name: 'Create role' }).click();
  await admin
    .getByRole('region', { name: /^Notifications/ })
    .getByText('Member')
    .waitFor();
  const card = admin.locator('li').filter({ hasText: 'Member' }).first();
  await card.getByRole('button', { name: 'Sections' }).click();
  await card.getByRole('checkbox', { name: 'Videos', exact: true }).check();
  await card.getByLabel('Reason').fill('Videos only, no shares');
  await card.getByRole('button', { name: 'Save sections' }).click();
  await admin
    .getByRole('region', { name: /^Notifications/ })
    .getByText('Sections updated')
    .waitFor();

  await admin.goto('/admin/users');
  await admin.getByLabel('Search users').fill(session.memberEmail);
  const row = admin.getByRole('row').filter({ hasText: session.memberEmail });
  await row.waitFor();
  await row.getByRole('button', { name: /^Assign roles:/ }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Manager', exact: true }).uncheck();
  await dialog.getByRole('checkbox', { name: 'Member', exact: true }).check();
  await dialog.getByLabel('Reason').fill('Physical test member');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await admin
    .getByRole('region', { name: /^Notifications/ })
    .getByText('Roles updated')
    .waitFor();
  await row.getByText('Member', { exact: true }).waitFor();

  await page.goto('/');
  await page.getByRole('link', { name: 'Library', exact: true }).waitFor();
  const labels = await navLabels(page);
  check(
    sameList(labels, MEMBER_NAV),
    `member nav was [${labels.join(', ')}], expected [${MEMBER_NAV.join(', ')}]`,
  );

  await page.goto('/customers');
  await page.getByRole('link', { name: new RegExp(session.customer) }).click();
  await page
    .getByRole('article')
    .filter({ hasText: session.videoTitle })
    .getByRole('link', { name: new RegExp(session.videoTitle) })
    .first()
    .click();
  await page.getByRole('heading', { level: 1, name: session.videoTitle }).waitFor();
  await page.goto('/screenings');
  const heading = page.getByRole('heading', { level: 1 }).first();
  await heading.waitFor();
  markKnown();
  // A string expectation fails immediately. A locator expectation would retry until timeout
  // while the heading still says "My screenings".
  const landed = norm(await heading.innerText());
  expect(
    landed,
    'E2E-1: apps/web/src/router.tsx:18 staffPages() does not check the shares section',
  ).not.toBe('My screenings');
}

export async function sharePlaybackRevoke(session: Session): Promise<void> {
  const manager = session.manager;
  check(manager, 'manager page was not opened');
  const guest = await openRoleContext(session, 4);
  const forward = await openRoleContext(session, 5);

  await manager.goto('/customers');
  await manager.getByRole('link', { name: new RegExp(session.customer) }).click();
  const tile = manager.getByRole('article').filter({ hasText: session.videoTitle });
  await tile
    .getByRole('link', { name: new RegExp(session.videoTitle) })
    .first()
    .click();
  await manager.getByRole('heading', { level: 1, name: session.videoTitle }).waitFor();
  await manager.getByRole('button', { name: 'Add to reel' }).click();
  const tray = manager.getByRole('region', { name: 'Reel' });
  await tray.getByText('1 video in reel').waitFor();
  await tray.getByRole('link', { name: 'Create screening' }).click();
  await manager.getByLabel('Title').fill(session.screeningTitle);
  const recipients = manager.getByLabel('Add recipients');
  await recipients.fill(session.guestEmail);
  await recipients.press('Enter');
  await manager
    .getByRole('complementary', { name: 'Summary' })
    .getByRole('button', { name: 'Create screening' })
    .click();
  const dialog = manager.getByRole('dialog', { name: 'This screening names customers' });
  await dialog.waitFor();
  await dialog.getByText(session.customer).waitFor();
  const confirm = dialog.getByRole('button', { name: 'Confirm and create' });
  check(await confirm.isDisabled(), 'confirm was enabled before the acknowledgement');
  await dialog.getByRole('checkbox', { name: /allowed to show these customers/ }).check();
  await confirm.click();
  await manager.getByRole('heading', { name: 'Screening created' }).waitFor();
  const link = await manager.getByLabel('Screening link').inputValue();
  const token = link.split('/s/')[1] ?? '';
  check(/^[\w-]{20,}$/.test(token), `screening link ${link}`);
  check(!link.includes('workers.dev'), 'link points at the live site');
  session.token = token;
  session.screeningId =
    (await manager.getByRole('link', { name: 'View analytics' }).getAttribute('href'))?.split(
      '/screenings/',
    )[1] ?? '';
  session.ledger.screeningsCreated += 1;
  session.ledger.activeScreenings += 1;

  const watch = async (page: Page, email: string) => {
    await page.goto(`/s/${token}`);
    await page.getByLabel('Email address').fill(email);
    const since = Date.now();
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.getByRole('heading', { name: 'Enter your code' }).waitFor();
    const code = await readCode(page, email, since);
    await page.getByLabel('Digit 1 of 6').click();
    await page.keyboard.type(code);
    await page
      .getByRole('heading', { level: 1, name: session.videoTitle })
      .waitFor({ timeout: 20_000 });
    await page.getByRole('group', { name: /video player/i }).waitFor();
    const probe = await page.evaluate(() => {
      const video = document.createElement('video');
      const type = 'video/mp4; codecs="avc1.640016,mp4a.40.2"';
      const scope = window as Window & {
        ManagedMediaSource?: { isTypeSupported(value: string): boolean };
      };
      const mse = scope.ManagedMediaSource ?? window.MediaSource;
      return { canPlayType: video.canPlayType(type), mse: mse ? mse.isTypeSupported(type) : false };
    });
    check(
      probe.canPlayType === 'probably' || probe.canPlayType === 'maybe',
      `codec ${probe.canPlayType}`,
    );
    const ask = page.getByRole('region', { name: 'Share how you watch?' });
    await ask.getByRole('button', { name: 'Allow', exact: true }).click();
    await ask.waitFor({ state: 'hidden' });
    const play = page.getByRole('button', { name: 'Play', exact: true });
    await play.waitFor({ timeout: 25_000 });
    const reported = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        request.url().includes('/events') &&
        (request.postData() ?? '').includes('"play"'),
      { timeout: 20_000 },
    );
    await play.click();
    await reported;
    session.ledger.playsClicked += 1;
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
  };

  await watch(guest, session.guestEmail);
  await guest.getByTestId('watermark').getByText(session.guestEmail).waitFor();
  session.ledger.viewers += 1;
  await watch(forward, session.forwardEmail);
  await forward.getByText(`Watching as ${session.forwardEmail}`).waitFor();
  session.ledger.viewers += 1;
  session.ledger.forwards += 1;

  await manager.goto(`/screenings/${session.screeningId}`);
  const kpi = (label: string) => manager.getByTestId(`kpi-${label}`).locator('dd');
  const deadline = Date.now() + 30_000;
  let viewers = '';
  while (Date.now() < deadline) {
    viewers = norm(await kpi('Viewers').innerText());
    if (viewers === '2') break;
    await manager.reload();
    await sleep(1000);
  }
  const plays = norm(await kpi('Plays').innerText());
  const forwards = norm(await kpi('Forwards').innerText());
  const opens = norm(await kpi('Opens').innerText());
  const watchTime = norm(await kpi('Watch time').innerText());
  check(viewers === '2', `screening viewers ${viewers}`);
  check(
    plays === String(session.ledger.playsClicked),
    `screening plays ${plays}, clicks ${session.ledger.playsClicked}`,
  );
  check(forwards === '1', `screening forwards ${forwards}`);
  check(/^\d[\d,]*$/.test(opens), `opens unit ${opens}`);
  check(/^\d+ s$|^\d+ min$|^\d+ h \d{2} min$/.test(watchTime), `watch time unit ${watchTime}`);
  const table = manager.getByRole('table', { name: 'Viewers' });
  await table
    .getByRole('row')
    .filter({ hasText: session.guestEmail })
    .getByText('Invited')
    .waitFor();
  const forwardRow = await table
    .getByRole('row')
    .filter({ hasText: session.forwardEmail })
    .innerText();
  check(forwardRow.includes('Forwarded'), forwardRow);
  check(forwardRow.includes('buyer.example.invalid'), forwardRow);

  const admin = session.admin;
  await admin.goto('/admin/screenings');
  const screeningRow = admin.getByRole('row').filter({ hasText: session.screeningTitle });
  await screeningRow
    .getByRole('button', { name: `Revoke screening ${session.screeningTitle}` })
    .click();
  await admin
    .getByRole('dialog', { name: 'Revoke this screening?' })
    .getByRole('button', { name: 'Revoke screening' })
    .click();
  await admin.getByRole('tab', { name: 'Revoked' }).click();
  const revoked = admin.getByRole('row').filter({ hasText: session.screeningTitle });
  await revoked.waitFor();
  check((await revoked.innerText()).toLowerCase().includes('revoked'), await revoked.innerText());
  session.ledger.activeScreenings = 0;

  await guest.reload();
  await guest
    .getByRole('heading', { name: 'This screening has ended' })
    .waitFor({ timeout: 20_000 });
  check((await guest.locator('video').count()) === 0, 'ended page still has a video element');
}

export async function analyticsSeeded(session: Session): Promise<void> {
  const admin = session.admin;
  const json = await captureAnalytics(admin, 30);
  await expectTiles(admin, json);
  const range = norm(await admin.getByTestId('analytics-range').innerText());
  check(range.includes('30 × 24 hours, UTC'), range);
  check(
    range.includes(norm(formatUtc(json.since))) && range.includes(norm(formatUtc(json.now))),
    range,
  );
  check(
    json.totals.publishedVideos === session.ledger.publishedVideos,
    `published ${json.totals.publishedVideos}`,
  );
  check(
    json.totals.screeningsCreated === session.ledger.screeningsCreated,
    `created ${json.totals.screeningsCreated}`,
  );
  check(json.totals.activeScreenings === 0, `active ${json.totals.activeScreenings} after revoke`);
  check(json.totals.viewers === session.ledger.viewers, `viewers ${json.totals.viewers}`);
  check(json.totals.forwards === session.ledger.forwards, `forwards ${json.totals.forwards}`);
  check(
    json.totals.plays === session.ledger.playsClicked,
    `plays ${json.totals.plays} vs clicks ${session.ledger.playsClicked}`,
  );
  check(
    json.totals.opens >= session.ledger.viewers,
    `opens ${json.totals.opens} is below viewer count`,
  );
  const played = admin.getByRole('region', { name: 'Most played videos' });
  await played.getByText(session.videoTitle).waitFor();
  await played
    .getByText(`${json.totals.plays === 1 ? '1 play' : `${json.totals.plays} plays`}`)
    .waitFor();
  const shared = admin.getByRole('region', { name: 'Most shared videos' });
  await shared.getByText(session.videoTitle).waitFor();
  await shared.getByText('1 screening').waitFor();
  await admin.getByRole('region', { name: 'Top sharers' }).getByText('1 screening').waitFor();
  const forwards = admin.getByRole('region', { name: 'Recent forwards' });
  await forwards.getByText('buyer.example.invalid').waitFor();
  await forwards.getByText(session.screeningTitle).waitFor();
  for (const days of [90, 365]) {
    const wider = await captureAnalytics(admin, days);
    check(wider.totals.plays === json.totals.plays, `${days}d plays ${wider.totals.plays}`);
    check(wider.totals.opens === json.totals.opens, `${days}d opens ${wider.totals.opens}`);
    check(wider.totals.publishedVideos === json.totals.publishedVideos, `${days}d videos changed`);
    const pressed = await admin
      .getByRole('button', { name: `${days} days` })
      .getAttribute('aria-pressed');
    check(pressed === 'true', `${days} not pressed`);
  }
  session.analytics = json;
}

export async function knowledge(session: Session): Promise<void> {
  const admin = session.admin;
  const docxName = `facts-${session.tag}.docx`;
  const pdfName = `brief-${session.tag}.pdf`;
  const pptxName = `deck-${session.tag}.pptx`;
  const pngName = `scan-${session.tag}.png`;
  const scanName = `pages-${session.tag}.pdf`;
  const failItems = (route: { abort(): Promise<void> }) => route.abort();
  await admin.route('**/api/admin/knowledge/items', failItems);
  await admin.goto('/knowledge');
  await admin.getByText('Could not load').waitFor();
  await admin.unroute('**/api/admin/knowledge/items', failItems);
  await admin.reload();
  await admin.getByText('No items').waitFor();

  await setKnowledgeFields(admin, {
    title: `Company fact ${session.tag}`,
    kind: 'company_fact',
    label: 'sales_knowledge',
    confidentiality: 'named_client',
    region: 'Europe',
    client: 'Northwind',
    sector: 'Logistics',
    year: '2026',
  });
  await admin.locator('#knowledge-file').setInputFiles({
    name: docxName,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: await officeZip('docx', `${session.phrase} docx`),
  });
  await waitJob(admin, docxName, false);
  await admin.getByRole('link', { name: `Company fact ${session.tag}` }).waitFor();

  await admin.locator('#knowledge-title').fill(`Proposal pdf ${session.tag}`);
  await admin.locator('#knowledge-kind').selectOption('proposal');
  await admin.locator('#knowledge-file').setInputFiles({
    name: pdfName,
    mimeType: 'application/pdf',
    buffer: pdfText(`${session.phrase} pdf`),
  });
  await waitJob(admin, pdfName, false);
  await admin.locator('#knowledge-title').fill(`Deck ${session.tag}`);
  await admin.locator('#knowledge-file').setInputFiles({
    name: pptxName,
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    buffer: await officeZip('pptx', `${session.phrase} pptx`),
  });
  await waitJob(admin, pptxName, false);

  await admin.locator('#knowledge-title').fill(`Scan image ${session.tag}`);
  await admin.locator('#knowledge-kind').selectOption('success_story');
  await admin.locator('#knowledge-file').setInputFiles({
    name: pngName,
    mimeType: 'image/png',
    buffer: await phrasePng(admin, `${session.phrase} image`),
  });
  const imageCard = await waitJob(admin, pngName, true);
  await imageCard.getByText(/Confidence \d+/).waitFor();
  await imageCard.getByLabel('Text').fill(`${session.phrase} image`);
  await imageCard.getByRole('button', { name: 'Save' }).click();
  await imageCard.getByText('Uploaded').waitFor({ timeout: 30_000 });

  await admin.locator('#knowledge-title').fill(`Scan pdf ${session.tag}`);
  await admin.locator('#knowledge-file').setInputFiles({
    name: scanName,
    mimeType: 'application/pdf',
    buffer: scannedPdf(session.tag),
  });
  const scanCard = await waitJob(admin, scanName, true);
  await scanCard.getByText(/Confidence \d+/).waitFor();
  await scanCard.getByLabel('Text').fill(`${session.phrase} pages`);
  await scanCard.getByRole('button', { name: 'Save' }).click();
  await scanCard.getByText('Uploaded').waitFor({ timeout: 30_000 });

  await admin.locator('#knowledge-q').fill(`${session.phrase} docx`);
  await admin.locator('#filter-kind').selectOption('company_fact');
  await admin.locator('#filter-region').fill('Europe');
  await admin.locator('#filter-year').fill('2026');
  await admin.getByRole('button', { name: 'Search' }).click();
  await admin.getByRole('link', { name: `Company fact ${session.tag}` }).waitFor();
  await admin.getByText(`${session.phrase} docx`).waitFor();

  await admin.getByRole('button', { name: 'Clear' }).click();
  await admin.getByRole('link', { name: `Company fact ${session.tag}` }).click();
  await admin.waitForURL(/\/knowledge\/[^/]+$/);
  const field = async (label: string) =>
    norm(
      await admin
        .locator('dt')
        .filter({ hasText: new RegExp(`^${label}$`) })
        .locator('xpath=following-sibling::dd[1]')
        .innerText(),
    );
  check((await field('Kind')) === 'company fact', await field('Kind'));
  check((await field('Label')) === 'sales knowledge', await field('Label'));
  check((await field('Confidentiality')) === 'named client', await field('Confidentiality'));
  check((await field('Region')) === 'Europe', await field('Region'));
  check((await field('Client')) === 'Northwind', await field('Client'));
  check((await field('Sector')) === 'Logistics', await field('Sector'));
  check((await field('Year')) === '2026', await field('Year'));
  await admin.getByText(`${session.phrase} docx`).waitFor();
  await admin.getByRole('button', { name: 'Delete' }).click();
  await admin
    .getByRole('dialog', { name: 'Delete' })
    .getByRole('button', { name: 'Delete this item' })
    .click();
  await admin.getByRole('heading', { name: 'Knowledge' }).waitFor();
  await admin
    .getByRole('link', { name: `Company fact ${session.tag}` })
    .waitFor({ state: 'detached' });

  await admin.locator('#knowledge-q').fill(`zzznomatch${session.tag}`);
  await admin.locator('#filter-kind').selectOption('');
  await admin.locator('#filter-region').fill('');
  await admin.locator('#filter-year').fill('');
  await admin.getByRole('button', { name: 'Search' }).click();
  await admin.getByText('No results').waitFor();
  const failSearch = (route: { abort(): Promise<void> }) => route.abort();
  await admin.route('**/api/admin/knowledge/search*', failSearch);
  await admin.locator('#knowledge-q').fill(`zzznomatch${session.tag}x`);
  await admin.getByRole('button', { name: 'Search' }).click();
  await admin.getByText('Could not search').waitFor();
  await admin.unroute('**/api/admin/knowledge/search*', failSearch);
}

/** `markKnown` runs immediately before the assertions that fail while E2E-2 is open. */
export async function bidPipeline(session: Session, markKnown: () => void): Promise<void> {
  const admin = session.admin;
  await admin.getByRole('link', { name: 'Bid Pipeline', exact: true }).click();
  await admin.getByRole('heading', { level: 1, name: 'Bid Pipeline' }).waitFor();
  const text = norm(await admin.locator('main').innerText());
  markKnown();
  expect(text, 'E2E-2: apps/web/src/routes/bids.tsx:5 renders only the heading').toMatch(
    /company fact/i,
  );
  expect(text, 'E2E-2: no generator on /bids').toMatch(/generat/i);
  expect(text, 'E2E-2: no send confirmation on /bids').toMatch(/\bsend\b/i);
}

export async function adminSettings(session: Session): Promise<void> {
  const admin = session.admin;
  const tabs: [string, string][] = [
    ['Service lines', 'service line'],
    ['Offers', 'offer'],
    ['Use cases', 'use case'],
    ['Customers', 'customer'],
    ['Not a customer', 'not a customer'],
    ['Screening rooms', 'room'],
    ['Integrations', 'connection'],
    ['Privacy and security', 'cookie'],
    ['AI provider', 'AI'],
  ];
  await admin.goto('/admin/settings');
  await admin.getByRole('heading', { name: 'Settings' }).waitFor();
  for (const [tab, needle] of tabs) {
    await admin.getByRole('tab', { name: tab, exact: true }).click();
    await admin.locator('main').getByText(new RegExp(needle, 'i')).first().waitFor();
  }
  await admin.getByRole('tab', { name: 'Privacy and security', exact: true }).click();
  for (const part of [
    'Cookies',
    'Video access',
    'Staff access',
    'Email checks',
    'Retention',
    'Consent records',
    'Audit log',
  ]) {
    await admin.getByRole('tab', { name: part, exact: true }).click();
  }
  await admin.getByRole('tab', { name: 'Retention', exact: true }).click();
  await admin
    .getByText(/24 months|retention/i)
    .first()
    .waitFor();
}

export async function privacyErase(session: Session): Promise<void> {
  const admin = session.admin;
  const before = session.analytics?.totals;
  check(before, 'no analytics snapshot from before the erase');
  await admin.goto('/admin/privacy');
  await admin.getByLabel('Email address').fill(session.managerEmail);
  await admin.getByRole('button', { name: 'Erase data' }).click();
  const staffDialog = admin.getByRole('dialog');
  await staffDialog.getByLabel('Type the address again to confirm').fill(session.managerEmail);
  await staffDialog.getByRole('button', { name: 'Erase data' }).click();
  await staffDialog.getByText(/Staff accounts are managed in Users/i).waitFor();
  await staffDialog.getByRole('button', { name: 'Keep data' }).click();

  await admin.getByLabel('Email address').fill(session.forwardEmail);
  const downloadPromise = admin.waitForEvent('download');
  await admin.getByRole('button', { name: 'Export data' }).click();
  const download = await downloadPromise;
  const file = await download.path();
  check(file, 'export download had no file');
  const body = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  check(
    JSON.stringify(body).includes(session.forwardEmail) || JSON.stringify(body).length > 2,
    'export was empty',
  );

  await admin.getByRole('button', { name: 'Erase data' }).click();
  const dialog = admin.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Erase data' });
  check(await confirm.isDisabled(), 'erase was enabled before the address was retyped');
  await dialog
    .getByLabel('Type the address again to confirm')
    .fill('not-the-address@example.invalid');
  check(await confirm.isDisabled(), 'erase enabled for a different address');
  await dialog.getByLabel('Type the address again to confirm').fill(session.forwardEmail);
  await confirm.click();
  await admin.getByText(/Data erased for/i).waitFor();

  const json = await captureAnalytics(admin, 30);
  await expectTiles(admin, json);
  check(
    json.totals.plays < before.plays,
    `plays did not fall (${before.plays} -> ${json.totals.plays})`,
  );
  check(
    json.totals.opens < before.opens,
    `opens did not fall (${before.opens} -> ${json.totals.opens})`,
  );
  check(
    json.totals.viewers === before.viewers,
    `viewer rows changed ${before.viewers} -> ${json.totals.viewers}`,
  );
  const forwardsText = await admin.getByRole('region', { name: 'Recent forwards' }).innerText();
  check(forwardsText.toLowerCase().includes('erased'), forwardsText);
  const manager = session.manager;
  check(manager, 'manager page was not opened');
  await manager.goto(`/screenings/${session.screeningId}`);
  const plays = norm(await manager.getByTestId('kpi-Plays').locator('dd').innerText());
  check(
    plays === String(session.ledger.playsClicked),
    `screening plays changed to ${plays} after erase`,
  );
}

export async function themes(session: Session): Promise<void> {
  const admin = session.admin;
  await admin.goto('/');
  await admin.getByRole('button', { name: 'Theme' }).click();
  await admin.getByRole('menuitemradio', { name: 'Light' }).click();
  check(
    (await admin.evaluate(() => document.documentElement.classList.contains('dark'))) === false,
    'light left dark on',
  );
  check(
    (await admin.evaluate(() => localStorage.getItem('vision-theme'))) === 'light',
    'theme was not stored as light',
  );
  await admin.getByRole('button', { name: 'Theme' }).click();
  await admin.getByRole('menuitemradio', { name: 'Dark' }).click();
  check(
    (await admin.evaluate(() => document.documentElement.classList.contains('dark'))) === true,
    'dark class missing',
  );
  await admin.goto('/knowledge');
  check(
    (await admin.evaluate(() => document.documentElement.classList.contains('dark'))) === true,
    'dark theme did not survive navigation',
  );
  await admin.getByRole('button', { name: 'Theme' }).click();
  await admin.getByRole('menuitemradio', { name: 'System' }).click();
  check(
    (await admin.evaluate(() => localStorage.getItem('vision-theme'))) === 'system',
    'theme was not stored as system',
  );
}

export async function signOutRoles(session: Session): Promise<void> {
  const manager = session.manager;
  const member = session.member;
  check(manager && member, 'manager and member must both be signed in');
  await manager.goto('/');
  await signOut(manager);
  await manager.goto('/');
  await manager.getByRole('heading', { name: 'Sign in to Vision' }).waitFor();
  await member.goto('/');
  await signOut(member);
}
