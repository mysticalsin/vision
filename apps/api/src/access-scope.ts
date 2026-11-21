import {
  AppError,
  SCOPE_TTL_MS,
  newId,
  scopeForAccount,
  type ScopeResult,
  type ScopeSignals,
} from '@vision/core';
import { access, recordAudit, users } from '@vision/db';
import type { AppDeps } from './deps.js';

type ScopeDeps = Pick<AppDeps, 'db' | 'clock' | 'scopeSignals'>;

export interface ScopeView {
  regions: 'all' | string[];
  director: boolean;
  missing: boolean;
  conflicts: boolean;
  reason: string | null;
  expiresAt: number;
}

function signalLists(signals: ScopeSignals | null) {
  const list = (values: ReadonlySet<string> | null | undefined) =>
    values == null ? null : [...values].sort();
  return {
    location: list(signals?.location),
    team: list(signals?.team),
    powerbi: list(signals?.powerbi),
  };
}

async function compute(deps: ScopeDeps, user: { id: string; email: string }, now: number) {
  const admin = await access.holdsAdmin(deps.db, user.id);
  const mapping = await access.latestMapping(deps.db);
  const signals =
    admin || deps.scopeSignals === undefined ? null : await deps.scopeSignals.signalsFor(user);
  const result = scopeForAccount({ admin, signals, mapping, now });
  return { result, mapping, signals, admin };
}

async function withException(
  deps: ScopeDeps,
  userId: string,
  result: ScopeResult,
  expiresAt: number,
  now: number,
): Promise<ScopeView> {
  const exception = await access.activeException(deps.db, userId, now);
  const regions =
    result.regions === 'all' || !exception
      ? result.regions === 'all'
        ? 'all'
        : [...result.regions]
      : [...new Set([...result.regions, ...exception.regions])].sort();
  const covered = exception !== null && result.regions !== 'all';
  return {
    regions,
    director: result.director,
    missing: covered ? false : result.missing,
    conflicts: covered ? false : result.conflicts,
    reason: covered ? null : result.reason,
    expiresAt,
  };
}

/** One audit row per review, the first time its exception is past the expiry. */
export async function auditExpiredExceptions(deps: ScopeDeps, now: number): Promise<void> {
  const rows = await access.expiredExceptions(deps.db, now);
  for (const row of rows) {
    if (await access.exceptionAudited(deps.db, row.id)) continue;
    await recordAudit(deps.db, {
      actorType: 'system',
      action: 'access.exception_expire',
      targetType: 'scope_review',
      targetId: row.id,
      metadata: {
        userId: row.userId,
        regions: row.exceptionRegions,
        why: 'The exception reached its expiry',
      },
      at: now,
    });
  }
}

function scopeKey(result: {
  regions: 'all' | readonly string[];
  director: boolean;
  missing: boolean;
  conflicts: boolean;
  reason: string | null;
}): string {
  const regions = result.regions === 'all' ? 'all' : [...result.regions].sort().join('\0');
  return `${regions}|${result.director}|${result.missing}|${result.conflicts}|${result.reason ?? ''}`;
}

/**
 * A cache that has not expired is returned as stored, including when every account is
 * recomputed. An expired cache is derived again. If that fails, the denial stands: a
 * fresh cache already returned above. A result that matches the last decision is not
 * written again.
 */
export async function ensureScope(deps: ScopeDeps, userId: string): Promise<ScopeView> {
  const user = await users.findById(deps.db, userId);
  if (!user || user.disabledAt !== null) {
    throw new AppError('forbidden', 'Access could not be confirmed');
  }
  const now = deps.clock.now();
  const cached = await access.readScope(deps.db, userId);
  if (cached !== null && cached.expiresAt > now) {
    const previous = await access.latestDecision(deps.db, userId);
    return withException(
      deps,
      userId,
      previous ?? {
        regions: cached.regions,
        director: cached.director,
        missing: false,
        conflicts: false,
        reason: null,
      },
      cached.expiresAt,
      now,
    );
  }
  await auditExpiredExceptions(deps, now);
  try {
    const { result, mapping, signals, admin } = await compute(deps, user, now);
    const previous = await access.latestDecision(deps.db, userId);
    const changed = previous === null || scopeKey(previous) !== scopeKey(result);
    const stale = cached === null || cached.expiresAt <= now;
    if (changed || stale) {
      await access.writeScope(deps.db, userId, result, now, SCOPE_TTL_MS);
    }
    if (changed) {
      await access.writeDecision(deps.db, {
        id: newId(now),
        userId,
        inputs: { ...signalLists(signals), admin },
        mappingVersion: mapping.version,
        result,
        reason: result.reason,
        at: now,
      });
      if (result.reason) {
        await access.openReview(deps.db, userId, result.reason, now, newId(now + 1));
      }
    }
    const expiresAt =
      cached && cached.expiresAt > now && !changed ? cached.expiresAt : now + SCOPE_TTL_MS;
    return withException(deps, userId, result, expiresAt, now);
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (cached && cached.expiresAt > now) {
      return withException(
        deps,
        userId,
        {
          regions: cached.regions,
          director: cached.director,
          missing: false,
          conflicts: false,
          reason: null,
        },
        cached.expiresAt,
        now,
      );
    }
    throw new AppError('forbidden', 'Access could not be confirmed');
  }
}

export async function recomputeAll(deps: ScopeDeps): Promise<void> {
  for (const id of await access.listUserIds(deps.db)) {
    try {
      await ensureScope(deps, id);
    } catch {
      // The cache is left as it is. An expired one is denied on the next read.
    }
  }
}
