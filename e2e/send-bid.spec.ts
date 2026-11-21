import type { APIRequestContext } from '@playwright/test';
import { ADMIN_STATE, expect, readMail, test } from './fixtures';
import { expectNoSeriousViolations } from './helpers/a11y';
import { withBidLock } from './helpers/bid-lock';

const recipient = 'buyer@test.invalid';

test.use({ storageState: ADMIN_STATE });

test('a finished bid is reviewed and sent only to a typed .invalid address', async ({
  page,
  playwright,
  baseURL,
}, testInfo) =>
  withBidLock(async () => {
    test.setTimeout(120_000);
    const origin = baseURL ?? '';
    const admin = await playwright.request.newContext({
      baseURL: origin,
      ignoreHTTPSErrors: true,
      storageState: ADMIN_STATE,
      extraHTTPHeaders: {
        'X-Vision-Request': '1',
        Origin: origin,
        'CF-Connecting-IP': '10.251.252.1',
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    const created: { id: string; factIds: string[] }[] = [];
    try {
      const open = await readyBid(admin, false);
      created.push(open);
      await page.goto(`/bids/${open.id}`);
      await expect(
        page.getByRole('heading', { name: 'TEST open send', exact: true }),
      ).toBeVisible();
      await expect(page.locator('#bid-recipients')).toHaveCount(0);

      const finished = await readyBid(admin, true);
      created.push(finished);
      await page.goto(`/bids/${finished.id}`);
      await expect(
        page.getByRole('heading', { name: 'TEST confirmed send', exact: true }),
      ).toBeVisible();
      await expect(page.locator('#bid-recipients')).toBeVisible();
      await expect(page.locator('datalist')).toHaveCount(0);
      await page.locator('#bid-recipients').fill(recipient);
      const since = Date.now();
      await page.getByRole('button', { name: 'Review' }).click();
      await expect(page.getByRole('listitem').filter({ hasText: recipient })).toBeVisible();
      await expect(page.getByTestId('bid-document')).toContainText('TEST Harbour');
      await expect(page.getByTestId('bid-document')).not.toContainText('INTERNAL-NOTE');
      if (testInfo.project.name === 'chromium') {
        await page.screenshot({
          path: '.github/pr-assets/pr-send/send-review-1440-light.png',
          fullPage: true,
        });
      }
      await expectNoSeriousViolations(page);
      await page.getByRole('button', { name: 'Send this' }).click();
      await expect(page.getByText('Sent', { exact: true })).toBeVisible();
      const mail = await readMail(admin, recipient, since);
      expect(mail.to.endsWith('.invalid')).toBe(true);
      expect(mail.to).toBe(recipient);
      expect(mail.text).toContain('TEST Harbour');
      expect(mail.text).not.toContain('INTERNAL-NOTE');
    } finally {
      for (const bid of created) {
        await admin.delete(`/api/bids/${bid.id}`);
        for (const factId of bid.factIds) await admin.delete(`/api/bids/facts/${factId}`);
      }
      await admin.dispose();
    }
  }));

async function readyBid(
  admin: APIRequestContext,
  complete: boolean,
): Promise<{ id: string; factIds: string[] }> {
  const factIds: string[] = [];
  const title = complete ? 'TEST confirmed send' : 'TEST open send';
  if (complete) {
    for (const subject of ['legal_name', 'overview', 'certification']) {
      const value = subject === 'legal_name' ? 'TEST Mantu Group' : `TEST ${subject}`;
      const source =
        subject === 'legal_name'
          ? 'The legal name is TEST Mantu Group. INTERNAL-NOTE stays in the register.'
          : `Source for ${value}.`;
      const created = await admin.post('/api/bids/facts', {
        data: {
          company: 'mantu',
          kind: 'fact',
          subject,
          value,
          source,
          ownerSection: 'bid.qualify',
          reviewDueAt: 1_900_000_000_000,
        },
      });
      expect(created.status()).toBe(201);
      const factId = ((await created.json()) as { fact: { id: string } }).fact.id;
      factIds.push(factId);
      expect((await admin.post(`/api/bids/facts/${factId}/verify`)).status()).toBe(200);
    }
  }
  const context = 'Context: TEST value';
  const created = await admin.post('/api/bids', {
    multipart: {
      title,
      company: 'mantu',
      context,
      file: {
        name: 'rfp.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(
          'Buyer: TEST Harbour\nNeed: A warehouse delivery plan for TEST Harbour\nScope: One region\n',
        ),
      },
    },
  });
  expect(created.status(), title).toBe(201);
  const draft = (await created.json()) as {
    bid: { id: string };
    fields: { id: string; status: string }[];
  };
  if (complete) {
    const start = context.indexOf('TEST value');
    for (const field of draft.fields) {
      if (field.status === 'filled') continue;
      const validated = await admin.post(`/api/bids/${draft.bid.id}/fields/${field.id}/validate`, {
        data: {
          value: 'TEST value',
          citation: { type: 'context', start, end: start + 'TEST value'.length },
        },
      });
      expect(validated.status(), field.id).toBe(200);
    }
  }
  return { id: draft.bid.id, factIds };
}
