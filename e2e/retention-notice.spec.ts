import { mkdirSync } from 'node:fs';
import { ADMIN_STATE, expect, test } from './fixtures';
import { expectTheme } from './helpers/a11y';

test.use({ storageState: ADMIN_STATE });

test('the retention tab states the daily purge and an empty run', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/admin/privacy-security?part=retention');
  await expect(
    page.getByText(
      'Buyer room data older than 90 days is purged by a daily scheduled job at 00:00 BRT (03:00 UTC).',
    ),
  ).toBeVisible();
  await expect(page.getByText('No retention run recorded yet.')).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: 'Retention' })).not.toContainText(
    /\bautomated\b/i,
  );
  await expect(page.getByText(/cloudflare/i)).toHaveCount(0);

  const shoot = async (mode: 'light' | 'dark', width: number) => {
    await page.evaluate((value) => localStorage.setItem('vision-theme', value), mode);
    await page.emulateMedia({ colorScheme: mode });
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await page.reload();
    await expectTheme(page, mode);
    const recorded = page.getByText('No retention run recorded yet.');
    await expect(recorded).toBeVisible();
    await recorded.scrollIntoViewIfNeeded();
    if (process.env['QA_SHOTS'] === '1') {
      mkdirSync('/opt/cursor/artifacts', { recursive: true });
      await page.screenshot({
        path: `/opt/cursor/artifacts/retention-empty-${mode}-${width}.png`,
      });
    }
    if (width === 375) {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    }
  };
  await shoot('light', 1440);
  await shoot('dark', 1440);
  await shoot('light', 375);
});

test('the retention tab shows a recorded run', async ({ page }) => {
  const started = Date.UTC(2026, 10, 19, 3, 0, 0);
  await page.route('**/api/admin/privacy-security', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      retention: { lastRun: unknown };
    };
    body.retention.lastRun = {
      startedAt: started,
      endedAt: started + 4_000,
      outcome: 'ok',
      counts: {
        otpChallenges: 0,
        sessions: 0,
        viewerSessions: 0,
        rateLimits: 0,
        devOutbox: 0,
        viewEvents: 0,
        auditLog: 0,
        readNotifications: 0,
        viewersAnonymised: 0,
        shareRecipients: 0,
        endedShareSessions: 0,
        abandonedUploads: 0,
        questions: 2,
        entries: 1,
        opens: 0,
        briefs: 0,
        clocks: 0,
      },
    };
    await route.fulfill({ response, json: body });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/admin/privacy-security?part=retention');
  const run = page.getByText('Buyer questions 2');
  await expect(run).toBeVisible();
  await expect(page.getByText('Outcome ok')).toBeVisible();
  await expect(page.getByText('Calculator entries 1')).toBeVisible();
  await expect(page.getByText('Nothing was purged.')).toHaveCount(0);
  await expect(page.getByText('No retention run recorded yet.')).toHaveCount(0);
  await expect(page.getByRole('tabpanel', { name: 'Retention' })).not.toContainText(
    /\bautomated\b/i,
  );

  const shoot = async (width: number) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await run.scrollIntoViewIfNeeded();
    await expect(run).toBeVisible();
    if (process.env['QA_SHOTS'] === '1') {
      mkdirSync('/opt/cursor/artifacts', { recursive: true });
      await page.screenshot({
        path: `/opt/cursor/artifacts/retention-recorded-light-${width}.png`,
      });
    }
    if (width === 375) {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    }
  };
  await shoot(1440);
  await shoot(375);
});
