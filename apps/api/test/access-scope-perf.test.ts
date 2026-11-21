import { env } from 'cloudflare:test';
import type { D1PreparedStatement } from '@cloudflare/workers-types';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, users } from '@vision/db';
import { ensureScope } from '../src/access-scope.js';

const AT = 1_700_000_000_000;

function countingDatabase(inner: D1Database) {
  const queries: string[] = [];
  const database = {
    prepare(sql: string) {
      queries.push(sql);
      return inner.prepare(sql);
    },
    batch: (statements: D1PreparedStatement[]) => inner.batch(statements),
    exec: (sql: string) => inner.exec(sql),
  } as D1Database;
  return { database, queries };
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM scope_reviews'),
    env.DB.prepare('DELETE FROM scope_decisions'),
    env.DB.prepare('DELETE FROM access_scopes'),
    env.DB.prepare('DELETE FROM access_region_map'),
    env.DB.prepare('DELETE FROM audit_log'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM user_roles'),
    env.DB.prepare('DELETE FROM users'),
  ]);
});

describe('ensureScope fresh cache', () => {
  it('does not recompute when the cached scope is still inside its ttl', async () => {
    const counted = countingDatabase(env.DB);
    const db = createDb(counted.database);
    let signalCalls = 0;
    const user = await users.create(db, {
      email: 'synthetic-scope@example.test',
      role: 'member',
      createdAt: AT,
    });
    const deps = {
      db,
      clock: { now: () => AT },
      scopeSignals: {
        async signalsFor() {
          signalCalls += 1;
          return {
            location: new Set(['paris']),
            team: new Set(['sales-fr']),
            powerbi: new Set(['emea-report']),
          };
        },
      },
    };

    counted.queries.length = 0;
    const started = performance.now();
    const first = await ensureScope(deps, user.id);
    const firstMs = performance.now() - started;
    const firstQueries = counted.queries.length;

    counted.queries.length = 0;
    const againAt = performance.now();
    const second = await ensureScope(deps, user.id);
    const secondMs = performance.now() - againAt;
    const secondQueries = [...counted.queries];

    expect(second.regions).toEqual(first.regions);
    expect(second.expiresAt).toBe(first.expiresAt);
    expect(
      {
        signalCalls,
        secondQueries: secondQueries.length,
        recomputes: secondQueries.some((sql) => /access_region_map|user_roles/.test(sql)),
      },
      `first=${firstQueries} (${firstMs.toFixed(1)}ms) second=${secondQueries.length} (${secondMs.toFixed(1)}ms)\n${secondQueries.join('\n')}`,
    ).toEqual({ signalCalls: 1, secondQueries: expect.any(Number), recomputes: false });
    expect(secondQueries.length).toBeLessThanOrEqual(4);
  });
});
