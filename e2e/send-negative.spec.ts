// Negative paths for sending a bid. Runs on the Chromium project and the same steps run on WebKit.
// There are no WebKit-only steps. Recipients are .invalid. The mailer is the dev outbox.
import { DatabaseSync } from 'node:sqlite';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { ADMIN_STATE, expect, readMail, test } from './fixtures';
import { withBidLock } from './helpers/bid-lock';

test.use({ storageState: ADMIN_STATE });

const buyer = 'buyer@test.invalid';
const other = 'other@test.invalid';

function localD1(baseURL: string): string {
  const port = new URL(baseURL).port;
  const dir = join(
    process.cwd(),
    `apps/api/.wrangler/e2e-state-${port}/v3/d1/miniflare-D1DatabaseObject`,
  );
  const name = readdirSync(dir).find(
    (file) => file.endsWith('.sqlite') && file !== 'metadata.sqlite',
  );
  if (!name) throw new Error(`no local database for port ${port}`);
  return join(dir, name);
}

/** A local-only statement. This is not a production flag. */
function localSql(baseURL: string, sql: string): void {
  // Wrangler holds the file while the page is open. Wait out that lock.
  const db = new DatabaseSync(localD1(baseURL), { timeout: 5_000 });
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

async function outbox(request: APIRequestContext, email: string, since: number) {
  const res = await request.get(`/api/dev/outbox?to=${encodeURIComponent(email)}&since=${since}`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as { to: string; text: string }[];
}

async function readyBid(admin: APIRequestContext): Promise<{ id: string; factIds: string[] }> {
  const factIds: string[] = [];
  const context = 'Context: TEST value';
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
    // Another spec may already hold this subject. The draft still fills.
    if (created.status() === 409) continue;
    expect(created.status()).toBe(201);
    const factId = ((await created.json()) as { fact: { id: string } }).fact.id;
    factIds.push(factId);
    expect((await admin.post(`/api/bids/facts/${factId}/verify`)).status()).toBe(200);
  }
  const created = await admin.post('/api/bids', {
    multipart: {
      title: 'TEST refused send',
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
  expect(created.status()).toBe(201);
  const draft = (await created.json()) as {
    bid: { id: string };
    fields: { id: string; status: string }[];
  };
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
  return { id: draft.bid.id, factIds };
}

async function removeBid(admin: APIRequestContext, id: string, factIds: string[]) {
  if (id) await admin.delete(`/api/bids/${id}`);
  for (const factId of factIds) await admin.delete(`/api/bids/facts/${factId}`);
}

test('a send confirmation is single-use, and a different recipient list is refused', async ({
  page,
  playwright,
  baseURL,
}) =>
  withBidLock(async () => {
    const origin = baseURL ?? '';
    const admin = await playwright.request.newContext({
      baseURL: origin,
      ignoreHTTPSErrors: true,
      storageState: ADMIN_STATE,
      extraHTTPHeaders: { 'X-Vision-Request': '1', Origin: origin },
    });
    let id = '';
    let factIds: string[] = [];
    try {
      ({ id, factIds } = await readyBid(admin));
      await page.goto(`/bids/${id}`);
      await expect(
        page.getByRole('heading', { name: 'TEST refused send', exact: true }),
      ).toBeVisible();
      await page.locator('#bid-recipients').fill(buyer);
      const since = Date.now();
      const reviewed = page.waitForResponse(
        (res) => res.url().includes('/send/preview') && res.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Review' }).click();
      const preview = (await (await reviewed).json()) as {
        confirmation?: string;
        recipients?: string[];
      };
      await expect(page.getByRole('listitem').filter({ hasText: buyer })).toBeVisible();
      await page.getByRole('button', { name: 'Send this' }).click();
      await expect(page.getByText('Sent', { exact: true })).toBeVisible();
      const first = await readMail(admin, buyer, since);
      expect(first.to).toBe(buyer);

      await page.getByRole('button', { name: 'Send this' }).click();
      await expect(page.getByText('That confirmation was not accepted')).toBeVisible();
      expect(await outbox(admin, buyer, since)).toHaveLength(1);

      const changed = await admin.post(`/api/bids/${id}/send`, {
        data: { confirmation: preview.confirmation, recipients: [other] },
      });
      expect(changed.status()).toBe(409);
      expect(await outbox(admin, other, since)).toEqual([]);
      expect(await outbox(admin, buyer, since)).toHaveLength(1);
    } finally {
      await removeBid(admin, id, factIds);
      await admin.dispose();
    }
  }));

test('an expired confirmation is refused and nothing is mailed', async ({
  page,
  playwright,
  baseURL,
}) =>
  withBidLock(async () => {
    const origin = baseURL ?? '';
    const admin = await playwright.request.newContext({
      baseURL: origin,
      ignoreHTTPSErrors: true,
      storageState: ADMIN_STATE,
      extraHTTPHeaders: { 'X-Vision-Request': '1', Origin: origin },
    });
    let id = '';
    let factIds: string[] = [];
    try {
      ({ id, factIds } = await readyBid(admin));
      await page.goto(`/bids/${id}`);
      await page.locator('#bid-recipients').fill(buyer);
      const since = Date.now();
      await page.getByRole('button', { name: 'Review' }).click();
      await expect(page.getByRole('button', { name: 'Send this' })).toBeVisible();
      try {
        localSql(origin, 'UPDATE bid_send_confirmations SET expires_at = 1');
      } catch (err) {
        const message = err instanceof Error ? err.message : '';
        // The pre-fix build has no confirmation table. The send below is still required to be refused.
        if (!/no such table/i.test(message)) throw err;
      }
      await page.getByRole('button', { name: 'Send this' }).click();
      await expect(page.getByText('That confirmation was not accepted')).toBeVisible();
      expect(await outbox(admin, buyer, since)).toEqual([]);
    } finally {
      await removeBid(admin, id, factIds);
      await admin.dispose();
    }
  }));

test('a failed audit insert sends no mail and the page says so', async ({
  page,
  playwright,
  baseURL,
}) =>
  withBidLock(async () => {
    const origin = baseURL ?? '';
    const admin = await playwright.request.newContext({
      baseURL: origin,
      ignoreHTTPSErrors: true,
      storageState: ADMIN_STATE,
      extraHTTPHeaders: { 'X-Vision-Request': '1', Origin: origin },
    });
    let id = '';
    let factIds: string[] = [];
    try {
      ({ id, factIds } = await readyBid(admin));
      await page.goto(`/bids/${id}`);
      await page.locator('#bid-recipients').fill(buyer);
      const since = Date.now();
      await page.getByRole('button', { name: 'Review' }).click();
      await expect(page.getByRole('button', { name: 'Send this' })).toBeVisible();
      localSql(
        origin,
        `CREATE TRIGGER fail_bid_send BEFORE INSERT ON audit_log WHEN NEW.action = 'bid.send' BEGIN SELECT RAISE(ABORT, 'audit down'); END`,
      );
      await page.getByRole('button', { name: 'Send this' }).click();
      await expect(page.getByText('That message was not sent')).toBeVisible();
      expect(await outbox(admin, buyer, since)).toEqual([]);
    } finally {
      try {
        localSql(origin, 'DROP TRIGGER IF EXISTS fail_bid_send');
      } finally {
        await removeBid(admin, id, factIds);
        await admin.dispose();
      }
    }
  }));
