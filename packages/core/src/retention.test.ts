import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  KNOWLEDGE_RETENTION,
  RETENTION_BATCH,
  purgeBuyerRoomRecords,
  resolveRetentionMonths,
  retentionCutoff,
  runRetention,
  type RetentionStore,
} from './retention.js';
import { SESSION_IDLE_MS } from './sessions.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

/** Records every call; `remaining` says how many rows each method still has to delete. */
function fakeStore(
  remaining: Partial<
    Record<
      keyof Omit<
        RetentionStore,
        'retentionSetting' | 'deleteAbandonedUploads' | 'purgeBuyerConcern' | 'observeBuyerBacklog'
      >,
      number
    >
  > = {},
  setting: unknown = undefined,
) {
  const calls: { method: string; args: number[] }[] = [];
  const left = { ...remaining };
  const take = (method: string, limit: number, ...args: number[]) => {
    calls.push({ method, args: [...args, limit] });
    const key = method as keyof typeof left;
    const n = Math.min(left[key] ?? 0, limit);
    left[key] = (left[key] ?? 0) - n;
    return Promise.resolve(n);
  };
  const store: RetentionStore = {
    retentionSetting: () => Promise.resolve(setting),
    deleteOtpChallenges: (b, l) => take('deleteOtpChallenges', l, b),
    deleteSessions: (n, i, l) => take('deleteSessions', l, n, i),
    deleteViewerSessions: (n, l) => take('deleteViewerSessions', l, n),
    deleteRateLimits: (b, l) => take('deleteRateLimits', l, b),
    deleteDevOutbox: (b, l) => take('deleteDevOutbox', l, b),
    deleteViewEvents: (b, l) => take('deleteViewEvents', l, b),
    deleteAuditLog: (b, l) => take('deleteAuditLog', l, b),
    deleteReadNotifications: (b, l) => take('deleteReadNotifications', l, b),
    anonymiseEndedViewers: (b, l) => take('anonymiseEndedViewers', l, b),
    deleteEndedShareRecipients: (b, l) => take('deleteEndedShareRecipients', l, b),
    deleteEndedShareViewerSessions: (b, l) => take('deleteEndedShareViewerSessions', l, b),
    listAbandonedUploads: (b, at, l) => {
      calls.push({ method: 'listAbandonedUploads', args: [b, at, l] });
      const n = Math.min(left['listAbandonedUploads' as keyof typeof left] ?? 0, l);
      left['listAbandonedUploads' as keyof typeof left] =
        (left['listAbandonedUploads' as keyof typeof left] ?? 0) - n;
      return Promise.resolve(
        Array.from({ length: n }, (_, i) => ({
          id: `U${i}`,
          key: `k${i}`,
          r2UploadId: i === 0 ? null : `r${i}`,
          createdBy: 'user-1',
        })),
      );
    },
    deleteAbandonedUploads: (ids, _at) => {
      calls.push({ method: 'deleteAbandonedUploads', args: [ids.length] });
      return Promise.resolve([...ids]);
    },
    uploadAborts: {
      remember: () => {
        calls.push({ method: 'remember', args: [1] });
        return Promise.resolve();
      },
      rememberMany: (rows) => {
        calls.push({ method: 'rememberMany', args: [rows.length] });
        return Promise.resolve();
      },
      dropCapped: () => Promise.resolve([]),
      lease: () => Promise.resolve([]),
      forgetLeased: () => Promise.resolve(),
      releaseLeased: () => Promise.resolve(),
      dropLeased: () => Promise.resolve(),
    },
    purgeBuyerConcern: (concern, before, limit) => {
      calls.push({ method: 'purgeBuyerConcern', args: [before, limit] });
      void concern;
      return Promise.resolve(0);
    },
    purgeUnsavedClocks: (before, limit) => {
      calls.push({ method: 'purgeUnsavedClocks', args: [before, limit] });
      return Promise.resolve(0);
    },
    observeBuyerBacklog: (before) => {
      calls.push({ method: 'observeBuyerBacklog', args: [before] });
      return Promise.resolve([]);
    },
  };
  return { store, calls };
}

describe('resolveRetentionMonths', () => {
  it('uses a stored whole number from 1 to 60, else the default of 24', () => {
    expect(resolveRetentionMonths(6)).toBe(6);
    expect(resolveRetentionMonths(60)).toBe(60);
    for (const bad of [undefined, 0, 61, 2.5, '12', null])
      expect(resolveRetentionMonths(bad)).toBe(24);
  });
});

describe('knowledge retention', () => {
  it('keeps an item until an administrator deletes it', () => {
    expect(KNOWLEDGE_RETENTION).toBe('keep-until-deleted');
  });
});

describe('retentionCutoff', () => {
  it('counts a month as 30.44 days', () => {
    expect(retentionCutoff(NOW, 24)).toBe(Math.round(NOW - 24 * 30.44 * DAY));
  });
});

describe('runRetention', () => {
  it('deletes each table against its own cutoff and reports counts', async () => {
    const { store, calls } = fakeStore({ deleteOtpChallenges: 3, deleteViewEvents: 2 });
    const result = await runRetention({ store }, NOW);
    expect(result).toEqual({
      otpChallenges: 3,
      sessions: 0,
      viewerSessions: 0,
      rateLimits: 0,
      devOutbox: 0,
      viewEvents: 2,
      auditLog: 0,
      readNotifications: 0,
      viewersAnonymised: 0,
      shareRecipients: 0,
      endedShareSessions: 0,
      abandonedUploads: 0,
    });
    const by = Object.fromEntries(calls.map((c) => [c.method, c.args]));
    expect(by['deleteOtpChallenges']).toEqual([NOW - 24 * HOUR, RETENTION_BATCH]);
    expect(by['deleteSessions']).toEqual([NOW, NOW - SESSION_IDLE_MS, RETENTION_BATCH]);
    expect(by['deleteViewerSessions']).toEqual([NOW, RETENTION_BATCH]);
    expect(by['deleteRateLimits']).toEqual([NOW - 24 * HOUR, RETENTION_BATCH]);
    expect(by['deleteDevOutbox']).toEqual([NOW - 7 * DAY, RETENTION_BATCH]);
    expect(by['deleteViewEvents']).toEqual([retentionCutoff(NOW, 24), RETENTION_BATCH]);
    expect(by['deleteAuditLog']).toEqual([retentionCutoff(NOW, 24), RETENTION_BATCH]);
    expect(by['deleteReadNotifications']).toEqual([NOW - 90 * DAY, RETENTION_BATCH]);
  });

  it('purges viewers, invite lists and sessions of ended screenings on the retention clock', async () => {
    const { store, calls } = fakeStore(
      { anonymiseEndedViewers: 4, deleteEndedShareRecipients: 2 },
      6,
    );
    const result = await runRetention({ store }, NOW);
    expect(result).toMatchObject({
      viewersAnonymised: 4,
      shareRecipients: 2,
      endedShareSessions: 0,
    });
    for (const m of [
      'anonymiseEndedViewers',
      'deleteEndedShareRecipients',
      'deleteEndedShareViewerSessions',
    ]) {
      expect(calls.find((c) => c.method === m)?.args).toEqual([
        retentionCutoff(NOW, 6),
        RETENTION_BATCH,
      ]);
    }
  });

  it('applies the retention setting to view events and the audit log', async () => {
    const { store, calls } = fakeStore({}, 6);
    await runRetention({ store }, NOW);
    for (const m of ['deleteViewEvents', 'deleteAuditLog']) {
      expect(calls.find((c) => c.method === m)?.args[0]).toBe(retentionCutoff(NOW, 6));
    }
  });

  it('loops in bounded batches until a batch comes back short', async () => {
    const { store, calls } = fakeStore({ deleteViewEvents: RETENTION_BATCH * 2 + 7 });
    const result = await runRetention({ store }, NOW);
    expect(result.viewEvents).toBe(RETENTION_BATCH * 2 + 7);
    expect(calls.filter((c) => c.method === 'deleteViewEvents')).toHaveLength(3);
  });

  it('stops a table after a fixed number of batches so one run stays bounded', async () => {
    const { store, calls } = fakeStore({ deleteRateLimits: Number.MAX_SAFE_INTEGER });
    const result = await runRetention({ store }, NOW);
    const rounds = calls.filter((c) => c.method === 'deleteRateLimits').length;
    expect(rounds).toBeLessThanOrEqual(80);
    expect(result.rateLimits).toBe(rounds * RETENTION_BATCH);
  });

  it('logs the table name only and carries on past a failing table, then fails the run', async () => {
    const { store, calls } = fakeStore({ deleteViewEvents: 1 });
    store.deleteSessions = () => Promise.reject(new Error('d1 down: jane@client.com'));
    const logs: [string, unknown][] = [];
    await expect(runRetention({ store, log: (e, d) => logs.push([e, d]) }, NOW)).rejects.toThrow(
      'retention failed for: sessions',
    );
    expect(logs).toEqual([['retention.failed', { table: 'sessions', error: 'Error' }]]);
    expect(calls.some((c) => c.method === 'deleteReadNotifications')).toBe(true);
  });

  it('uses at most 900 delete statements in one run, however large the backlog', async () => {
    const big = Number.MAX_SAFE_INTEGER;
    const { calls, store } = fakeStore({
      deleteOtpChallenges: big,
      deleteSessions: big,
      deleteViewerSessions: big,
      deleteRateLimits: big,
      deleteDevOutbox: big,
      deleteViewEvents: big,
      deleteAuditLog: big,
      deleteReadNotifications: big,
      anonymiseEndedViewers: big,
      deleteEndedShareRecipients: big,
      deleteEndedShareViewerSessions: big,
      listAbandonedUploads: big,
    });
    await runRetention({ store }, NOW);
    expect(calls.length).toBeLessThanOrEqual(900);
  });

  it('purges uploads unfinished after 7 days: deletes them, then aborts only the rows that went', async () => {
    const { store, calls } = fakeStore({ listAbandonedUploads: 3 });
    const order: string[] = [];
    const original = store.deleteAbandonedUploads.bind(store);
    store.deleteAbandonedUploads = (ids, at) => {
      order.push('delete');
      return original(ids, at);
    };
    const storage = {
      abortMultipart: (key: string) => {
        order.push(`abort:${key}`);
        return key === 'k2' ? Promise.reject(new Error('gone')) : Promise.resolve();
      },
    };
    const result = await runRetention({ store, storage }, NOW);
    expect(result.abandonedUploads).toBe(3);
    expect(calls.find((c) => c.method === 'listAbandonedUploads')?.args).toEqual([
      NOW - 7 * DAY,
      NOW,
      25,
    ]);
    expect(order).toEqual(['delete', 'abort:k1', 'abort:k2']);
    expect(calls.find((c) => c.method === 'deleteAbandonedUploads')?.args).toEqual([3]);
    expect(calls.find((c) => c.method === 'rememberMany')?.args).toEqual([1]);
  });

  it('handles at most 100 abandoned uploads per run', async () => {
    const { store, calls } = fakeStore({ listAbandonedUploads: 1000 });
    const result = await runRetention({ store }, NOW);
    expect(result.abandonedUploads).toBe(100);
    expect(calls.filter((c) => c.method === 'listAbandonedUploads')).toHaveLength(4);
  });

  it('logs one summary line of counts on success', async () => {
    const { store } = fakeStore({ deleteOtpChallenges: 1 });
    const logs: [string, unknown][] = [];
    await runRetention({ store, log: (e, d) => logs.push([e, d]) }, NOW);
    expect(logs).toEqual([['retention.done', expect.objectContaining({ otpChallenges: 1 })]]);
  });
});

describe('buyer room purge', () => {
  it('runs questions, calculator records, then brief text from runRetention on a 90-day clock', async () => {
    const order: string[] = [];
    const { store } = fakeStore();
    const before = NOW - 90 * DAY;
    store.purgeBuyerConcern = (concern, bound) => {
      order.push(`${concern}-clock`, concern);
      expect(bound).toBe(before);
      return Promise.resolve(1);
    };
    store.purgeUnsavedClocks = (bound) => {
      order.push('clocks');
      expect(bound).toBe(before);
      return Promise.resolve(0);
    };
    store.observeBuyerBacklog = (bound) => {
      order.push('observe');
      expect(bound).toBe(before);
      return Promise.resolve([]);
    };
    await runRetention({ store }, NOW);
    expect(order).toEqual([
      'questions-clock',
      'questions',
      'entries-clock',
      'entries',
      'opens-clock',
      'opens',
      'briefs-clock',
      'briefs',
      'clocks',
      'observe',
    ]);

    const dueAt = NOW - 90 * DAY - 1;
    const keptAt = NOW - 90 * DAY;
    const seen: number[] = [];
    store.purgeBuyerConcern = (concern, bound) => {
      if (concern === 'questions') {
        for (const at of [dueAt, keptAt]) if (at < bound) seen.push(at);
      }
      return Promise.resolve(0);
    };
    store.observeBuyerBacklog = () => Promise.resolve([]);
    await purgeBuyerRoomRecords(store, NOW, 1);
    expect(seen).toEqual([dueAt]);

    const scheduled = readFileSync(
      new URL('../../../apps/api/src/scheduled.ts', import.meta.url),
      'utf8',
    );
    expect(scheduled).toContain('runRetention');
    expect(scheduled).not.toContain('purgeBuyer');
    expect(scheduled).not.toMatch(/\d+ \d+ \* \* \*/);
    const wrangler = readFileSync(
      new URL('../../../apps/api/wrangler.jsonc', import.meta.url),
      'utf8',
    );
    expect(wrangler).toContain('0 3 * * *');
    expect(wrangler.match(/0 3 \* \* \*/g)).toHaveLength(1);
  });

  it('keeps two deletes per concern when questions are full, and logs leftovers without content', async () => {
    const secret = 'buyer-secret-body';
    const { store } = fakeStore();
    const calls: string[] = [];
    store.purgeBuyerConcern = (concern) => {
      calls.push(concern);
      return Promise.resolve(concern === 'questions' ? 500 : 1);
    };
    store.observeBuyerBacklog = () => {
      calls.push('observe');
      return Promise.resolve([
        { concern: 'questions', leftover: 4, oldest: NOW - 10 * DAY },
        { concern: 'entries', leftover: 1, oldest: NOW - 2 * DAY },
        { concern: 'opens', leftover: 0, oldest: null },
        { concern: 'briefs', leftover: 0, oldest: null },
      ]);
    };
    const logs: [string, unknown][] = [];
    await runRetention({ store, log: (e, d) => logs.push([e, d]) }, NOW);
    expect(calls.filter((c) => c === 'questions')).toHaveLength(1);
    expect(calls.filter((c) => c === 'entries')).toHaveLength(1);
    expect(calls.filter((c) => c === 'opens')).toHaveLength(1);
    expect(calls.filter((c) => c === 'briefs')).toHaveLength(1);
    expect(calls.filter((c) => c === 'observe')).toHaveLength(1);
    const done = logs.find((l) => l[0] === 'retention.done');
    expect(JSON.stringify(done)).toContain('"leftover":4');
    expect(JSON.stringify(done)).not.toContain(secret);
  });

  it('fails the run when a leftover is older than 90 days plus one day', async () => {
    const { store } = fakeStore();
    store.observeBuyerBacklog = () =>
      Promise.resolve([{ concern: 'briefs', leftover: 2, oldest: NOW - 90 * DAY - DAY - 1 }]);
    const logs: [string, unknown][] = [];
    await expect(runRetention({ store, log: (e, d) => logs.push([e, d]) }, NOW)).rejects.toThrow(
      /retention failed/,
    );
    const overdue = logs.find((l) => l[0] === 'retention.overdue');
    expect(overdue?.[1]).toMatchObject({ concern: 'briefs', leftover: 2 });
    expect(JSON.stringify(logs)).not.toContain('brief-text');
  });

  it('does not start the buyer purge once 889 statements are already issued', async () => {
    const { store, calls } = fakeStore();
    const logs: [string, unknown][] = [];
    await purgeBuyerRoomRecords(store, NOW, 890, (e, d) => logs.push([e, d]));
    expect(calls.filter((c) => c.method === 'purgeBuyerConcern')).toHaveLength(0);
    expect(logs.map((l) => l[0])).toContain('retention.buyer_purge_skipped');
  });

  it('removes a clock whose content was never saved, and the worst case stays within 900', async () => {
    const big = Number.MAX_SAFE_INTEGER;
    const { calls, store } = fakeStore({
      deleteOtpChallenges: big,
      deleteSessions: big,
      deleteViewerSessions: big,
      deleteRateLimits: big,
      deleteDevOutbox: big,
      deleteViewEvents: big,
      deleteAuditLog: big,
      deleteReadNotifications: big,
      anonymiseEndedViewers: big,
      deleteEndedShareRecipients: big,
      deleteEndedShareViewerSessions: big,
      listAbandonedUploads: big,
    });
    const clocks: number[] = [];
    (
      store as RetentionStore & {
        purgeUnsavedClocks: (before: number, limit: number) => Promise<number>;
      }
    ).purgeUnsavedClocks = (before, limit) => {
      clocks.push(before, limit);
      calls.push({ method: 'purgeUnsavedClocks', args: [before, limit] });
      return Promise.resolve(1);
    };
    await runRetention({ store }, NOW);
    expect(clocks).toEqual([NOW - 90 * DAY, RETENTION_BATCH]);
    const concerns = calls.filter((call) => call.method === 'purgeBuyerConcern');
    // `calls` omits the settings read. Each concern call is two statements.
    const statements = 1 + calls.length + concerns.length;
    expect(statements).toBe(899);
    expect(statements).toBeLessThanOrEqual(900);
  });

  it('never starts a buyer statement that would pass 899', async () => {
    const big = Number.MAX_SAFE_INTEGER;
    const { calls, store } = fakeStore({
      deleteOtpChallenges: big,
      deleteSessions: big,
      deleteViewerSessions: big,
      deleteRateLimits: big,
      deleteDevOutbox: big,
      deleteViewEvents: big,
      deleteAuditLog: big,
      deleteReadNotifications: big,
      anonymiseEndedViewers: big,
      deleteEndedShareRecipients: big,
      deleteEndedShareViewerSessions: big,
      listAbandonedUploads: big,
    });
    await runRetention({ store }, NOW);
    const concerns = calls.filter((c) => c.method === 'purgeBuyerConcern');
    const observes = calls.filter((c) => c.method === 'observeBuyerBacklog');
    expect(concerns).toHaveLength(4);
    expect(calls.filter((call) => call.method === 'purgeUnsavedClocks')).toHaveLength(1);
    expect(observes).toHaveLength(1);
    const statements = 1 + calls.length + concerns.length;
    expect(statements).toBe(899);
    expect(statements).toBeLessThanOrEqual(900);
  });
});

describe('buyer retention notes', () => {
  it('states the 90-day full delete for questions, calculator entries, and brief text', () => {
    const page = readFileSync(new URL('../../../docs/gdpr/retention.md', import.meta.url), 'utf8');
    expect(page).toContain('buyer questions');
    expect(page).toContain('calculator entries');
    expect(page).toContain('champion-brief text');
    expect(page).toContain('90 × 24 hours');
    expect(page).toContain('deleted fully');
    const notice = readFileSync(
      new URL('../../../docs/gdpr/privacy-notice.md', import.meta.url),
      'utf8',
    );
    expect(notice).toContain('deleted fully');
    expect(notice).toContain('90 days');
    expect(notice).toContain('30 days');
  });

  it('says a restore is not served until the buyer purge and erasures are applied again', () => {
    const page = readFileSync(new URL('../../../docs/runbook.md', import.meta.url), 'utf8');
    expect(page).toContain('30 days');
    expect(page).toContain('buyer-content purge');
    expect(page).toContain('before the restored database is served');
    expect(page).toContain('retention.overdue');
    expect(page).toContain('Worker error-rate alert must be on');
  });
});
