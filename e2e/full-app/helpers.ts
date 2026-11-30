/**
 * Shared pieces for the headed full-app pass.
 * The bootstrap admin is the harness address admin@mantu.com. Every other person is @example.invalid.
 * Requests to anything other than localhost are aborted.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from '@playwright/test';

const require = createRequire(import.meta.url);

interface ZipFile {
  file(path: string, content: string): void;
  generateAsync(options: { type: 'nodebuffer' }): Promise<Buffer>;
}

const JSZip = require('jszip') as new () => ZipFile;

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const FIXTURE = join(root, 'services/media/tests/fixtures/sample.mp4');

export const ADMIN_EMAIL = 'admin@mantu.com';

export const ADMIN_NAV = [
  'Library',
  'Customers',
  'Anonymised',
  'Search',
  'My screenings',
  'Bid Pipeline',
  'Landing page studio',
  'Company facts',
  'Knowledge',
  'Dashboard',
  'Upload',
  'Review queue',
  'Videos',
  'All screenings',
  'Analytics',
  'Users',
  'Settings',
  'Audit log',
  'Privacy',
  'Access',
];
export const MANAGER_NAV = ['Library', 'Customers', 'Anonymised', 'Search', 'My screenings'];
export const MEMBER_NAV = ['Library', 'Customers', 'Anonymised', 'Search'];

export interface AnalyticsTotals {
  publishedVideos: number;
  activeScreenings: number;
  screeningsCreated: number;
  viewers: number;
  opens: number;
  plays: number;
  watchedMs: number;
  forwards: number;
}

export interface AnalyticsResponse {
  days: number;
  since: number;
  now: number;
  totals: AnalyticsTotals;
}

export interface Ledger {
  publishedVideos: number;
  screeningsCreated: number;
  activeScreenings: number;
  viewers: number;
  forwards: number;
  playsClicked: number;
}

export interface Session {
  browser: Browser;
  baseURL: string;
  tag: string;
  phrase: string;
  customer: string;
  videoTitle: string;
  anonTitle: string;
  screeningTitle: string;
  managerEmail: string;
  memberEmail: string;
  guestEmail: string;
  forwardEmail: string;
  admin: Page;
  adminContext: BrowserContext;
  manager: Page | null;
  managerContext: BrowserContext | null;
  member: Page | null;
  memberContext: BrowserContext | null;
  guest: Page | null;
  guestContext: BrowserContext | null;
  forward: Page | null;
  forwardContext: BrowserContext | null;
  screeningId: string;
  token: string;
  ledger: Ledger;
  analytics: AnalyticsResponse | null;
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function norm(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function formatWatchTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours} h ${String(minutes).padStart(2, '0')} min` : `${minutes} min`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('en-GB').format(n);
}

export function formatUtc(ms: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
  }).format(ms);
}

async function blockExternal(context: BrowserContext): Promise<void> {
  await context.route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') return route.abort();
    return route.continue();
  });
}

async function openContext(
  browser: Browser,
  baseURL: string,
  octet: number,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'CF-Connecting-IP': `10.250.${octet}.10` },
  });
  await blockExternal(context);
  return context;
}

export async function openSession(browser: Browser, baseURL: string): Promise<Session> {
  check(
    baseURL.startsWith('https://localhost:') || baseURL.startsWith('https://127.0.0.1:'),
    `refusing non-local base ${baseURL}`,
  );
  const tag = Math.random().toString(16).slice(2, 8);
  const adminContext = await openContext(browser, baseURL, 1);
  const admin = await adminContext.newPage();
  admin.setDefaultTimeout(20_000);
  return {
    browser,
    baseURL,
    tag,
    phrase: `Northwind keeps the regional proposal ${tag}`,
    customer: `E2E Customer ${tag}`,
    videoTitle: `Physical customer ${tag}`,
    anonTitle: `Physical anonymised ${tag}`,
    screeningTitle: `Physical screening ${tag}`,
    managerEmail: `manager.${tag}@example.invalid`,
    memberEmail: `member.${tag}@example.invalid`,
    guestEmail: `guest.${tag}@buyer.example.invalid`,
    forwardEmail: `forward.${tag}@buyer.example.invalid`,
    admin,
    adminContext,
    manager: null,
    managerContext: null,
    member: null,
    memberContext: null,
    guest: null,
    guestContext: null,
    forward: null,
    forwardContext: null,
    screeningId: '',
    token: '',
    ledger: {
      publishedVideos: 0,
      screeningsCreated: 0,
      activeScreenings: 0,
      viewers: 0,
      forwards: 0,
      playsClicked: 0,
    },
    analytics: null,
  };
}

export async function closeSession(session: Session): Promise<void> {
  const contexts = [
    session.forwardContext,
    session.guestContext,
    session.memberContext,
    session.managerContext,
    session.adminContext,
  ];
  for (const context of contexts) {
    if (context) await context.close().catch(() => undefined);
  }
}

export async function readCode(page: Page, email: string, since: number): Promise<string> {
  const deadline = Date.now() + 20_000;
  let last = '';
  while (Date.now() < deadline) {
    const res = await page.request.get(
      `/api/dev/outbox?to=${encodeURIComponent(email)}&since=${since}`,
    );
    if (res.ok()) {
      const messages = (await res.json()) as { text: string }[];
      const mail = messages.find((item) => /^(\d{6})$/m.test(item.text));
      const code = mail ? /^(\d{6})$/m.exec(mail.text)?.[1] : undefined;
      if (code) return code;
      last = `${messages.length} messages`;
    } else last = `HTTP ${res.status()}`;
    await sleep(250);
  }
  throw new Error(`no sign-in code for ${email} (${last})`);
}

export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByRole('heading', { name: 'Sign in to Vision' }).waitFor();
  await page.getByLabel('Work email').fill(email);
  const since = Date.now();
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByRole('heading', { name: 'Check your email' }).waitFor();
  const code = await readCode(page, email, since);
  await page.getByLabel('Digit 1 of 6').click();
  await page.keyboard.type(code);
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 20_000 });
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Sign in to Vision' }).waitFor();
}

export async function navLabels(page: Page): Promise<string[]> {
  const links = page.getByRole('navigation', { name: 'Primary' }).getByRole('link');
  const count = await links.count();
  const labels: string[] = [];
  for (let i = 0; i < count; i += 1) labels.push((await links.nth(i).innerText()).trim());
  return labels;
}

export function sameList(actual: string[], expected: string[]): boolean {
  return actual.length === expected.length && expected.every((item, i) => actual[i] === item);
}

export async function tileValue(
  page: Page,
  label: string,
): Promise<{ value: string; caption: string }> {
  const card = page.locator('div.rounded-3xl').filter({ hasText: label }).first();
  await card.waitFor();
  return {
    value: norm(await card.locator('span.text-4xl').innerText()),
    caption: norm(await card.locator('span.text-xs').innerText()),
  };
}

export async function dashCount(page: Page, label: string): Promise<number> {
  const figure = page
    .getByRole('region', { name: 'Totals' })
    .getByRole('link', { name: new RegExp(label) })
    .locator('.tabular-nums');
  await figure.waitFor();
  return Number((await figure.innerText()).replaceAll(',', ''));
}

export async function dismissRemaining(page: Page, reason: string): Promise<void> {
  const pending = page.locator('[data-testid=detection][data-status=pending]');
  let guard = 0;
  while ((await pending.count()) > 0 && guard < 12) {
    guard += 1;
    await pending
      .first()
      .getByRole('button', { name: /^Dismiss/ })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Dismiss detection' });
    await dialog.getByLabel('Reason').fill(reason);
    await dialog.getByRole('button', { name: 'Dismiss detection' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
}

export async function uploadAndReview(page: Page, title: string): Promise<void> {
  await page.goto('/admin/upload');
  await page.locator('input[type=file]').setInputFiles({
    name: `${title}.mp4`,
    mimeType: 'video/mp4',
    buffer: readFileSync(FIXTURE),
  });
  const card = page.getByRole('listitem').filter({ hasText: `${title}.mp4` });
  await card.getByText('Uploaded', { exact: true }).waitFor({ timeout: 60_000 });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await card.getByRole('link', { name: 'Review', exact: true }).count()) break;
    const status = await card.innerText();
    if (/failed/i.test(status)) throw new Error(`pipeline failed for ${title}: ${status}`);
    await sleep(1000);
  }
  const review = card.getByRole('link', { name: 'Review', exact: true });
  await review.waitFor({ timeout: 5_000 });
  await review.click();
  await page.getByRole('heading', { level: 1, name: title }).waitFor();
}

function pdfBytes(objects: string[]): Buffer {
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const xrefAt = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    const offset = offsets[index];
    if (offset === undefined) throw new Error('pdf offset missing');
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  return Buffer.from(
    `${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`,
  );
}

export function pdfText(text: string): Buffer {
  const safe = text.replace(/[()\\]/g, '\\$&');
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET\n`;
  return pdfBytes([
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ]);
}

export function scannedPdf(mark: string): Buffer {
  const stream = `% ${mark}\n`;
  return pdfBytes([
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n',
    '2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<<>>>>endobj\n',
    `4 0 obj<</Length ${Buffer.byteLength(stream)}>>stream\n${stream}endstream\nendobj\n`,
  ]);
}

function xml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function officeZip(kind: 'docx' | 'pptx', text: string): Promise<Buffer> {
  const zip = new JSZip();
  if (kind === 'docx') {
    zip.file(
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    zip.file(
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    );
    zip.file(
      'word/document.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${xml(text)}</w:t></w:r></w:p></w:body></w:document>`,
    );
  } else {
    zip.file(
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
    );
    zip.file(
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/slides/slide1.xml"/></Relationships>',
    );
    zip.file(
      'ppt/slides/slide1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${xml(text)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    );
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

export async function phrasePng(page: Page, phrase: string): Promise<Buffer> {
  const bytes = await page.evaluate(async (line) => {
    await document.fonts.load('64px Inter');
    const canvas = document.createElement('canvas');
    canvas.width = 1400;
    canvas.height = 320;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.font = '64px Inter';
    ctx.fillText(line, 40, 110);
    ctx.fillText(line, 40, 200);
    const url = canvas.toDataURL('image/png');
    const binary = atob(url.slice(url.indexOf(',') + 1));
    const out = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
    return Array.from(out);
  }, phrase);
  return Buffer.from(bytes);
}

export async function setKnowledgeFields(
  page: Page,
  fields: {
    title: string;
    kind: string;
    label: string;
    confidentiality: string;
    region: string;
    client: string;
    sector: string;
    year: string;
  },
): Promise<void> {
  await page.locator('#knowledge-title').fill(fields.title);
  await page.locator('#knowledge-kind').selectOption(fields.kind);
  await page.locator('#knowledge-label').selectOption(fields.label);
  await page.locator('#knowledge-confidentiality').selectOption(fields.confidentiality);
  await page.locator('#knowledge-region').fill(fields.region);
  await page.locator('#knowledge-client').fill(fields.client);
  await page.locator('#knowledge-sector').fill(fields.sector);
  await page.locator('#knowledge-year').fill(fields.year);
}

export async function waitJob(page: Page, filename: string, review: boolean) {
  const card = page.getByRole('listitem').filter({ hasText: filename });
  const deadline = Date.now() + (review ? 180_000 : 40_000);
  while (Date.now() < deadline) {
    const text = await card.innerText().catch(() => '');
    if (review && (await card.getByLabel('Text').count())) return card;
    if (!review && /Uploaded|already here/.test(text)) return card;
    if (!review && (await card.getByLabel('Text').count())) {
      throw new Error(`${filename} asked for an OCR review; a text layer was expected`);
    }
    if (/That file|Could not|empty|not supported|could not be read/i.test(text)) {
      throw new Error(`${filename}: ${text}`);
    }
    await sleep(500);
  }
  throw new Error(
    `${filename} did not finish: ${await card.innerText().catch(() => 'missing card')}`,
  );
}

export async function captureAnalytics(page: Page, days: number): Promise<AnalyticsResponse> {
  const responsePromise = page.waitForResponse(
    (response) => {
      if (!response.url().includes('/api/admin/analytics') || !response.ok()) return false;
      return new URL(response.url()).searchParams.get('days') === String(days);
    },
    { timeout: 20_000 },
  );
  if (days === 30) await page.goto('/admin/analytics');
  else await page.getByRole('button', { name: `${days} days`, exact: true }).click();
  const response = await responsePromise;
  const json = (await response.json()) as AnalyticsResponse;
  await page.getByTestId('analytics-range').getByText(`${days} × 24 hours`).waitFor();
  await page
    .getByTestId('analytics-pending')
    .waitFor({ state: 'hidden', timeout: 10_000 })
    .catch(() => undefined);
  return json;
}

export async function readTiles(
  page: Page,
): Promise<Record<string, { value: string; caption: string }>> {
  const labels = [
    'Published videos',
    'Active screenings',
    'Screenings created',
    'New viewers',
    'Opens',
    'Plays',
    'Watch time',
    'New forwards',
  ];
  const out: Record<string, { value: string; caption: string }> = {};
  for (const label of labels) out[label] = await tileValue(page, label);
  return out;
}

export async function expectTiles(page: Page, json: AnalyticsResponse): Promise<void> {
  const tiles = await readTiles(page);
  const expected: Record<string, [string, string]> = {
    'Published videos': [formatNumber(json.totals.publishedVideos), 'As of'],
    'Active screenings': [formatNumber(json.totals.activeScreenings), 'As of'],
    'Screenings created': [formatNumber(json.totals.screeningsCreated), 'In this window'],
    'New viewers': [formatNumber(json.totals.viewers), 'First verified'],
    Opens: [formatNumber(json.totals.opens), 'In this window'],
    Plays: [formatNumber(json.totals.plays), 'In this window'],
    'Watch time': [formatWatchTime(json.totals.watchedMs), 'In this window'],
    'New forwards': [formatNumber(json.totals.forwards), 'First verified'],
  };
  for (const [label, pair] of Object.entries(expected)) {
    const value = pair[0];
    const caption = pair[1];
    const tile = tiles[label];
    check(tile, `missing tile ${label}`);
    check(value !== undefined && caption !== undefined, `missing expected ${label}`);
    check(tile.value === value, `${label} shows ${tile.value}, API ${value}`);
    check(
      tile.caption.includes(caption),
      `${label} caption "${tile.caption}" should include "${caption}"`,
    );
  }
}

export async function openRoleContext(session: Session, octet: number): Promise<Page> {
  const context = await openContext(session.browser, session.baseURL, octet);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  if (octet === 2) {
    session.managerContext = context;
    session.manager = page;
  } else if (octet === 3) {
    session.memberContext = context;
    session.member = page;
  } else if (octet === 4) {
    session.guestContext = context;
    session.guest = page;
  } else {
    session.forwardContext = context;
    session.forward = page;
  }
  return page;
}
