import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ROLE_IDS } from '@vision/core';
import { access, adminUsers, createDb, users, type AuditEntry, type Db } from '../src/index.js';

const db: Db = createDb(env.DB);
const NOW = 1_700_000_000_000;

beforeEach(async () => {
  await env.DB.batch(
    [
      'audit_log',
      'sessions',
      'share_items',
      'shares',
      'viewers',
      'view_events',
      'view_stats',
      'video_customers',
      'video_use_cases',
      'search_chunks',
      'detections',
      'video_analysis',
      'source_files',
      'uploads',
      'video_versions',
      'videos',
      'user_roles',
      'users',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
});

function entry(actorId: string, targetId: string, at: number): AuditEntry {
  return {
    actorType: 'user',
    actorId,
    action: 'user.role_change',
    targetType: 'user',
    targetId,
    metadata: {},
    at,
  };
}

async function roundTrip(
  target: {
    id: string;
    role: 'admin' | 'member';
    disabledAt: number | null;
    email: string;
  },
  actorId: string,
) {
  const promoted = await adminUsers.changeUser(
    db,
    target,
    { role: 'admin' },
    NOW,
    actorId,
    'bootstrap@mantu.com',
    [entry(actorId, target.id, NOW)],
    () => entry(actorId, target.id, NOW),
  );
  expect(promoted).toBe('ok');
  const demoted = await adminUsers.changeUser(
    db,
    { ...target, role: 'admin' },
    { role: 'member' },
    NOW + 1,
    actorId,
    'bootstrap@mantu.com',
    [entry(actorId, target.id, NOW + 1)],
    () => entry(actorId, target.id, NOW + 1),
  );
  expect(demoted).toBe('ok');
}

async function audits(userId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.role_change' AND target_id = ?`,
  )
    .bind(userId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

describe('changeUser', () => {
  it('returns a person with no role to no role, and writes both audits', async () => {
    const actor = await users.create(db, {
      email: 'ada@mantu.com',
      role: 'admin',
      createdAt: NOW,
    });
    const plain = await users.create(db, {
      email: 'plain@mantu.com',
      role: 'member',
      createdAt: NOW,
    });
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(plain.id).run();

    await roundTrip(plain, actor.id);

    expect(await access.roleIdsForUser(db, plain.id)).toEqual([]);
    const sections = await access.sectionsForUser(db, plain.id);
    expect(sections).not.toContain('videos');
    expect(sections).not.toContain('shares');
    expect(await audits(plain.id)).toBe(2);
  });

  it.each([
    ['Bid manager', ROLE_IDS.bidManager],
    ['Bid contributor', ROLE_IDS.bidContributor],
    ['Director', ROLE_IDS.director],
  ])('keeps %s, including Knowledge, and does not add Manager', async (_name, roleId) => {
    const actor = await users.create(db, {
      email: 'ada@mantu.com',
      role: 'admin',
      createdAt: NOW,
    });
    const bidder = await users.create(db, {
      email: 'bids@mantu.com',
      role: 'member',
      createdAt: NOW,
    });
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(bidder.id).run();
    await env.DB.prepare('INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)')
      .bind(bidder.id, roleId, NOW)
      .run();

    await roundTrip(bidder, actor.id);

    expect(await access.roleIdsForUser(db, bidder.id)).toEqual([roleId]);
    const sections = await access.sectionsForUser(db, bidder.id);
    expect(sections).toContain('bid');
    expect(sections).toContain('knowledge');
    expect(sections).not.toContain('videos');
    expect(sections).not.toContain('shares');
    expect(await audits(bidder.id)).toBe(2);
  });
});
