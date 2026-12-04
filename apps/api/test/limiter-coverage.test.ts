import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { McpCallResult, McpProbeResult } from '@vision/core';
import { newId, newShareToken, SEARCH_PER_MINUTE, SHARE_CREATE_PER_HOUR } from '@vision/core';
import { shares, videos } from '@vision/db';
import { createApp } from '../src/app.js';
import type { AppDeps } from '../src/deps.js';
import { KNOWLEDGE_UPLOADS_PER_MINUTE } from '../src/routes/admin-knowledge.js';
import { call, signedIn, testDeps } from './helpers.js';
import { call as sendForm, knowledgeForm } from './knowledge-helpers.js';

/**
 * S6-9. These routes do not call the limiter yet. A caller who passes the existing budget must get
 * 429; a normal burst must not. Connection tests, knowledge uploads and grant mints use the search
 * budget (60 per minute). Privacy export and erase use the screening-creation budget (30 per hour).
 */
const START = 1_700_000_000_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const VIEWER_COOKIE = '__Host-vision_viewer';

function mutableClock() {
  return {
    t: START,
    now() {
      return this.t;
    },
  };
}

function countingProbe() {
  let calls = 0;
  return {
    calls: () => calls,
    mcp: {
      async probe(): Promise<McpProbeResult> {
        calls += 1;
        return { outcome: 'success', tools: ['search'], elapsedMs: 1 };
      },
      async call(): Promise<McpCallResult> {
        return { outcome: 'failed', errorClass: 'unreachable' };
      },
    },
  };
}

async function reset() {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((object) => object.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'mcp_test_results',
      'mcp_connections',
      'mcp_allowlist',
      'knowledge_chunks',
      'item_versions',
      'source_items',
      'knowledge_sources',
      'notifications',
      'audit_log',
      'dev_outbox',
      'rate_limits',
      'otp_challenges',
      'view_events',
      'view_stats',
      'viewer_sessions',
      'viewers',
      'share_recipients',
      'share_items',
      'shares',
      'video_analysis',
      'search_chunks',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  ]);
}

beforeEach(reset);

async function expectBudget(
  limit: number,
  success: number,
  send: () => Promise<Response> | Response,
  advance: () => void,
  other: () => Promise<Response> | Response,
) {
  for (let i = 0; i < limit; i += 1) {
    const res = await send();
    expect(res.status, `hit ${i + 1}`).toBe(success);
  }
  const blocked = await send();
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get('retry-after')).not.toBeNull();
  expect(await blocked.json()).toMatchObject({
    error: { code: 'rate_limited', message: 'Too many requests' },
  });
  expect((await other()).status).toBe(success);
  advance();
  expect((await send()).status).toBe(success);
}

describe('POST /api/admin/connections/:id/test', () => {
  it('allows 60 tests a minute; the 61st is 429, and the probe is not called', async () => {
    const clock = mutableClock();
    const probe = countingProbe();
    const deps = testDeps({ clock, mcp: probe.mcp });
    const app = createApp(deps);
    const admin = await signedIn(deps, 'admin');
    const other = await signedIn(deps, 'admin');
    expect(
      (
        await call(app, 'POST', '/api/admin/connections/allowlist', {
          cookie: admin.cookie,
          json: { origin: 'https://wiki.example.com' },
        })
      ).status,
    ).toBe(201);
    const created = await call(app, 'POST', '/api/admin/connections', {
      cookie: admin.cookie,
      json: {
        name: 'Example wiki',
        description: 'Synthetic wiki for tests',
        serverType: 'outline',
        serverUrl: 'https://wiki.example.com/mcp',
        authMethod: 'token',
        token: 'synthetic-token-never-shown-0123456789',
        permission: 'read_only',
        clientFacingAllowed: false,
        dataSources: ['case_studies'],
        allowedUses: ['meeting_prep'],
        responsibleUserId: admin.user.id,
        active: true,
      },
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    const test = (cookie: string) =>
      call(app, 'POST', `/api/admin/connections/${id}/test`, { cookie });

    await expectBudget(
      SEARCH_PER_MINUTE,
      200,
      () => test(admin.cookie),
      () => {
        clock.t += MINUTE_MS;
      },
      () => test(other.cookie),
    );
    expect(probe.calls()).toBe(SEARCH_PER_MINUTE + 2);
    expect((await call(app, 'GET', '/api/search?q=invoice', { cookie: admin.cookie })).status).toBe(
      200,
    );
  }, 20_000);
});

describe('POST /api/admin/knowledge/items', () => {
  function upload(app: ReturnType<typeof createApp>, cookie: string, n: number) {
    const text = `Synthetic harbour note number ${n} for the batch.\n`;
    return sendForm(app, 'POST', '/api/admin/knowledge/items', {
      cookie,
      body: knowledgeForm(new TextEncoder().encode(text), `note-${n}.txt`, {
        title: `Synthetic note ${n}`,
        kind: 'proposal',
        label: 'sales_knowledge',
        confidentiality: 'internal',
      }),
    });
  }

  it('accepts a 20-file batch without a 429', async () => {
    const deps = testDeps();
    const app = createApp(deps);
    const admin = await signedIn(deps, 'admin');
    for (let i = 0; i < 20; i += 1) {
      const res = await upload(app, admin.cookie, i);
      expect(res.status, `file ${i + 1}`).toBe(201);
    }
  }, 20_000);

  it('allows 20 uploads a minute; the 21st is 429', async () => {
    const clock = mutableClock();
    const deps = testDeps({ clock });
    const app = createApp(deps);
    const admin = await signedIn(deps, 'admin');
    const other = await signedIn(deps, 'admin');
    let n = 0;
    await expectBudget(
      KNOWLEDGE_UPLOADS_PER_MINUTE,
      201,
      () => upload(app, admin.cookie, n++),
      () => {
        clock.t += MINUTE_MS;
      },
      () => upload(app, other.cookie, n++),
    );
  }, 60_000);
});

describe('privacy export and erase', () => {
  const email = 'ada.subject@client.com';

  async function world() {
    const clock = mutableClock();
    const deps = testDeps({ clock });
    const app = createApp(deps);
    const admin = await signedIn(deps, 'admin');
    const other = await signedIn(deps, 'admin');
    return { clock, app, admin, other };
  }

  it('allows 30 exports an hour; the 31st is 429', async () => {
    const { clock, app, admin, other } = await world();
    const send = (cookie: string) =>
      call(app, 'POST', '/api/admin/privacy/export', { cookie, json: { email } });
    await expectBudget(
      SHARE_CREATE_PER_HOUR,
      200,
      () => send(admin.cookie),
      () => {
        clock.t += HOUR_MS;
      },
      () => send(other.cookie),
    );
  }, 20_000);

  it('allows 30 erases an hour; the 31st is 429', async () => {
    const { clock, app, admin, other } = await world();
    const send = (cookie: string) =>
      call(app, 'POST', '/api/admin/privacy/erase', {
        cookie,
        json: { email, confirm: email },
      });
    await expectBudget(
      SHARE_CREATE_PER_HOUR,
      200,
      () => send(admin.cookie),
      () => {
        clock.t += HOUR_MS;
      },
      () => send(other.cookie),
    );
  }, 20_000);
});

describe('playback-grant minting', () => {
  async function seedPublished(deps: AppDeps, ownerId: string) {
    const videoId = newId(START);
    const versionId = newId(START);
    const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
    await videos.createWithFirstVersion(deps.db, {
      videoId,
      versionId,
      title: 'Synthetic two-hour playback',
      sourceKey: `videos/${videoId}/a.mp4`,
      sourceSize: 1,
      sourceName: 'a.mp4',
      createdBy: ownerId,
      at: START,
    });
    await env.DB.prepare(
      `UPDATE video_versions SET status = 'ready', hls_prefix = ?, poster_key = ?, duration_ms = ? WHERE id = ?`,
    )
      .bind(hlsPrefix, `posters/${videoId}.jpg`, 2 * 60 * 60 * 1000, versionId)
      .run();
    await env.DB.prepare(
      `UPDATE videos SET status = 'published', section = 'customers', published_version_id = ?, published_at = ? WHERE id = ?`,
    )
      .bind(versionId, START, videoId)
      .run();
    return { videoId, versionId };
  }

  async function seedShare(deps: AppDeps, ownerId: string, videoId: string, recipients: string[]) {
    const { token, tokenHash } = await newShareToken();
    const id = await shares.createScreening(deps.db, {
      tokenHash,
      createdBy: ownerId,
      title: 'Synthetic screening',
      message: 'Have a look',
      expiresAt: START + 30 * 86_400_000,
      watermark: false,
      createdAt: START,
      videoIds: [videoId],
      recipients,
      audits: [],
    });
    return { id, token };
  }

  async function viewerCookie(app: ReturnType<typeof createApp>, token: string, email: string) {
    const requested = await call(app, 'POST', `/api/public/s/${token}/otp/request`, {
      json: { email },
      headers: { 'CF-Connecting-IP': '203.0.113.10' },
    });
    expect(requested.status).toBe(202);
    const mail = await env.DB.prepare(
      'SELECT text FROM dev_outbox WHERE to_email = ? ORDER BY rowid DESC',
    )
      .bind(email)
      .first<{ text: string }>();
    const code = /\b(\d{6})\b/.exec(mail?.text ?? '')?.[1];
    if (!code) throw new Error(`no code mailed to ${email}`);
    const verified = await call(app, 'POST', `/api/public/s/${token}/otp/verify`, {
      json: { email, code },
      headers: { 'CF-Connecting-IP': '203.0.113.10' },
    });
    expect(verified.status).toBe(200);
    const match = new RegExp(`${VIEWER_COOKIE}=([^;]*)`).exec(
      verified.headers.get('set-cookie') ?? '',
    );
    if (!match?.[1]) throw new Error('no viewer cookie');
    return `${VIEWER_COOKIE}=${match[1]}`;
  }

  async function world() {
    const clock = mutableClock();
    const deps = testDeps({ clock });
    const app = createApp(deps);
    const member = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    const admin = await signedIn(deps, 'admin');
    const otherAdmin = await signedIn(deps, 'admin');
    const video = await seedPublished(deps, member.user.id);
    const share = await seedShare(deps, member.user.id, video.videoId, [
      'ada.viewer@client.com',
      'bea.viewer@client.com',
    ]);
    const ada = await viewerCookie(app, share.token, 'ada.viewer@client.com');
    const bea = await viewerCookie(app, share.token, 'bea.viewer@client.com');
    return { clock, app, member, other, admin, otherAdmin, video, share, ada, bea };
  }

  it('allows 60 staff grants a minute; the 61st is 429 and search still runs', async () => {
    const { clock, app, member, other, video } = await world();
    const send = (cookie: string) =>
      call(app, 'POST', `/api/videos/${video.videoId}/playback-grant`, { cookie });
    await expectBudget(
      SEARCH_PER_MINUTE,
      200,
      () => send(member.cookie),
      () => {
        clock.t += MINUTE_MS;
      },
      () => send(other.cookie),
    );
    expect(
      (await call(app, 'GET', '/api/search?q=invoice', { cookie: member.cookie })).status,
    ).toBe(200);
  }, 20_000);

  it('allows 60 admin preview grants a minute; the 61st is 429', async () => {
    const { clock, app, admin, otherAdmin, video } = await world();
    const send = (cookie: string) =>
      call(app, 'POST', `/api/admin/versions/${video.versionId}/playback-grant`, { cookie });
    await expectBudget(
      SEARCH_PER_MINUTE,
      200,
      () => send(admin.cookie),
      () => {
        clock.t += MINUTE_MS;
      },
      () => send(otherAdmin.cookie),
    );
  }, 20_000);

  it('allows 60 viewer grants a minute; the 61st is 429', async () => {
    const { clock, app, video, share, ada, bea } = await world();
    const send = (cookie: string) =>
      call(app, 'POST', `/api/public/s/${share.token}/videos/${video.videoId}/playback-grant`, {
        cookie,
      });
    await expectBudget(
      SEARCH_PER_MINUTE,
      200,
      () => send(ada),
      () => {
        clock.t += MINUTE_MS;
      },
      () => send(bea),
    );
  }, 20_000);
});
