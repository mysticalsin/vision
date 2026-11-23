import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEV_OUTBOX_RETENTION_MS, RETENTION_BATCH, runRetention } from '@vision/core';
import { createDb, createRetentionStore } from '@vision/db';

/** Fixed clock. The first delete commits; the next statement hits a trigger and throws. */
const NOW = 1_800_000_000_000;
const db = createDb(env.DB);

beforeEach(async () => {
  await env.DB.prepare('DROP TRIGGER IF EXISTS fail_dev_outbox_tail').run();
  await env.DB.prepare('DELETE FROM dev_outbox').run();
  await env.DB.prepare(`DELETE FROM audit_log WHERE action = 'retention.run'`).run();
});

describe('retention batch failure', () => {
  it('records the committed first batch when a later dev-outbox batch throws', async () => {
    const old = NOW - DEV_OUTBOX_RETENTION_MS - 1;
    const insert = env.DB.prepare(
      `INSERT INTO dev_outbox (id, to_email, subject, html, text, created_at) VALUES (?, 'a@example.test', 's', 'h', 't', ?)`,
    );
    const rows = Array.from({ length: RETENTION_BATCH + 1 }, (_, i) => insert.bind(`D${i}`, old));
    for (let i = 0; i < rows.length; i += 100) await env.DB.batch(rows.slice(i, i + 100));
    // The first statement takes 500 rows. The next statement is the last row, and this trigger aborts it.
    await env.DB.prepare(
      `CREATE TRIGGER fail_dev_outbox_tail BEFORE DELETE ON dev_outbox
       WHEN (SELECT COUNT(*) FROM dev_outbox) <= 1
       BEGIN
         SELECT RAISE(ABORT, 'batch-two');
       END`,
    ).run();
    try {
      await expect(runRetention({ store: createRetentionStore(db) }, NOW)).rejects.toThrow(
        /devOutbox/,
      );
      const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM dev_outbox').first<{
        n: number;
      }>();
      expect(left?.n).toBe(1);
      const row = await env.DB.prepare(
        `SELECT metadata FROM audit_log WHERE action = 'retention.run'`,
      ).first<{ metadata: string }>();
      const metadata = JSON.parse(row?.metadata ?? '{}') as {
        outcome: string;
        counts: { devOutbox: number };
      };
      expect(metadata.counts.devOutbox).toBe(RETENTION_BATCH);
      expect(metadata.outcome).not.toBe('ok');
      expect(row?.metadata ?? '').not.toContain('batch-two');
    } finally {
      await env.DB.prepare('DROP TRIGGER IF EXISTS fail_dev_outbox_tail').run();
    }
  });
});
