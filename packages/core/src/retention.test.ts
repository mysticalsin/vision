import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  BID_RETENTION,
  BUYER_ROOM_PURGE_NOTICE,
  FACT_RETENTION,
  KNOWLEDGE_RETENTION,
  MAX_BATCHES_PER_TABLE,
  RETENTION_BATCH,
  SCOPE_DECISION_RETENTION_DAYS,
  SCOPE_DECISION_RETENTION_MS,
  STATEMENT_HARD_STOP,
  purgeBuyerRoomRecords,
  retentionPurgeMode,
  retentionRunFromMetadata,
  retentionSkipReason,
  resolveRetentionMonths,
  retentionCutoff,
  runRetention,
  type RetentionRunAudit,
  type RetentionStore,
} from './retention.js';
import { SESSION_IDLE_MS } from './sessions.js';
import { sourceFileKey, versionSourceKey } from './storage-keys.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

/** Records every call; `remaining` says how many rows each method still has to delete. */
function fakeStore(
  remaining: Partial<
    Record<
      keyof Omit<
        RetentionStore,
        | 'retentionSetting'
        | 'deleteAbandonedUploads'
        | 'uploadAborts'
        | 'purgeBuyerConcern'
        | 'observeBuyerBacklog'
        | 'purgeUnsavedClocks'
        | 'beginRetentionRun'
        | 'recordRetentionRun'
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
    deleteScopeDecisions: (b, l) => take('deleteScopeDecisions', l, b),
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
          createdBy: 'owner',
        })),
      );
    },
    deleteAbandonedUploads: (ids, at) => {
      calls.push({ method: 'deleteAbandonedUploads', args: [ids.length, at] });
      return Promise.resolve([...ids]);
    },
    uploadAborts: {
      remember: () => Promise.resolve(),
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
      return Promise.resolve({ content: 0, clocks: 0 });
    },
    purgeUnsavedClocks: (before, limit) => {
      calls.push({ method: 'purgeUnsavedClocks', args: [before, limit] });
      return Promise.resolve(0);
    },
    observeBuyerBacklog: (before) => {
      calls.push({ method: 'observeBuyerBacklog', args: [before] });
      return Promise.resolve([]);
    },
    beginRetentionRun: () => {
      calls.push({ method: 'beginRetentionRun', args: [] });
      return Promise.resolve();
    },
    recordRetentionRun: () => {
      calls.push({ method: 'recordRetentionRun', args: [] });
      return Promise.resolve();
    },
  };
  return { store, calls };
}

describe('retentionPurgeMode', () => {
  it('keeps the purge unless the var is off or dry-run', () => {
    expect(retentionPurgeMode(undefined)).toBe('on');
    expect(retentionPurgeMode('')).toBe('on');
    expect(retentionPurgeMode('on')).toBe('on');
    expect(retentionPurgeMode(' ON ')).toBe('on');
    expect(retentionPurgeMode('off')).toBe('off');
    expect(retentionPurgeMode('OFF')).toBe('off');
    expect(retentionPurgeMode('dry-run')).toBe('dry-run');
    expect(retentionPurgeMode('later')).toBe('off');
    expect(retentionSkipReason(undefined)).toBeNull();
    expect(retentionSkipReason('on')).toBeNull();
    expect(retentionSkipReason('off')).toBe('kill_switch');
    expect(retentionSkipReason('OFF')).toBe('kill_switch');
    expect(retentionSkipReason(' off ')).toBe('kill_switch');
  });

  it('does not purge for false, 0, dryrun, OFF, or a spaced off', () => {
    for (const value of ['false', '0', 'dryrun', 'OFF', ' off ']) {
      expect.soft(retentionPurgeMode(value), value).toBe('off');
    }
    for (const value of ['false', '0', 'dryrun', 'later']) {
      expect.soft(retentionSkipReason(value), value).toBe('unrecognised_mode');
      const logged = JSON.stringify({ reason: retentionSkipReason(value), mode: 'off' });
      expect.soft(logged, value).not.toContain(value);
    }
  });
});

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

  it('keeps facts and bids until they are deleted', () => {
    expect(FACT_RETENTION).toBe('keep-until-deleted');
    expect(BID_RETENTION).toBe('keep-until-deleted');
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
      scopeDecisions: 0,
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
    expect(by['deleteScopeDecisions']).toEqual([
      NOW - SCOPE_DECISION_RETENTION_MS,
      RETENTION_BATCH,
    ]);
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

  it('keeps the committed batch count when a later batch throws', async () => {
    const { store } = fakeStore();
    let calls = 0;
    store.deleteViewEvents = () => {
      calls += 1;
      if (calls === 1) return Promise.resolve(RETENTION_BATCH);
      return Promise.reject(new Error('batch-two-down'));
    };
    let audit: RetentionRunAudit | undefined;
    store.recordRetentionRun = (row) => {
      audit = row;
      return Promise.resolve();
    };
    await expect(runRetention({ store }, NOW)).rejects.toThrow(/viewEvents/);
    expect(audit?.counts.viewEvents).toBe(RETENTION_BATCH);
    expect(audit?.outcome).not.toBe('ok');
    expect(JSON.stringify(audit)).not.toContain('batch-two-down');
  });

  it('keeps upload rows deleted before a later batch throws', async () => {
    const { store } = fakeStore();
    let listed = 0;
    store.listAbandonedUploads = () => {
      listed += 1;
      return Promise.resolve(
        Array.from({ length: 25 }, (_, i) => ({
          id: `U${listed}-${i}`,
          key: `k${listed}-${i}`,
          r2UploadId: null,
          createdBy: null,
        })),
      );
    };
    let deleted = 0;
    store.deleteAbandonedUploads = (ids) => {
      deleted += 1;
      if (deleted >= 2) return Promise.reject(new Error('upload-batch-two'));
      return Promise.resolve([...ids]);
    };
    let audit: RetentionRunAudit | undefined;
    store.recordRetentionRun = (row) => {
      audit = row;
      return Promise.resolve();
    };
    await expect(runRetention({ store }, NOW)).rejects.toThrow(/abandonedUploads/);
    expect(audit?.counts.abandonedUploads).toBe(25);
    expect(audit?.outcome).not.toBe('ok');
    expect(JSON.stringify(audit)).not.toContain('upload-batch-two');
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

  it('purges scope decisions in at most 80 batches and logs a failure by class', async () => {
    expect(SCOPE_DECISION_RETENTION_DAYS).toBe(902);
    expect(SCOPE_DECISION_RETENTION_MS).toBe(SCOPE_DECISION_RETENTION_DAYS * DAY);
    const { store, calls } = fakeStore({ deleteScopeDecisions: Number.MAX_SAFE_INTEGER });
    const batches = () => calls.filter((call) => call.method === 'deleteScopeDecisions');
    await runRetention({ store }, NOW);
    expect(batches()).toHaveLength(MAX_BATCHES_PER_TABLE);
    expect(batches()[0]?.args).toEqual([NOW - SCOPE_DECISION_RETENTION_MS, RETENTION_BATCH]);

    const failing = fakeStore({ deleteScopeDecisions: RETENTION_BATCH });
    let attempts = 0;
    failing.store.deleteScopeDecisions = () => {
      attempts += 1;
      if (attempts === 1) return Promise.resolve(RETENTION_BATCH);
      return Promise.reject(new Error('location jane@client.com'));
    };
    const logs: [string, unknown][] = [];
    let audit: RetentionRunAudit | undefined;
    failing.store.recordRetentionRun = (row) => {
      audit = row;
      return Promise.resolve();
    };
    await expect(
      runRetention({ store: failing.store, log: (event, data) => logs.push([event, data]) }, NOW),
    ).rejects.toThrow(/scopeDecisions/);
    expect(audit?.counts.scopeDecisions).toBe(RETENTION_BATCH);
    expect(audit?.failed).toContain('scopeDecisions');
    expect(logs).toContainEqual(['retention.failed', { table: 'scopeDecisions', error: 'Error' }]);
    expect(JSON.stringify(logs)).not.toContain('jane@client.com');
    expect(JSON.stringify(audit)).not.toContain('jane@client.com');
  });

  it('reads a retention run recorded before scope decisions were counted', () => {
    const parsed = retentionRunFromMetadata({
      startedAt: NOW,
      endedAt: NOW + 1,
      outcome: 'ok',
      counts: {
        otpChallenges: 0,
        sessions: 0,
        viewerSessions: 0,
        rateLimits: 0,
        devOutbox: 0,
        viewEvents: 1,
        auditLog: 0,
        readNotifications: 0,
        viewersAnonymised: 0,
        shareRecipients: 0,
        endedShareSessions: 0,
        abandonedUploads: 0,
        questions: 0,
        entries: 0,
        opens: 0,
        briefs: 0,
        clocks: 0,
      },
    });
    expect(parsed?.counts.scopeDecisions).toBe(0);
    expect(parsed?.counts.viewEvents).toBe(1);
  });

  it('stays within the D1 statement cap, counting retries, remember-inserts, and scope decisions', async () => {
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
      deleteScopeDecisions: big,
      listAbandonedUploads: big,
    });
    const note = (method: string) => {
      calls.push({ method, args: [] });
    };
    store.retentionSetting = () => {
      note('retentionSetting');
      return Promise.resolve(undefined);
    };
    store.uploadAborts.dropCapped = () => {
      note('dropCapped');
      return Promise.resolve([
        {
          id: 'aged',
          key: 'videos/v/versions/old/source/Old.mp4',
          r2UploadId: 'aged',
          attempts: 0,
          createdAt: 0,
        },
      ]);
    };
    store.uploadAborts.lease = () => {
      note('lease');
      return Promise.resolve([
        { id: 'ok', key: 'k-ok', r2UploadId: 'ok', attempts: 1, createdAt: NOW, claimedAt: NOW },
        { id: 'rel', key: 'k-rel', r2UploadId: 'rel', attempts: 1, createdAt: NOW, claimedAt: NOW },
        {
          id: 'drop',
          key: 'k-drop',
          r2UploadId: 'drop',
          attempts: 8,
          createdAt: NOW,
          claimedAt: NOW,
        },
      ]);
    };
    store.uploadAborts.forgetLeased = () => {
      note('forgetLeased');
      return Promise.resolve();
    };
    store.uploadAborts.releaseLeased = () => {
      note('releaseLeased');
      return Promise.resolve();
    };
    store.uploadAborts.dropLeased = () => {
      note('dropLeased');
      return Promise.resolve();
    };
    store.uploadAborts.rememberMany = () => {
      note('rememberMany');
      return Promise.resolve();
    };
    const storage = {
      abortMultipart: (key: string) =>
        key === 'k-ok' ? Promise.resolve() : Promise.reject(new Error('down')),
    };
    await runRetention({ store, storage }, NOW);
    const uploadCalls = calls.filter((call) =>
      [
        'dropCapped',
        'lease',
        'forgetLeased',
        'releaseLeased',
        'dropLeased',
        'rememberMany',
        'listAbandonedUploads',
        'deleteAbandonedUploads',
      ].includes(call.method),
    );
    // Four list/delete pairs, four remember-inserts, and five retry statements.
    expect(uploadCalls).toHaveLength(17);
    expect(calls.length).toBeLessThanOrEqual(STATEMENT_HARD_STOP + 3 + MAX_BATCHES_PER_TABLE);
  });

  it('purges uploads unfinished after 7 days: deletes them, then aborts the parts of the rows removed; a failed abort does not restore the row', async () => {
    const { store, calls } = fakeStore({ listAbandonedUploads: 3 });
    const order: string[] = [];
    const deleteRows = store.deleteAbandonedUploads;
    store.deleteAbandonedUploads = (ids, at) => {
      order.push('delete');
      return deleteRows(ids, at);
    };
    const storage = {
      abortMultipart: (key: string) => {
        order.push(`abort:${key}`);
        return key === 'k2' ? Promise.reject(new Error('gone')) : Promise.resolve();
      },
    };
    const logs: [string, unknown][] = [];
    const result = await runRetention(
      { store, storage, log: (event, data) => logs.push([event, data]) },
      NOW,
    );
    expect(result.abandonedUploads).toBe(3);
    expect(logs).toContainEqual([
      'retention.uploadAbortFailed',
      { keyPrefix: null, uploadId: 'r2', error: 'Error' },
    ]);
    expect(JSON.stringify(logs)).not.toContain('gone');
    expect(calls.find((c) => c.method === 'listAbandonedUploads')?.args).toEqual([
      NOW - 7 * DAY,
      NOW,
      20,
    ]);
    // U0 has no storage upload id: nothing to abort for it.
    expect(order.filter((event) => event.startsWith('abort:'))).toEqual(['abort:k1', 'abort:k2']);
    expect(calls.find((c) => c.method === 'deleteAbandonedUploads')?.args).toEqual([3, NOW]);
    // Pull request 9 aborts every listed upload before the delete. This fails if that order comes back.
    const deleteAt = order.indexOf('delete');
    const firstAbort = order.findIndex((event) => event.startsWith('abort:'));
    expect(deleteAt).toBeGreaterThanOrEqual(0);
    expect(firstAbort).toBeGreaterThan(deleteAt);
  });

  it('logs the upload id and the key prefix, never the filename segment, when an abort fails', async () => {
    const videoId = '01VIDEO';
    const versionId = '01VERSION';
    const sourceId = '01SOURCE';
    const finalName = 'Acme-Q3-Board-Cut.mp4';
    const sourceName = 'raw-client-interview.mov';
    const finalKey = versionSourceKey(videoId, versionId, 'Acme Q3 Board Cut.mp4');
    const sourceKey = sourceFileKey(videoId, sourceId, 'raw client interview.mov');
    expect(finalKey.endsWith(`/${finalName}`)).toBe(true);
    expect(sourceKey.endsWith(`/${sourceName}`)).toBe(true);

    const { store } = fakeStore();
    store.listAbandonedUploads = () =>
      Promise.resolve([
        { id: 'final', key: finalKey, r2UploadId: 'upload-final', createdBy: 'owner' },
        { id: 'source', key: sourceKey, r2UploadId: 'upload-source', createdBy: 'owner' },
      ]);
    store.deleteAbandonedUploads = (ids) => Promise.resolve([...ids]);
    const storage = {
      abortMultipart: () => Promise.reject(new Error(`missing ${finalName} and ${sourceName}`)),
    };
    const logs: [string, unknown][] = [];
    await runRetention({ store, storage, log: (event, data) => logs.push([event, data]) }, NOW);
    const text = JSON.stringify(logs);
    expect(text).not.toContain(finalName);
    expect(text).not.toContain(sourceName);
    expect(text).not.toContain(finalKey);
    expect(text).not.toContain(sourceKey);
    expect(logs).toContainEqual([
      'retention.uploadAbortFailed',
      {
        keyPrefix: `videos/${videoId}/versions/${versionId}/source`,
        uploadId: 'upload-final',
        error: 'Error',
      },
    ]);
    expect(logs).toContainEqual([
      'retention.uploadAbortFailed',
      {
        keyPrefix: `sources/${videoId}/${sourceId}`,
        uploadId: 'upload-source',
        error: 'Error',
      },
    ]);
  });

  it('does not abort the multipart of an upload claimed after the list', async () => {
    const { store, calls } = fakeStore();
    store.listAbandonedUploads = (before, limit) => {
      calls.push({ method: 'listAbandonedUploads', args: [before, limit] });
      return Promise.resolve([
        { id: 'open', key: 'open-key', r2UploadId: 'open-upload', createdBy: 'owner' },
        { id: 'claimed', key: 'claimed-key', r2UploadId: 'claimed-upload', createdBy: 'owner' },
      ]);
    };
    store.deleteAbandonedUploads = (ids, at) => {
      calls.push({ method: 'deleteAbandonedUploads', args: [ids.length, at] });
      // Claimed after the list: the guarded delete removes `open` and leaves `claimed`.
      const removed = ids.filter((id) => id !== 'claimed');
      return Promise.resolve(removed);
    };
    const aborted: string[] = [];
    const storage = {
      abortMultipart: (key: string) => {
        aborted.push(key);
        return Promise.resolve();
      },
    };
    const result = await runRetention({ store, storage }, NOW);
    expect(result.abandonedUploads).toBe(1);
    expect(aborted).toEqual(['open-key']);
  });

  it('handles at most 80 abandoned uploads per run', async () => {
    const { store, calls } = fakeStore({ listAbandonedUploads: 1000 });
    const result = await runRetention({ store }, NOW);
    expect(result.abandonedUploads).toBe(80);
    expect(calls.filter((c) => c.method === 'listAbandonedUploads')).toHaveLength(4);
  });

  it('keeps a visible run when the audit write fails after the deletes', async () => {
    const { store, calls } = fakeStore({ deleteOtpChallenges: 2 });
    const saved: RetentionRunAudit[] = [];
    store.recordRetentionRun = async (audit) => {
      saved.push(audit);
      throw new Error('audit-after');
    };
    await expect(runRetention({ store }, NOW)).rejects.toThrow();
    expect(calls.some((call) => call.method === 'deleteOtpChallenges')).toBe(true);
    expect(calls.some((call) => call.method === 'beginRetentionRun')).toBe(true);
    const running = saved.find((row) => row.outcome === 'running');
    expect(running?.counts.otpChallenges).toBe(2);
    expect(running?.counts.sessions).toBe(0);
    expect(running?.counts.questions).toBe(0);
  });

  it('logs a dry run as its own event and not retention.done', async () => {
    const { store } = fakeStore({ deleteOtpChallenges: 1 });
    const logs: [string, unknown][] = [];
    await runRetention(
      { store, dryRun: true, log: (event, data) => logs.push([event, data]) },
      NOW,
    );
    expect(logs.map((entry) => entry[0])).toContain('retention.dry_run');
    expect(logs.map((entry) => entry[0])).not.toContain('retention.done');
  });

  it('reports a dry run and does not write an audit row or abort storage', async () => {
    const { store, calls } = fakeStore({ deleteOtpChallenges: 3, listAbandonedUploads: 2 });
    const aborted: string[] = [];
    const storage = {
      abortMultipart: (key: string) => {
        aborted.push(key);
        return Promise.resolve();
      },
    };
    const logs: [string, unknown][] = [];
    const result = await runRetention(
      {
        store,
        storage,
        dryRun: true,
        log: (event, data) => logs.push([event, data]),
      },
      NOW,
    );
    expect(result.otpChallenges).toBe(3);
    expect(calls.some((call) => call.method === 'recordRetentionRun')).toBe(false);
    expect(aborted).toEqual([]);
    expect(logs.map((entry) => entry[0])).toContain('retention.dry_run');
    expect(JSON.stringify(logs)).toContain('"otpChallenges":3');
  });

  it('logs one summary line of counts on success', async () => {
    const { store } = fakeStore({ deleteOtpChallenges: 1 });
    const logs: [string, unknown][] = [];
    await runRetention({ store, log: (e, d) => logs.push([e, d]) }, NOW);
    expect(logs).toEqual([['retention.done', expect.objectContaining({ otpChallenges: 1 })]]);
  });

  it('does not return until the audit insert has finished', async () => {
    const { store } = fakeStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = false;
    let inserted = false;
    store.recordRetentionRun = () => {
      reached = true;
      return gate.then(() => {
        inserted = true;
      });
    };
    let settled = false;
    const pending = runRetention({ store }, NOW).then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    for (let i = 0; i < 10000 && !reached; i += 1) await Promise.resolve();
    expect(reached).toBe(true);
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(inserted).toBe(false);
    release();
    await pending;
    expect(inserted).toBe(true);
    expect(settled).toBe(true);
  });

  it('logs retention.audit_failed with the error class and rejects when the insert throws', async () => {
    const { store, calls } = fakeStore({ deleteOtpChallenges: 4 });
    const secret = 'buyer@example.test secret-audit';
    store.recordRetentionRun = () => Promise.reject(new Error(secret));
    const logs: [string, unknown][] = [];
    await expect(
      runRetention({ store, log: (event, data) => logs.push([event, data]) }, NOW),
    ).rejects.toMatchObject({ name: 'RetentionAuditError' });
    expect(calls.some((call) => call.method === 'deleteOtpChallenges')).toBe(true);
    expect(logs).toEqual([['retention.audit_failed', { error: 'Error', phase: 'finish' }]]);
    expect(JSON.stringify(logs)).not.toContain(secret);
    expect(JSON.stringify(logs)).not.toContain('buyer@example.test');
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
      return Promise.resolve({ content: 1, clocks: 0 });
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
      return Promise.resolve({ content: 0, clocks: 0 });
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
      return Promise.resolve({ content: concern === 'questions' ? 500 : 1, clocks: 0 });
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

  it('stores an overdue backlog as Error', async () => {
    const { store } = fakeStore();
    store.observeBuyerBacklog = () =>
      Promise.resolve([{ concern: 'briefs', leftover: 2, oldest: NOW - 90 * DAY - DAY - 1 }]);
    let audit: RetentionRunAudit | undefined;
    store.recordRetentionRun = (row) => {
      audit = row;
      return Promise.resolve();
    };
    await expect(runRetention({ store }, NOW)).rejects.toThrow(/buyerRoom/);
    expect(audit?.outcome).toBe('Error');
  });

  it('stores a budget skip as Error', async () => {
    const { store } = fakeStore();
    let audit: RetentionRunAudit | undefined;
    store.recordRetentionRun = (row) => {
      audit = row;
      return Promise.resolve();
    };
    await expect(
      runRetention(
        {
          store,
          buyerPurge: () =>
            Promise.resolve({
              issued: 890,
              skipped: true,
              overdue: false,
              backlog: [],
              counts: { questions: 0, entries: 0, opens: 0, briefs: 0, clocks: 0 },
              error: null,
            }),
        },
        NOW,
      ),
    ).rejects.toThrow(/buyerRoom/);
    expect(audit?.outcome).toBe('Error');
  });

  it('keeps counts from concerns that committed when a later concern throws', async () => {
    const { store } = fakeStore();
    store.purgeBuyerConcern = (concern) => {
      if (concern === 'entries') return Promise.reject(new Error('entries-down'));
      return Promise.resolve({ content: concern === 'questions' ? 4 : 0, clocks: 1 });
    };
    let audit: RetentionRunAudit | undefined;
    store.recordRetentionRun = (row) => {
      audit = row;
      return Promise.resolve();
    };
    await expect(runRetention({ store }, NOW)).rejects.toThrow(/buyerRoom/);
    expect(audit?.counts.questions).toBe(4);
    expect(audit?.counts.clocks).toBe(1);
    expect(audit?.outcome).not.toBe('ok');
    expect(JSON.stringify(audit)).not.toContain('entries-down');
  });

  it('names the buyer purge as global: the store has no tenant column', () => {
    const source = readFileSync(
      new URL('../../db/src/retention-store.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toContain('tenant_id');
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

  it('does not start the buyer purge once 898 statements are already issued', async () => {
    const { store, calls } = fakeStore();
    const logs: [string, unknown][] = [];
    await purgeBuyerRoomRecords(store, NOW, 899, (e, d) => logs.push([e, d]));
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
      deleteScopeDecisions: big,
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
    // The run opens one audit row, checkpoints the counts, then writes the outcome.
    const statements = 1 + calls.length + concerns.length;
    expect(statements).toBe(982);
    expect(statements).toBeLessThanOrEqual(STATEMENT_HARD_STOP + 3 + MAX_BATCHES_PER_TABLE);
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
      deleteScopeDecisions: big,
      listAbandonedUploads: big,
    });
    await runRetention({ store }, NOW);
    const concerns = calls.filter((c) => c.method === 'purgeBuyerConcern');
    const observes = calls.filter((c) => c.method === 'observeBuyerBacklog');
    expect(concerns).toHaveLength(4);
    expect(calls.filter((call) => call.method === 'purgeUnsavedClocks')).toHaveLength(1);
    expect(observes).toHaveLength(1);
    const statements = 1 + calls.length + concerns.length;
    expect(statements).toBe(982);
    expect(statements).toBeLessThanOrEqual(STATEMENT_HARD_STOP + 3 + MAX_BATCHES_PER_TABLE);
  });

  it('counts 982 statements without storage (including scope decisions) and pins the hard stop at 908', async () => {
    expect(STATEMENT_HARD_STOP).toBe(908);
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
      deleteScopeDecisions: big,
      listAbandonedUploads: big,
    });
    await runRetention({ store }, NOW);
    const concerns = calls.filter((call) => call.method === 'purgeBuyerConcern');
    // Settings read, plus one extra statement for the second delete inside each concern,
    // plus the opening insert, the count checkpoint, and the outcome update.
    const statements = 1 + calls.length + concerns.length;
    expect(statements).toBe(982);
    expect(statements).toBeLessThanOrEqual(STATEMENT_HARD_STOP + 3 + MAX_BATCHES_PER_TABLE);
  });
});

describe('buyer room purge notice', () => {
  it('does not claim a daily job in every environment', () => {
    expect(BUYER_ROOM_PURGE_NOTICE).toMatch(/do not schedule/i);
    expect(BUYER_ROOM_PURGE_NOTICE).not.toMatch(/daily scheduled job/);
    expect(BUYER_ROOM_PURGE_NOTICE).not.toMatch(/\bautomated\b/i);
  });

  it('keeps the production cron and leaves dev and e2e unscheduled', () => {
    const wrangler = readFileSync(
      new URL('../../../apps/api/wrangler.jsonc', import.meta.url),
      'utf8',
    );
    expect(wrangler).toContain('"crons": ["0 3 * * *"]');
    const dev = wrangler.slice(wrangler.indexOf('"dev"'));
    const e2eAt = dev.indexOf('"e2e"');
    expect(dev.slice(0, e2eAt)).toContain('"crons": []');
    expect(dev.slice(e2eAt)).toContain('"crons": []');
    expect(dev.slice(e2eAt)).not.toContain('0 3 * * *');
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
    expect(page).toContain('scope_decisions');
    expect(page).toContain('computed_at');
    expect(page).toContain('902 days');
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
