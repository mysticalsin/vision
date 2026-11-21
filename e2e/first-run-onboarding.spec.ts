import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, expect, signInThroughUi, test, uniqueEmail } from './fixtures';
import { expectNoSeriousViolations, expectTheme } from './helpers/a11y';

const SHOT_DIR = path.join('test-results', 'first-run');
mkdirSync(SHOT_DIR, { recursive: true });

const SENTENCE =
  'A teammate signs in with an email code once their email domain is allowed in Settings, Privacy and security, Staff access.';

const SCREENS = [
  { scheme: 'light', width: 1440, height: 900 },
  { scheme: 'light', width: 390, height: 844 },
  { scheme: 'dark', width: 1440, height: 900 },
  { scheme: 'dark', width: 390, height: 844 },
] as const;

function shot(name: string, scheme: string, width: number) {
  const phase = process.env['FIRST_RUN_PHASE'] === 'before' ? 'before' : 'after';
  return path.join(SHOT_DIR, `${phase}-${name}-${scheme}-${width}.png`);
}

async function visibleRole(page: Page, email: string): Promise<string> {
  const row = page.getByRole('row').filter({ hasText: email });
  const card = page.getByRole('listitem').filter({ hasText: email });
  await expect(row.or(card)).toBeVisible();
  if (await row.isVisible()) return (await row.getByRole('cell').first().innerText()).trim();
  return (await card.locator('p').nth(2).innerText()).trim();
}

async function menuRole(page: Page): Promise<string> {
  await page.getByRole('button', { name: /Account menu/ }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  return ((await menu.locator('span').nth(2).textContent()) ?? '').trim();
}

for (const { scheme, width, height } of SCREENS) {
  test.describe(`first run ${scheme} ${width}`, () => {
    test.use({
      colorScheme: scheme,
      viewport: { width, height },
    });

    test.describe('admin', () => {
      test.use({ storageState: ADMIN_STATE });

      test('an empty library with a queued video says it is waiting for review', async ({
        page,
      }) => {
        await page.route('**/api/library**', (route) =>
          route.fulfill({ json: { items: [], nextCursor: null } }),
        );
        await page.route('**/api/admin/review-queue', (route) =>
          route.fulfill({
            json: {
              items: [
                {
                  videoId: '01JWAIT0000000000000000001',
                  versionId: '01JWAIT0000000000000000002',
                  versionNumber: 1,
                  title: 'Queued story',
                  posterUrl: null,
                  uploadedAt: 1_700_000_000_000,
                  uploadedBy: null,
                  isNewVersion: false,
                  detections: { pending: 0, total: 0 },
                },
              ],
            },
          }),
        );
        await page.route('**/api/admin/videos**', (route) => {
          const url = new URL(route.request().url());
          if (
            url.searchParams.get('versionStatus') === 'processing' ||
            url.searchParams.get('status') === 'needs_review'
          ) {
            return route.fulfill({ json: { items: [], nextCursor: null } });
          }
          return route.continue();
        });

        await page.goto('/');
        await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();
        await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
        await page.screenshot({ path: shot('o42-library', scheme, width) });
        await expect(page.getByRole('heading', { name: 'Waiting for review' })).toBeVisible();
        await expect(
          page.getByText(
            'A video is waiting for review. It appears in the library once it is published.',
          ),
        ).toBeVisible();
        const review = page.getByRole('main').getByRole('link', { name: 'Review queue' });
        await expect(review).toHaveAttribute('href', '/admin/review');
        await expect(page.getByRole('link', { name: 'Upload a video' })).toHaveCount(0);
        await expect(page.getByText('Queued story')).toHaveCount(0);
        await expectTheme(page, scheme);
        await expectNoSeriousViolations(page);
        await review.click();
        await expect(page).toHaveURL('/admin/review');
        await expect(page.getByRole('heading', { level: 1, name: 'Review queue' })).toBeVisible();
      });

      test('a users list with only the caller explains how a teammate signs in', async ({
        page,
      }) => {
        const me = (await (await page.request.get('/api/me')).json()) as {
          user: { id: string; email: string; name: string };
        };
        await page.route('**/api/admin/users**', (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          return route.fulfill({
            json: {
              items: [
                {
                  id: me.user.id,
                  email: me.user.email,
                  name: me.user.name,
                  role: 'admin',
                  roles: [{ id: 'role_admin', name: 'Admin' }],
                  createdAt: 1_700_000_000_000,
                  lastLoginAt: 1_700_000_000_000,
                  disabledAt: null,
                },
              ],
              nextCursor: null,
            },
          });
        });
        await page.goto('/admin/users');
        await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
        await page.screenshot({ path: shot('o43-users', scheme, width) });
        await expect(page.getByRole('main')).toContainText(SENTENCE);
        const staff = page.getByRole('link', {
          name: 'Settings, Privacy and security, Staff access',
        });
        await expect(staff).toHaveAttribute(
          'href',
          '/admin/settings?tab=privacy&part=staff-access',
        );
        await expectTheme(page, scheme);
        await expectNoSeriousViolations(page);
        await staff.click();
        await expect(page).toHaveURL('/admin/settings?tab=privacy&part=staff-access');
        await expect(page.getByRole('tab', { name: 'Staff access' })).toHaveAttribute(
          'aria-selected',
          'true',
        );
      });
    });

    test.describe('role label', () => {
      test.use({ storageState: ADMIN_STATE });

      test('the account menu uses the same role label as the Users row', async ({
        page,
        browser,
        baseURL,
      }) => {
        const email = uniqueEmail('new');
        const octet = () => 1 + Math.floor(Math.random() * 253);
        const memberContext = await browser.newContext({
          storageState: { cookies: [], origins: [] },
          ignoreHTTPSErrors: true,
          colorScheme: scheme,
          viewport: { width, height },
          baseURL: baseURL ?? '',
          extraHTTPHeaders: {
            'X-Vision-Request': '1',
            Origin: baseURL ?? '',
            'CF-Connecting-IP': `10.${octet()}.${octet()}.${octet()}`,
          },
        });
        try {
          const member = await memberContext.newPage();
          await signInThroughUi(member, email);
          await expect(member.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();
          const beforeReload = await menuRole(member);
          await member.screenshot({ path: shot('o44-menu', scheme, width) });
          await member.keyboard.press('Escape');
          await member.reload();
          await expect(member.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();
          const afterReload = await menuRole(member);
          expect(afterReload).toBe(beforeReload);

          await page.goto('/admin/users');
          await page.getByLabel('Search users').fill(email);
          const rowLabel = await visibleRole(page, email);
          expect(beforeReload).toBe(rowLabel);
          expect(beforeReload).toBe('Manager');
          await member.keyboard.press('Escape');
          await expectTheme(member, scheme);
          await expectNoSeriousViolations(member);
        } finally {
          await memberContext.close();
        }
      });
    });

    test('a member is told a closed section exists, and an unknown route stays a 404', async ({
      page,
    }) => {
      const seen: string[] = [];
      page.on('request', (request) => {
        const pathname = new URL(request.url()).pathname;
        if (pathname.startsWith('/api/admin') || pathname.startsWith('/api/knowledge')) {
          seen.push(pathname);
        }
      });
      await signInThroughUi(page, uniqueEmail('closed'));
      await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeAttached();

      await page.goto('/admin');
      await expect(page.getByRole('heading').first()).toBeVisible();
      await page.screenshot({ path: shot('o46-admin', scheme, width) });
      await expect(page.getByRole('heading', { name: 'This section exists' })).toBeVisible();
      await expect(page.getByText('An admin can grant access.')).toBeVisible();
      await expect(
        page.getByText('This page does not exist, or you do not have access to it.'),
      ).toHaveCount(0);
      await expectTheme(page, scheme);
      await expectNoSeriousViolations(page);

      await page.goto('/knowledge');
      await expect(page.getByRole('heading', { name: 'This section exists' })).toBeVisible();
      await expect(page.getByText('An admin can grant access.')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Knowledge' })).toHaveCount(0);
      await page.screenshot({ path: shot('o46-knowledge', scheme, width) });
      await expectNoSeriousViolations(page);

      await page.goto('/no/such/page');
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
      await expect(
        page.getByText('This page does not exist, or the link has changed.'),
      ).toBeVisible();
      await expect(page.getByText('An admin can grant access.')).toHaveCount(0);
      await page.screenshot({ path: shot('o46-unknown', scheme, width) });
      await expectNoSeriousViolations(page);
      expect(seen).toEqual([]);
    });
  });
}
