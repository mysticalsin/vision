import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId, questionCutoff, runQuestionPurge } from '@vision/core';
import {
  createDb,
  createQuestionPurgeStore,
  schema,
  shares,
  users,
  type Db,
} from '../src/index.js';

const db: Db = createDb(env.DB);
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const SECRET = 'the buyer asked about pricing';
const REPLY = 'we replied with the rate card';

beforeEach(async () => {
  await env.DB.batch(
    [
      'share_questions',
      'view_events',
      'viewer_consents',
      'viewers',
      'share_items',
      'shares',
      'audit_log',
      'videos',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

async function fixture() {
  const owner = await users.create(db, {
    email: 'tony@mantu.com',
    role: 'admin',
    createdAt: NOW,
  });
  const share = await shares.create(db, {
    tokenHash: 'q',
    createdBy: owner.id,
    title: 'Reel',
    expiresAt: null,
    createdAt: NOW,
  });
  const viewerId = newId(NOW);
  await db.insert(schema.viewers).values({
    id: viewerId,
    shareId: share.id,
    email: 'buyer@client.com',
    domain: 'client.com',
    origin: 'invited',
    firstVerifiedAt: NOW,
    lastSeenAt: NOW,
  });
  return { shareId: share.id, viewerId };
}

async function ask(
  shareId: string,
  viewerId: string,
  createdAt: number,
  answer: string | null = null,
) {
  const id = newId(createdAt);
  await db.insert(schema.shareQuestions).values({
    id,
    shareId,
    viewerId,
    body: SECRET,
    answer,
    answeredAt: answer === null ? null : NOW,
    createdAt,
  });
  return id;
}

describe('question purge', () => {
  it('bounds each delete and stops when nothing expired is left', async () => {
    const { shareId, viewerId } = await fixture();
    const kept = await ask(shareId, viewerId, NOW - (89 * DAY + 23 * HOUR));
    await ask(shareId, viewerId, NOW - 90 * DAY - 1, REPLY);
    await ask(shareId, viewerId, NOW - 120 * DAY);
    const store = createQuestionPurgeStore(db);
    const cutoff = questionCutoff(NOW);
    expect(await store.deleteExpiredQuestions(cutoff, 1)).toBe(1);
    expect(await store.deleteExpiredQuestions(cutoff, 1)).toBe(1);
    expect(await store.deleteExpiredQuestions(cutoff, 1)).toBe(0);
    const left = await db.select({ id: schema.shareQuestions.id }).from(schema.shareQuestions);
    expect(left.map((row) => row.id)).toEqual([kept]);
  });

  it('purges expired questions once, records the count, and leaves the rest', async () => {
    const { shareId, viewerId } = await fixture();
    const kept = await ask(shareId, viewerId, NOW - (89 * DAY + 23 * HOUR));
    const aged = await ask(shareId, viewerId, NOW - 90 * DAY - 1, REPLY);
    await ask(shareId, viewerId, NOW - 120 * DAY);
    await db.insert(schema.auditLog).values({
      id: newId(NOW - 1),
      actorType: 'user',
      action: 'share.question_answer',
      metadata: { questionId: aged },
      createdAt: NOW - 1,
    });

    const store = createQuestionPurgeStore(db);
    expect((await runQuestionPurge(store, NOW)).deleted).toBe(2);
    expect((await runQuestionPurge(store, NOW)).deleted).toBe(0);

    const questions = await db.select().from(schema.shareQuestions);
    expect(questions.map((row) => row.id)).toEqual([kept]);
    const viewers = await db.select({ id: schema.viewers.id }).from(schema.viewers);
    expect(viewers.map((row) => row.id)).toEqual([viewerId]);
    const shareRows = await db.select({ id: schema.shares.id }).from(schema.shares);
    expect(shareRows.map((row) => row.id)).toEqual([shareId]);

    const audits = await db.select().from(schema.auditLog);
    expect(audits.find((row) => row.action === 'share.question_answer')?.metadata).toEqual({
      questionId: aged,
    });
    const purge = audits.filter((row) => row.action === 'questions.purge');
    expect(purge.map((row) => row.metadata)).toEqual([{ deleted: 2 }]);
    const dumped = JSON.stringify(audits);
    expect(dumped).not.toContain(SECRET);
    expect(dumped).not.toContain(REPLY);
  });
});
