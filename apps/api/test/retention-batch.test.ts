import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEV_OUTBOX_RETENTION_MS,
  RETENTION_BATCH,
  SCOPE_DECISION_RETENTION_MS,
  runRetention,
} from '@vision/core';
import { createDb, createRetentionStore } from '@vision/db';
import { signedIn, testDeps } from './helpers.js';

/** Fixed clock. The first delete commits; the next statement hits a trigger and throws. */
const NOW = 1_800_000_000_000;
const db = createDb(env.DB);

beforeEach(async () => {
  await env.DB.prepare('DROP TRIGGER IF EXISTS fail_dev_outbox_tail').run();
  await env.DB.prepare('DROP TRIGGER IF EXISTS fail_scope_decision_tail').run();
  await env.DB.prepare('DELETE FROM dev_outbox').run();
  await env.DB.prepare('DELETE FROM scope_decisions').run();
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

  it('counts a failed scope-decision batch and does not store the database message', async () => {
    const user = await signedIn(testDeps({ clock: { now: () => NOW } }), 'admin');
    const old = NOW - SCOPE_DECISION_RETENTION_MS - 1000;
    const insert = env.DB.prepare(
      `INSERT INTO scope_decisions (id, user_id, inputs, mapping_version, result, reason, computed_at) VALUES (?, ?, '{}', 1, '{}', NULL, ?)`,
    );
    const rows = Array.from({ length: RETENTION_BATCH + 1 }, (_, i) =>
      insert.bind(`SD${i}`, user.user.id, old),
    );
    for (let i = 0; i < rows.length; i += 100) await env.DB.batch(rows.slice(i, i + 100));
    const secret = 'scope-decision jane@client.com';
    await env.DB.prepare(
      `CREATE TRIGGER fail_scope_decision_tail BEFORE DELETE ON scope_decisions
       WHEN (SELECT COUNT(*) FROM scope_decisions) <= 1
       BEGIN
         SELECT RAISE(ABORT, '${secret}');
       END`,
    ).run();
    const logs: [string, unknown][] = [];
    try {
      await expect(
        runRetention(
          { store: createRetentionStore(db), log: (event, data) => logs.push([event, data]) },
          NOW,
        ),
      ).rejects.toThrow(/scopeDecisions/);
      const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM scope_decisions').first<{
        n: number;
      }>();
      expect(left?.n).toBe(1);
      const row = await env.DB.prepare(
        `SELECT metadata FROM audit_log WHERE action = 'retention.run'`,
      ).first<{ metadata: string }>();
      const metadata = JSON.parse(row?.metadata ?? '{}') as {
        outcome: string;
        counts: { scopeDecisions: number };
        failed?: string[];
      };
      expect(metadata.counts.scopeDecisions).toBe(RETENTION_BATCH);
      expect(metadata.failed).toContain('scopeDecisions');
      expect(metadata.outcome).not.toBe('ok');
      expect(row?.metadata ?? '').not.toContain(secret);
      expect(JSON.stringify(logs)).not.toContain(secret);
      expect(logs).toContainEqual([
        'retention.failed',
        { table: 'scopeDecisions', error: 'Error' },
      ]);
    } finally {
      await env.DB.prepare('DROP TRIGGER IF EXISTS fail_scope_decision_tail').run();
      await env.DB.prepare('DELETE FROM scope_decisions').run();
    }
  });
});
