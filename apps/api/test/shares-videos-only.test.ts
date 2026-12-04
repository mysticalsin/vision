import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { BID_PATHS, newId } from '@vision/core';
import { createDb, videos } from '@vision/db';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const ROLE_ID = 'role_videos_only_gate';
const db = createDb(env.DB);

const FORBIDDEN = {
  error: { code: 'forbidden', message: 'You do not have access to do that.' },
};
const NOT_FOUND = { error: { code: 'not_found', message: 'Screening not found' } };
const BID_NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

const TABLES = [
  'notifications',
  'audit_log',
  'dev_outbox',
  'view_events',
  'view_stats',
  'viewer_sessions',
  'assumption_entries',
  'calculator_opens',
  'champion_briefs',
  'buyer_content_clock',
  'proof_bindings',
  'problem_templates',
  'share_questions',
  'viewers',
  'share_recipients',
  'share_items',
  'shares',
] as const;

interface World {
  app: ReturnType<typeof testApp>;
  cookie: string;
  videoId: string;
  shareId: string;
  questionId: string;
  viewerId: string;
}

const world = {} as World;

async function fingerprint(): Promise<string> {
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
    counts[table] = row?.n ?? 0;
  }
  const shares = await env.DB.prepare(
    `SELECT id, title, expires_at, revoked_at, named_ack_at FROM shares ORDER BY id`,
  ).all();
  const questions = await env.DB.prepare(
    `SELECT id, status, answer, answered_at FROM share_questions ORDER BY id`,
  ).all();
  return JSON.stringify({ counts, shares: shares.results, questions: questions.results });
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare('DELETE FROM video_customers'),
    env.DB.prepare('DELETE FROM customers'),
    env.DB.prepare('DELETE FROM video_versions'),
    env.DB.prepare('DELETE FROM videos'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM users'),
    env.DB.prepare('DELETE FROM roles WHERE id = ?').bind(ROLE_ID),
  ]);

  const deps = testDeps({ clock: { now: () => START } });
  const app = testApp(deps);
  const member = await signedIn(deps, 'member');
  const videoId = newId(START);
  const versionId = newId(START);
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: 'Invoice matching',
    sourceKey: `videos/${videoId}/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: member.user.id,
    at: START,
  });
  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', poster_key = 'p', duration_ms = 90000 WHERE id = ?`,
  )
    .bind(versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = 'published', section = 'customers', published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(versionId, START, videoId)
    .run();

  const created = await call(app, 'POST', '/api/shares', {
    cookie: member.cookie,
    json: {
      videoIds: [videoId],
      recipients: ['buyer@client.example'],
      expiry: { kind: 'days', days: 7 },
      watermark: true,
      title: 'Owned screening',
    },
  });
  const createdText = await created.text();
  expect(created.status, createdText).toBe(201);
  const { id: shareId } = JSON.parse(createdText) as { id: string };

  const viewerId = newId(START);
  const questionId = newId(START);
  await env.DB.prepare(
    `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
     VALUES (?, ?, 'buyer@client.example', 'client.example', 'invited', ?, ?)`,
  )
    .bind(viewerId, shareId, START, START)
    .run();
  await env.DB.prepare(
    `INSERT INTO share_questions (id, share_id, viewer_id, body, status, created_at)
     VALUES (?, ?, ?, 'What changed?', 'open', ?)`,
  )
    .bind(questionId, shareId, viewerId, START)
    .run();

  await env.DB.prepare(
    `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES (?, 'Videos only', 0, ?, ?)`,
  )
    .bind(ROLE_ID, START, START)
    .run();
  await env.DB.prepare(`INSERT INTO role_sections (role_id, section) VALUES (?, 'videos')`)
    .bind(ROLE_ID)
    .run();
  await env.DB.prepare(`DELETE FROM user_roles WHERE user_id = ?`).bind(member.user.id).run();
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)`,
  )
    .bind(member.user.id, ROLE_ID, START)
    .run();

  const me = await call(app, 'GET', '/api/me', { cookie: member.cookie });
  expect(me.status).toBe(200);
  expect(((await me.json()) as { user: { sections: string[] } }).user.sections).toEqual(['videos']);

  world.app = app;
  world.cookie = member.cookie;
  world.videoId = videoId;
  world.shareId = shareId;
  world.questionId = questionId;
  world.viewerId = viewerId;
});

const createBody = () => ({
  videoIds: [world.videoId],
  recipients: ['other@client.example'],
  expiry: { kind: 'days', days: 15 },
  watermark: false,
  title: 'Must not be created',
});

/**
 * The twelve staff handlers in apps/api/src/routes/shares.ts.
 * A Videos-only member is denied before any write. `paths` lists every query the handler documents.
 */
const ROUTES: {
  name: string;
  method: string;
  status: number;
  body: typeof FORBIDDEN | typeof NOT_FOUND;
  paths: (w: World) => string[];
  json?: (w: World) => unknown;
}[] = [
  {
    name: 'GET /api/shares/preflight',
    method: 'GET',
    status: 403,
    body: FORBIDDEN,
    paths: (w) => [`/api/shares/preflight?videos=${w.videoId}`],
  },
  {
    name: 'POST /api/shares',
    method: 'POST',
    status: 403,
    body: FORBIDDEN,
    paths: () => ['/api/shares'],
    json: () => createBody(),
  },
  {
    name: 'GET /api/shares',
    method: 'GET',
    status: 403,
    body: FORBIDDEN,
    paths: () => ['/api/shares?scope=mine&status=active', '/api/shares?scope=all'],
  },
  {
    name: 'GET /api/shares/:id',
    method: 'GET',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}`],
  },
  {
    name: 'GET /api/shares/:id/link',
    method: 'GET',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}/link`],
  },
  {
    name: 'PATCH /api/shares/:id',
    method: 'PATCH',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}`],
    json: () => ({ expiry: { kind: 'never' } }),
  },
  {
    name: 'POST /api/shares/:id/revoke',
    method: 'POST',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}/revoke`],
  },
  {
    name: 'GET /api/shares/:id/questions',
    method: 'GET',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}/questions`],
  },
  {
    name: 'POST /api/shares/:id/questions/:questionId/answer',
    method: 'POST',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}/questions/${w.questionId}/answer`],
    json: () => ({ answer: 'Must not stick' }),
  },
  {
    name: 'POST /api/shares/:id/problem-template',
    method: 'POST',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}/problem-template`],
    json: () => ({
      name: 'Cost',
      statement: 'It costs too much',
      assumptions: [{ id: 'hours', name: 'Hours', unit: 'h', min: 1, max: 10 }],
    }),
  },
  {
    name: 'POST /api/shares/:id/problem-proof',
    method: 'POST',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}/problem-proof`],
    json: (w) => ({ videoId: w.videoId }),
  },
  {
    name: 'POST /api/shares/:id/briefs/:viewerId/release',
    method: 'POST',
    status: 404,
    body: NOT_FOUND,
    paths: (w) => [`/api/shares/${w.shareId}/briefs/${w.viewerId}/release`],
  },
  // Without `bid`, every registered bid path is 404. The list is the route table, not a copy of it.
  ...BID_PATHS.map((path) => ({
    name: `GET ${path}`,
    method: 'GET',
    status: 404,
    body: BID_NOT_FOUND,
    paths: () => [path],
  })),
];

describe('videos-only member on staff share routes', () => {
  it('lists the eight registered bid paths', () => {
    expect(BID_PATHS).toHaveLength(8);
  });

  it.each(ROUTES)('$name returns $status and writes nothing', async (route) => {
    const before = await fingerprint();
    for (const path of route.paths(world)) {
      const res = await call(world.app, route.method, path, {
        cookie: world.cookie,
        ...(route.json ? { json: route.json(world) } : {}),
      });
      expect(res.status, path).toBe(route.status);
      expect(await res.json(), path).toEqual(route.body);
      expect(await fingerprint(), path).toBe(before);
    }
  });
});
