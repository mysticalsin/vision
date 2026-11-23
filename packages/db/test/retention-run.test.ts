import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  RETENTION_COUNT_KEYS,
  type RetentionRunAudit,
  type RetentionRunCounts,
} from '@vision/core';
import {
  createDb,
  createRetentionStore,
  latestRetentionRun,
  recordAudit,
  type Db,
} from '../src/index.js';

const db: Db = createDb(env.DB);

function counts(): RetentionRunCounts {
  return Object.fromEntries(RETENTION_COUNT_KEYS.map((key) => [key, 0])) as RetentionRunCounts;
}

function metadata(startedAt: number) {
  return { startedAt, endedAt: startedAt + 1, outcome: 'ok', counts: counts() };
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM audit_log').run();
});

describe('latestRetentionRun', () => {
  it('ignores a retention.run row that is not the system actor with a null actor id', async () => {
    await recordAudit(db, {
      actorType: 'system',
      action: 'retention.run',
      metadata: metadata(10),
      at: 10,
    });
    await recordAudit(db, {
      actorType: 'user',
      actorId: 'staff-1',
      action: 'retention.run',
      metadata: metadata(99),
      at: 99,
    });
    await recordAudit(db, {
      actorType: 'system',
      actorId: 'staff-2',
      action: 'retention.run',
      metadata: metadata(50),
      at: 50,
    });
    expect((await latestRetentionRun(db))?.startedAt).toBe(10);
  });

  it('returns null when the only retention.run row has an actor id', async () => {
    await recordAudit(db, {
      actorType: 'user',
      actorId: 'staff-1',
      action: 'retention.run',
      metadata: metadata(20),
      at: 20,
    });
    expect(await latestRetentionRun(db)).toBeNull();
  });

  it('keeps the running-row counts when the finish update fails after a delete', async () => {
    const startedAt = 1_700_000_000_000;
    const runningCounts: RetentionRunCounts = { ...counts(), otpChallenges: 3, questions: 2 };
    await env.DB.prepare(
      `INSERT INTO otp_challenges (id, purpose, email, share_id, code_hash, attempts, expires_at, consumed_at, created_at)
       VALUES ('old-otp', 'staff', 'old@example.test', NULL, ?, 0, ?, NULL, ?)`,
    )
      .bind('h'.repeat(64), startedAt, 1)
      .run();
    const store = createRetentionStore(db);
    await store.beginRetentionRun({
      startedAt,
      endedAt: startedAt,
      outcome: 'running',
      counts: runningCounts,
    });
    expect(await store.deleteOtpChallenges(startedAt, 10)).toBe(1);
    await env.DB.prepare(
      `CREATE TRIGGER retention_finish_fails BEFORE UPDATE ON audit_log
       BEGIN SELECT RAISE(ABORT, 'finish failed'); END`,
    ).run();
    try {
      await expect(
        store.recordRetentionRun({
          startedAt,
          endedAt: startedAt + 4000,
          outcome: 'ok',
          counts: { ...runningCounts, otpChallenges: 4 },
        }),
      ).rejects.toThrow();
    } finally {
      await env.DB.prepare('DROP TRIGGER retention_finish_fails').run();
    }
    const left = await env.DB.prepare('SELECT id FROM otp_challenges WHERE id = ?')
      .bind('old-otp')
      .first();
    expect(left).toBeNull();
    const run = await latestRetentionRun(db);
    expect(run?.outcome).toBe('running');
    expect(run?.startedAt).toBe(startedAt);
    expect(run?.endedAt).toBe(startedAt);
    expect(run?.counts).toEqual(runningCounts);
    expect(panelReading(run)).toEqual({
      status: 'Interrupted',
      message: 'Rows may have been deleted',
      nothingPurged: false,
      showsEnded: false,
    });
  });
});

/**
 * What `retentionPanelReading` in the privacy panel returns for a stored run.
 * An unfinished row is Interrupted, and it does not say nothing was purged.
 */
function panelReading(run: RetentionRunAudit | null) {
  if (!run) return null;
  const recorded = Object.values(run.counts).some((count) => count > 0);
  const open = run.outcome === 'running' || (run.outcome !== 'ok' && !recorded);
  if (open) {
    return {
      status: 'Interrupted' as const,
      message: 'Rows may have been deleted',
      nothingPurged: false,
      showsEnded: run.endedAt !== run.startedAt,
    };
  }
  const nothingPurged = run.outcome === 'ok' && !recorded;
  return {
    status: run.outcome === 'ok' ? ('ok' as const) : ('Failed' as const),
    message: nothingPurged ? 'Nothing was purged' : '',
    nothingPurged,
    showsEnded: true,
  };
}
