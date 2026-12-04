import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONSENT_POLICY_VERSION, newId, newShareToken, sha256Hex } from '@vision/core';
import { createDb, shares, videos } from '@vision/db';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

// Synthetic fixtures only: `.example` domains, invented people and stories. No real client, tenant or asset.
const START = 1_700_000_000_000;
const DAY = 86_400_000;
const db = createDb(env.DB);
const clock = { t: START, now: () => clock.t };
const COOKIE = '__Host-vision_viewer';
const BUYER = 'ana.buyer@buyer.example';
const COLLEAGUE = 'ben.colleague@buyer.example';
const ADVISOR = 'cy.advisor@partner.example';
const OUTSIDER = 'dee.outsider@elsewhere.example';

beforeEach(async () => {
  clock.t = START;
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    env.DB.prepare(`DELETE FROM settings WHERE key IN ('rightsGate', 'viewerAnalyticsConsent')`),
    ...[
      'viewer_consents',
      'share_questions',
      'video_rights',
      'notifications',
      'audit_log',
      'dev_outbox',
      'rate_limits',
      'otp_challenges',
      'view_events',
      'view_stats',
      'viewer_sessions',
      'assumption_entries',
      'calculator_opens',
      'champion_briefs',
      'buyer_content_clock',
      'proof_bindings',
      'problem_templates',
      'viewers',
      'share_recipients',
      'share_items',
      'shares',
      'video_analysis',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
});

async function setup() {
  const deps = testDeps({ clock });
  const app = testApp(deps);
  const member = await signedIn(deps, 'member');
  const admin = await signedIn(deps, 'admin');
  return { deps, app, member, admin };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function seedVideo(ctx: Ctx, o: { title?: string; status?: string } = {}) {
  const videoId = newId(START);
  const versionId = newId(START);
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: o.title ?? 'Synthetic story: invoice matching',
    sourceKey: `videos/${videoId}/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.admin.user.id,
    at: START,
  });
  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', hls_prefix = ?, duration_ms = 60000 WHERE id = ?`,
  )
    .bind(`videos/${videoId}/versions/${versionId}/hls/`, versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = ?, section = 'anonymised', published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(o.status ?? 'published', versionId, START, videoId)
    .run();
  return { videoId, versionId };
}

async function seedShare(
  ctx: Ctx,
  videoIds: string[],
  o: { recipients?: string[]; domainLock?: string[] | null } = {},
) {
  const { token, tokenHash } = await newShareToken();
  const id = await shares.createScreening(db, {
    tokenHash,
    createdBy: ctx.member.user.id,
    title: 'Synthetic room',
    message: null,
    expiresAt: START + 30 * DAY,
    createdAt: START,
    videoIds,
    recipients: o.recipients ?? [BUYER],
    domainLock: o.domainLock ?? null,
    audits: [],
  });
  return { id, token };
}

function pub(
  ctx: Ctx,
  method: 'GET' | 'POST',
  token: string,
  path: string,
  o: { json?: unknown; cookie?: string } = {},
) {
  return ctx.app.request(`${ORIGIN}/api/public/s/${token}${path}`, {
    method,
    headers: {
      ...(method === 'POST' ? csrfHeaders : {}),
      ...(o.json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(o.cookie ? { Cookie: o.cookie } : {}),
      'CF-Connecting-IP': '203.0.113.9',
    },
    ...(o.json === undefined ? {} : { body: JSON.stringify(o.json) }),
  });
}

async function latestCode(email: string): Promise<string> {
  const { results } = await env.DB.prepare(
    'SELECT text FROM dev_outbox WHERE to_email = ? ORDER BY rowid',
  )
    .bind(email)
    .all<{ text: string }>();
  const code = /\b(\d{6})\b/.exec(results.at(-1)?.text ?? '')?.[1];
  if (!code) throw new Error(`no code mailed to ${email}`);
  return code;
}

async function verifyAs(ctx: Ctx, token: string, email: string): Promise<string> {
  expect((await pub(ctx, 'POST', token, '/otp/request', { json: { email } })).status).toBe(202);
  const res = await pub(ctx, 'POST', token, '/otp/verify', {
    json: { email, code: await latestCode(email) },
  });
  expect(res.status).toBe(200);
  const m = new RegExp(`${COOKIE}=([^;]*)`).exec(res.headers.get('set-cookie') ?? '');
  return `${COOKIE}=${m?.[1]}`;
}

const count = async (sql: string, ...binds: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...binds)
    .first<{ n: number }>())!.n;

const putRights = (ctx: Ctx, videoId: string, rights: Record<string, unknown>) =>
  call(ctx.app, 'PUT', `/api/admin/videos/${videoId}/rights`, {
    cookie: ctx.admin.cookie,
    json: {
      status: 'unreviewed',
      audience: null,
      channels: [],
      evidenceSource: null,
      evidenceDate: null,
      caveats: null,
      approvedVersionId: null,
      reviewDueAt: null,
      expiresAt: null,
      ownerRole: null,
      ...rights,
    },
  });

const createShare = (ctx: Ctx, json: Record<string, unknown>) =>
  call(ctx.app, 'POST', '/api/shares', {
    cookie: ctx.member.cookie,
    json: { recipients: [], expiry: { kind: 'days', days: 7 }, ...json },
  });

// ------------------------------------------------------------------ rights and freshness

describe('story rights and freshness', () => {
  it('records only what the owner states, audited, and refuses members and incomplete clearances', async () => {
    const ctx = await setup();
    const { videoId, versionId } = await seedVideo(ctx);

    const before = await call(ctx.app, 'GET', `/api/admin/videos/${videoId}/rights`, {
      cookie: ctx.admin.cookie,
    });
    expect(await before.json()).toEqual({
      rights: null,
      gate: 'off',
      verdict: { status: 'unreviewed', block: null, illustrative: false },
    });

    expect((await putRights(ctx, videoId, { status: 'cleared' })).status).toBe(400);
    const memberPut = await call(ctx.app, 'PUT', `/api/admin/videos/${videoId}/rights`, {
      cookie: ctx.member.cookie,
      json: {},
    });
    expect(memberPut.status).toBe(403);
    const other = await seedVideo(ctx, { title: 'Other' });
    expect((await putRights(ctx, videoId, { approvedVersionId: other.versionId })).status).toBe(
      400,
    );

    const ok = await putRights(ctx, videoId, {
      status: 'cleared',
      audience: 'external',
      channels: ['link', 'meeting'],
      evidenceSource: 'Synthetic release form #1',
      evidenceDate: '2023-11-13',
      approvedVersionId: versionId,
      reviewDueAt: '2024-02-12',
      ownerRole: 'Proof librarian',
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { rights: Record<string, unknown>; verdict: unknown };
    expect(body.rights).toMatchObject({
      status: 'cleared',
      channels: ['link', 'meeting'],
      evidenceDate: Date.parse('2023-11-13T23:59:59.000Z'),
      reviewDueAt: Date.parse('2024-02-12T23:59:59.000Z'),
      updatedBy: ctx.admin.user.id,
      updatedAt: START,
    });
    expect(body.verdict).toEqual({ status: 'cleared', block: null, illustrative: false });
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'video.rights_update' AND target_id = ?`,
        videoId,
      ),
    ).toBe(1);
  });

  it('blocks revoked, expired, stale, internal-only and named-client stories from new screenings', async () => {
    const ctx = await setup();
    const cases = [
      [{ status: 'revoked' }, 'revoked'],
      [{ status: 'illustrative', expiresAt: '2000-01-01' }, 'expired'],
      [{ status: 'illustrative', reviewDueAt: '2000-01-01' }, 'stale'],
      [{ status: 'illustrative', audience: 'internal' }, 'internal_only'],
      [
        {
          status: 'cleared',
          audience: 'named_client',
          channels: ['link'],
          evidenceSource: 'Synthetic release form #1',
        },
        'named_client_only',
      ],
      [{ status: 'illustrative', channels: ['meeting'] }, 'channel_not_permitted'],
    ] as const;
    for (const [rights, reason] of cases) {
      const { videoId } = await seedVideo(ctx);
      expect((await putRights(ctx, videoId, rights)).status).toBe(200);
      const res = await createShare(ctx, { videoIds: [videoId] });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        error: { details: { rightsBlocked: [{ videoId, reason }] } },
      });
    }
    expect(await count('SELECT COUNT(*) AS n FROM shares')).toBe(0);
  });

  it('keeps unreviewed stories shareable with the gate off and blocks them when an admin enforces it', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    expect((await createShare(ctx, { videoIds: [videoId] })).status).toBe(201);

    const policy = await call(ctx.app, 'PUT', '/api/admin/settings/rooms', {
      cookie: ctx.admin.cookie,
      json: { rightsGate: 'enforce' },
    });
    expect(await policy.json()).toMatchObject({ rightsGate: 'enforce' });
    const blocked = await createShare(ctx, { videoIds: [videoId] });
    expect(blocked.status).toBe(409);

    await putRights(ctx, videoId, { status: 'illustrative' });
    expect((await createShare(ctx, { videoIds: [videoId] })).status).toBe(201);
    expect(
      await count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'settings.rooms_update'`),
    ).toBe(1);
  });

  it('reads a hand-edited gate in any case and fails closed on an unknown one', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const storeGate = (json: string) =>
      env.DB.prepare(
        `INSERT INTO settings (key, value) VALUES ('rightsGate', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
        .bind(json)
        .run();
    const gateShown = async () =>
      (
        (await (
          await call(ctx.app, 'GET', '/api/admin/settings', { cookie: ctx.admin.cookie })
        ).json()) as { rightsGate: string }
      ).rightsGate;

    for (const [stored, gate, status] of [
      ['" ENFORCE "', 'enforce', 409],
      ['"Off"', 'off', 201],
      ['"strict"', 'enforce', 409],
      ['null', 'enforce', 409],
      ['1', 'enforce', 409],
    ] as const) {
      await storeGate(stored);
      expect(await gateShown(), stored).toBe(gate);
      expect((await createShare(ctx, { videoIds: [videoId] })).status, stored).toBe(status);
    }
  });

  it('saves a gate typed in any case, rewrites an odd stored one, and refuses unknown gates', async () => {
    const ctx = await setup();
    const save = (rightsGate: unknown) =>
      call(ctx.app, 'PUT', '/api/admin/settings/rooms', {
        cookie: ctx.admin.cookie,
        json: { rightsGate },
      });
    const stored = async () =>
      (
        await env.DB.prepare(`SELECT value FROM settings WHERE key = 'rightsGate'`).first<{
          value: string;
        }>()
      )?.value;
    const audits = () =>
      count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'settings.rooms_update'`);

    for (const bad of ['strict', '', 'of f', null, 1]) {
      const res = await save(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(await stored()).toBeUndefined();
    expect(await audits()).toBe(0);

    expect(await (await save(' Enforce ')).json()).toMatchObject({ rightsGate: 'enforce' });
    expect(await stored()).toBe('"enforce"');
    expect(await audits()).toBe(1);

    await env.DB.prepare(`UPDATE settings SET value = '"bogus"' WHERE key = 'rightsGate'`).run();
    expect((await save('enforce')).status).toBe(200);
    expect(await stored()).toBe('"enforce"');
    expect(await audits()).toBe(2);
    const rewritten = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'settings.rooms_update' ORDER BY rowid DESC LIMIT 1`,
    ).first<{ metadata: string }>();
    expect(JSON.parse(rewritten?.metadata ?? '{}')).toMatchObject({
      from: 'enforce',
      to: 'enforce',
      stored: 'bogus',
    });
    expect((await save('ENFORCE')).status).toBe(200);
    expect(await audits()).toBe(2);

    await env.DB.prepare(`UPDATE settings SET value = '"ENFORCE"' WHERE key = 'rightsGate'`).run();
    expect((await save('enforce')).status).toBe(200);
    expect(await stored()).toBe('"enforce"');
    expect(await audits()).toBe(3);
    const canonicalized = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'settings.rooms_update' ORDER BY rowid DESC LIMIT 1`,
    ).first<{ metadata: string }>();
    expect(JSON.parse(canonicalized?.metadata ?? '{}')).toEqual({
      from: 'enforce',
      to: 'enforce',
      stored: 'ENFORCE',
    });
    const plain = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'settings.rooms_update' ORDER BY rowid LIMIT 1`,
    ).first<{ metadata: string }>();
    expect(JSON.parse(plain?.metadata ?? '{}')).toEqual({ from: 'off', to: 'enforce' });
  });

  it('previews verdicts for published videos only, saying nothing about the rest', async () => {
    const ctx = await setup();
    const shown = await seedVideo(ctx);
    const hidden = await seedVideo(ctx, { status: 'draft' });
    await putRights(ctx, shown.videoId, {
      status: 'illustrative',
      caveats: 'Numbers are illustrative',
    });
    await putRights(ctx, hidden.videoId, { status: 'revoked', caveats: 'secret' });
    const res = await call(
      ctx.app,
      'GET',
      `/api/shares/preflight?videos=${shown.videoId},${hidden.videoId}`,
      { cookie: ctx.member.cookie },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      gate: 'off',
      verdicts: [
        {
          videoId: shown.videoId,
          status: 'illustrative',
          block: null,
          illustrative: true,
          caveats: 'Numbers are illustrative',
          reviewDueAt: null,
          expiresAt: null,
        },
      ],
      unavailable: [hidden.videoId],
    });
    for (const query of ['', '?videos=', '?videos=not-an-id']) {
      const bad = await call(ctx.app, 'GET', `/api/shares/preflight${query}`, {
        cookie: ctx.member.cookie,
      });
      expect(bad.status, query).toBe(400);
    }
  });

  it('labels illustrative stories in the screening room', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    await putRights(ctx, videoId, { status: 'illustrative' });
    const share = await seedShare(ctx, [videoId]);
    const cookie = await verifyAs(ctx, share.token, BUYER);
    const reel = (await (await pub(ctx, 'GET', share.token, '/reel', { cookie })).json()) as {
      items: { illustrative: boolean }[];
    };
    expect(reel.items.map((i) => i.illustrative)).toEqual([true]);
  });

  it('follows the current rights verdict on an existing link', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    await putRights(ctx, videoId, { status: 'illustrative' });
    const share = await seedShare(ctx, [videoId]);
    const cookie = await verifyAs(ctx, share.token, BUYER);
    const reel = async () =>
      (
        (await (await pub(ctx, 'GET', share.token, '/reel', { cookie })).json()) as {
          items: { illustrative: boolean; available: boolean }[];
        }
      ).items[0];
    const grant = () =>
      pub(ctx, 'POST', share.token, `/videos/${videoId}/playback-grant`, { cookie });

    expect(await reel()).toMatchObject({ illustrative: true, available: true });
    expect((await grant()).status).toBe(200);

    await putRights(ctx, videoId, { status: 'revoked' });
    expect(await reel()).toBeUndefined();
    expect((await grant()).status).toBe(404);

    await putRights(ctx, videoId, { status: 'illustrative', audience: 'internal' });
    expect(await reel()).toBeUndefined();
    expect((await grant()).status).toBe(404);

    await putRights(ctx, videoId, { status: 'illustrative', expiresAt: '2000-01-01' });
    expect(await reel()).toBeUndefined();

    await putRights(ctx, videoId, { status: 'illustrative' });
    expect(await reel()).toMatchObject({ illustrative: true, available: true });
    expect((await grant()).status).toBe(200);
  });
});

// ------------------------------------------------------------------ domain lock

describe('domain lock', () => {
  it('stores exact domains from the create form and refuses wildcards', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    expect(
      (await createShare(ctx, { videoIds: [videoId], domainLock: ['*.buyer.example'] })).status,
    ).toBe(400);
    const res = await createShare(ctx, {
      videoIds: [videoId],
      domainLock: ['Buyer.Example', 'buyer.example'],
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const detail = (await (
      await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
    ).json()) as { share: { domainLock: string[] | null } };
    expect(detail.share.domainLock).toEqual(['buyer.example']);
  });

  it('lets in the locked domain and invited exceptions; an outside address gets the neutral answer and no code', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId], {
      recipients: [ADVISOR],
      domainLock: ['buyer.example'],
    });
    // The public page does not say the link is limited. That would tell a live token from a dead one.
    const landing = await (await pub(ctx, 'GET', share.token, '')).json();
    expect(landing).toEqual({ state: 'verify' });

    await verifyAs(ctx, share.token, COLLEAGUE);
    await verifyAs(ctx, share.token, ADVISOR);

    const neutral = await pub(ctx, 'POST', share.token, '/otp/request', {
      json: { email: OUTSIDER },
    });
    expect(neutral.status).toBe(202);
    expect(JSON.stringify(await neutral.json())).not.toContain('buyer.example');
    expect(await count('SELECT COUNT(*) AS n FROM dev_outbox WHERE to_email = ?', OUTSIDER)).toBe(
      0,
    );
    expect(await count('SELECT COUNT(*) AS n FROM viewers WHERE email = ?', OUTSIDER)).toBe(0);
  });

  it('re-checks the lock on every viewer request', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const cookie = await verifyAs(ctx, share.token, OUTSIDER);
    await env.DB.prepare('UPDATE shares SET domain_lock = ? WHERE id = ?')
      .bind(JSON.stringify(['buyer.example']), share.id)
      .run();
    expect((await pub(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(403);
  });

  it('re-checks the lock when the code is entered, not only when it is sent', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    expect(
      (await pub(ctx, 'POST', share.token, '/otp/request', { json: { email: OUTSIDER } })).status,
    ).toBe(202);
    const code = await latestCode(OUTSIDER);
    await env.DB.prepare('UPDATE shares SET domain_lock = ? WHERE id = ?')
      .bind(JSON.stringify(['buyer.example']), share.id)
      .run();

    const res = await pub(ctx, 'POST', share.token, '/otp/verify', {
      json: { email: OUTSIDER, code },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: { code: 'forbidden', details: { reason: 'access_limited' } },
    });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM viewers WHERE email = ?', OUTSIDER)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM viewer_sessions')).toBe(0);
  });
});

describe('domain lock: no way to tell who is on the list', () => {
  const NEUTRAL =
    'If this address can view this link, a code is on its way. Otherwise ask the person who shared it.';
  const TABLES = [
    'assumption_entries',
    'calculator_opens',
    'champion_briefs',
    'buyer_content_clock',
    'proof_bindings',
    'problem_templates',
    'share_questions',
    'viewers',
    'viewer_sessions',
    'otp_challenges',
    'dev_outbox',
    'audit_log',
    'view_events',
    'viewer_consents',
  ];
  const rows = async () =>
    Object.fromEntries(
      await Promise.all(
        TABLES.map(async (t) => [t, await count(`SELECT COUNT(*) AS n FROM ${t}`)]),
      ),
    ) as Record<string, number>;
  const limiterKeys = async () =>
    (
      await env.DB.prepare('SELECT key FROM rate_limits ORDER BY key').all<{ key: string }>()
    ).results.map((r) => r.key);
  const shape = (res: Response, body: unknown) => ({
    status: res.status,
    body,
    headers: [...res.headers.entries()].sort(([a], [b]) => a.localeCompare(b)),
  });

  async function locked() {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId], {
      recipients: [ADVISOR],
      domainLock: ['buyer.example'],
    });
    return { ctx, share };
  }
  const request = async (ctx: Ctx, token: string, email: string) => {
    const res = await pub(ctx, 'POST', token, '/otp/request', { json: { email } });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { ...shape(res, JSON.parse(new TextDecoder().decode(bytes))), bytes: [...bytes] };
  };

  it('answers an in-lock, an invited and an out-of-lock address with the same status, body and headers', async () => {
    const { ctx, share } = await locked();
    const inLock = await request(ctx, share.token, BUYER);
    const invited = await request(ctx, share.token, ADVISOR);
    const outside = await request(ctx, share.token, OUTSIDER);
    expect(inLock.status).toBe(202);
    expect(inLock.body).toEqual({ ok: true, message: NEUTRAL });
    expect(outside).toEqual(inLock);
    expect(invited).toEqual(inLock);
    expect(outside.bytes.length).toBeGreaterThan(0);
    expect(outside.headers.map(([k]) => k)).not.toContain('set-cookie');
  });

  it('sends no mail and creates no row for an outside address, where an allowed one does', async () => {
    const { ctx, share } = await locked();
    const before = await rows();
    await request(ctx, share.token, OUTSIDER);
    expect(await rows()).toEqual(before);
    expect(await count('SELECT COUNT(*) AS n FROM dev_outbox WHERE to_email = ?', OUTSIDER)).toBe(
      0,
    );

    await request(ctx, share.token, BUYER);
    const after = await rows();
    expect(after['dev_outbox']).toBe(before['dev_outbox']! + 1);
    expect(after['otp_challenges']).toBe(before['otp_challenges']! + 1);
    expect(after['viewers']).toBe(before['viewers']);
  });

  it('does the same counted work for both, so there is no cheaper path to time, and keeps the real send ceiling for invited people', async () => {
    const { ctx, share } = await locked();
    await request(ctx, share.token, OUTSIDER);
    const outside = await limiterKeys();
    await env.DB.exec('DELETE FROM rate_limits');
    await request(ctx, share.token, BUYER);
    const allowed = await limiterKeys();

    const generic = (keys: string[]) =>
      keys.map((k) => k.replace(share.id, '<share>').replace(/:[^:]*@[^:]*$/, ':<email>')).sort();
    expect(outside).toHaveLength(allowed.length);
    expect(generic(outside)).toEqual(
      generic(allowed)
        .map((k) => (k === 'viewer:sends:<share>' ? 'viewer:sends:refused:<share>' : k))
        .sort(),
    );
    expect(outside).not.toContain(`viewer:sends:${share.id}`);
  });

  it('gives a guessed code the same invalid-code answer, and never the access refusal', async () => {
    const { ctx, share } = await locked();
    await request(ctx, share.token, OUTSIDER);
    const guess = await pub(ctx, 'POST', share.token, '/otp/verify', {
      json: { email: OUTSIDER, code: '123456' },
    });
    const unknown = await pub(ctx, 'POST', share.token, '/otp/verify', {
      json: { email: BUYER, code: '123456' },
    });
    expect(guess.status).toBe(400);
    expect(await guess.json()).toEqual(await unknown.json());
    expect(guess.headers.get('set-cookie')).toBeNull();
  });

  it('keeps the 403 for a person who is already past the code or holds a cookie', async () => {
    const { ctx, share } = await locked();
    const cookie = await verifyAs(ctx, share.token, BUYER);
    await env.DB.prepare('UPDATE shares SET domain_lock = ? WHERE id = ?')
      .bind(JSON.stringify(['other.example']), share.id)
      .run();
    const res = await pub(ctx, 'GET', share.token, '/reel', { cookie });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { details: { reason: 'access_limited' } } });
  });

  it('does the same counted work on an ended or unknown link as on a live one', async () => {
    const { ctx, share } = await locked();
    let statements = 0;
    const counted = new Proxy(env.DB, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === 'prepare') {
          return (query: string) => {
            statements += 1;
            return target.prepare(query);
          };
        }
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const probe = { ...ctx, app: testApp(testDeps({ clock, db: createDb(counted) })) };
    const work = async (token: string) => {
      await env.DB.exec('DELETE FROM rate_limits');
      statements = 0;
      const answer = await request(probe, token, OUTSIDER);
      return { answer, statements, keys: await limiterKeys() };
    };

    const live = await work(share.token);
    const unknown = await work((await newShareToken()).token);
    clock.t = START + 400 * DAY;
    const ended = await work(share.token);

    expect(ended.answer).toEqual(live.answer);
    expect(unknown.answer).toEqual(live.answer);
    expect(ended.statements).toBe(live.statements);
    expect(unknown.statements).toBe(live.statements);
    expect(ended.keys).toHaveLength(live.keys.length);
    expect(unknown.keys).toHaveLength(live.keys.length);
    expect(ended.keys).toContain(`viewer:sends:refused:${share.id}`);
    expect(await count('SELECT COUNT(*) AS n FROM dev_outbox')).toBe(0);
  });

  it('answers an ended link the same neutral way', async () => {
    const { ctx, share } = await locked();
    const live = await request(ctx, share.token, OUTSIDER);
    clock.t = START + 400 * DAY;
    const ended = await request(ctx, share.token, OUTSIDER);
    expect(ended.status).toBe(live.status);
    expect(ended.body).toEqual(live.body);
  });
});

// ------------------------------------------------------------------ questions and meeting memory

describe('private buyer questions', () => {
  async function room() {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    return { ctx, videoId, share, buyer };
  }

  it('keeps each viewer’s questions private to them and the screening’s staff', async () => {
    const { ctx, videoId, share, buyer } = await room();
    const asked = await pub(ctx, 'POST', share.token, '/questions', {
      cookie: buyer,
      json: { body: '  What does onboarding cost for 40 entities?  ', videoId },
    });
    expect(asked.status).toBe(201);

    const colleague = await verifyAs(ctx, share.token, COLLEAGUE);
    const theirs = await (
      await pub(ctx, 'GET', share.token, '/questions', { cookie: colleague })
    ).json();
    expect(theirs).toEqual({ items: [] });

    const mine = (await (
      await pub(ctx, 'GET', share.token, '/questions', { cookie: buyer })
    ).json()) as {
      items: Record<string, unknown>[];
    };
    expect(mine.items).toEqual([
      expect.objectContaining({
        body: 'What does onboarding cost for 40 entities?',
        videoId,
        videoTitle: 'Synthetic story: invoice matching',
        status: 'open',
        answer: null,
      }),
    ]);
    expect(JSON.stringify(mine)).not.toContain(BUYER);

    const stranger = await signedIn(ctx.deps, 'member');
    expect(
      (await call(ctx.app, 'GET', `/api/shares/${share.id}/questions`, { cookie: stranger.cookie }))
        .status,
    ).toBe(404);
  });

  it('refuses questions without a session, about other videos, or empty', async () => {
    const { ctx, share, buyer } = await room();
    expect(
      (await pub(ctx, 'POST', share.token, '/questions', { json: { body: 'Hello?' } })).status,
    ).toBe(401);
    const other = await seedVideo(ctx);
    expect(
      (
        await pub(ctx, 'POST', share.token, '/questions', {
          cookie: buyer,
          json: { body: 'Hello?', videoId: other.videoId },
        })
      ).status,
    ).toBe(400);
    expect(
      (await pub(ctx, 'POST', share.token, '/questions', { cookie: buyer, json: { body: '   ' } }))
        .status,
    ).toBe(400);
  });

  it('runs open → answered → resolved, with the buyer (not the seller) confirming resolution', async () => {
    const { ctx, share, buyer } = await room();
    const { id } = (await (
      await pub(ctx, 'POST', share.token, '/questions', {
        cookie: buyer,
        json: { body: 'Can we see the audit trail?' },
      })
    ).json()) as { id: string };

    expect(
      (await pub(ctx, 'POST', share.token, `/questions/${id}/resolve`, { cookie: buyer })).status,
    ).toBe(404);

    clock.t = START + 1000;
    const answered = await call(ctx.app, 'POST', `/api/shares/${share.id}/questions/${id}/answer`, {
      cookie: ctx.member.cookie,
      json: { answer: 'Yes, in the next meeting we will walk through it.' },
    });
    expect(answered.status).toBe(200);
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'share.question_answer' AND target_id = ?`,
        share.id,
      ),
    ).toBe(1);

    const queue = (await (
      await call(ctx.app, 'GET', `/api/shares/${share.id}/questions`, { cookie: ctx.member.cookie })
    ).json()) as { items: { askedBy: string; status: string }[]; brief: Record<string, unknown> };
    expect(queue.items).toEqual([expect.objectContaining({ askedBy: BUYER, status: 'answered' })]);
    expect(queue.brief).toMatchObject({ open: 0, awaitingConfirmation: 1, resolved: 0 });
    expect(queue.brief.text).toContain('Answered, awaiting buyer confirmation (1)');

    expect(
      (await pub(ctx, 'POST', share.token, `/questions/${id}/resolve`, { cookie: buyer })).status,
    ).toBe(200);
    const late = await call(ctx.app, 'POST', `/api/shares/${share.id}/questions/${id}/answer`, {
      cookie: ctx.member.cookie,
      json: { answer: 'Changed my mind' },
    });
    expect(late.status).toBe(404);
    expect(
      await count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'share.question_answer'`),
    ).toBe(1);
  });

  it('caps open questions per viewer on one link', async () => {
    const { ctx, share, buyer } = await room();
    for (let i = 0; i < 20; i += 1) {
      await env.DB.prepare(
        `INSERT INTO share_questions (id, share_id, viewer_id, body, status, created_at)
         SELECT ?, ?, id, 'q', 'open', ? FROM viewers WHERE email = ?`,
      )
        .bind(newId(START + i), share.id, START + i, BUYER)
        .run();
    }
    const res = await pub(ctx, 'POST', share.token, '/questions', {
      cookie: buyer,
      json: { body: 'One more' },
    });
    expect(res.status).toBe(409);
  });

  it('limits each viewer to 30 question posts an hour, confirmations included, then lets them ask again', async () => {
    const { ctx, share, buyer } = await room();
    const ask = (cookie: string, body: string) =>
      pub(ctx, 'POST', share.token, '/questions', { cookie, json: { body } });
    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const res = await ask(buyer, `Question ${i}`);
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { id: string }).id);
    }
    for (const id of ids.slice(0, 10)) {
      const answered = await call(
        ctx.app,
        'POST',
        `/api/shares/${share.id}/questions/${id}/answer`,
        { cookie: ctx.member.cookie, json: { answer: 'Answered' } },
      );
      expect(answered.status).toBe(200);
      expect(
        (await pub(ctx, 'POST', share.token, `/questions/${id}/resolve`, { cookie: buyer })).status,
      ).toBe(200);
    }

    // 30 posts this hour (20 questions, 10 confirmations) with only 10 open: the hourly limit is what refuses.
    const refused = await ask(buyer, 'Question 31');
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect(
      (await pub(ctx, 'POST', share.token, `/questions/${ids[10]}/resolve`, { cookie: buyer }))
        .status,
    ).toBe(429);
    expect(
      await count('SELECT COUNT(*) AS n FROM share_questions WHERE share_id = ?', share.id),
    ).toBe(20);

    const colleague = await verifyAs(ctx, share.token, COLLEAGUE);
    expect((await ask(colleague, 'My own allowance')).status).toBe(201);

    clock.t = START + 60 * 60 * 1000 + 1000;
    expect((await ask(buyer, 'An hour later')).status).toBe(201);
  });

  it('keeps questions on the link they were asked on, even for the same person on another link', async () => {
    const { ctx, videoId, share, buyer } = await room();
    const { id } = (await (
      await pub(ctx, 'POST', share.token, '/questions', {
        cookie: buyer,
        json: { body: 'Asked on the first link' },
      })
    ).json()) as { id: string };

    const other = await seedShare(ctx, [videoId]);
    const buyerOnOther = await verifyAs(ctx, other.token, BUYER);
    expect(
      await (await pub(ctx, 'GET', other.token, '/questions', { cookie: buyerOnOther })).json(),
    ).toEqual({ items: [] });
    expect((await pub(ctx, 'GET', other.token, '/questions', { cookie: buyer })).status).toBe(401);

    const otherQueue = (await (
      await call(ctx.app, 'GET', `/api/shares/${other.id}/questions`, { cookie: ctx.member.cookie })
    ).json()) as { items: unknown[]; brief: Record<string, unknown> };
    expect(otherQueue.items).toEqual([]);
    expect(otherQueue.brief).toMatchObject({ open: 0, awaitingConfirmation: 0, resolved: 0 });

    const crossAnswer = await call(
      ctx.app,
      'POST',
      `/api/shares/${other.id}/questions/${id}/answer`,
      { cookie: ctx.member.cookie, json: { answer: 'Through the wrong link' } },
    );
    expect(crossAnswer.status).toBe(404);
    expect(
      (
        await call(ctx.app, 'POST', `/api/shares/${share.id}/questions/${id}/answer`, {
          cookie: ctx.member.cookie,
          json: { answer: 'Through the right link' },
        })
      ).status,
    ).toBe(200);
    expect(
      (await pub(ctx, 'POST', other.token, `/questions/${id}/resolve`, { cookie: buyerOnOther }))
        .status,
    ).toBe(404);

    const mine = (await (
      await pub(ctx, 'GET', share.token, '/questions', { cookie: buyer })
    ).json()) as { items: { id: string; status: string; answer: string }[] };
    expect(mine.items).toEqual([
      expect.objectContaining({ id, status: 'answered', answer: 'Through the right link' }),
    ]);
    expect(
      await count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'share.question_answer'`),
    ).toBe(1);
  });
});

// ------------------------------------------------------------------ consent

describe('essential access and optional analytics', () => {
  const event = (videoId: string) => ({
    videoId,
    type: 'open',
    positionMs: 0,
    watchedDeltaMs: 0,
  });

  const choose = (ctx: Ctx, token: string, cookie: string, analytics: boolean) =>
    pub(ctx, 'POST', token, '/consent', {
      cookie,
      json: { analytics, policyVersion: CONSENT_POLICY_VERSION },
    });
  const optional = async () => ({
    events: await count('SELECT COUNT(*) AS n FROM view_events'),
    stats: await count('SELECT COUNT(*) AS n FROM view_stats'),
  });

  /** The denial's audit row. The hash is not the viewer id, and the email is not stored. */
  const expectErasureAudit = async (
    email: string,
    at: number,
    counts: { viewEvents: number; viewStats: number },
  ) => {
    const viewer = await env.DB.prepare('SELECT id FROM viewers WHERE email = ?')
      .bind(email)
      .first<{ id: string }>();
    const hash = await sha256Hex(viewer?.id ?? '');
    const rows = await env.DB.prepare(
      `SELECT actor_type, actor_id, target_type, target_id, metadata, created_at
       FROM audit_log WHERE action = 'viewer.watch_erasure'`,
    ).all<{
      actor_type: string;
      actor_id: string;
      target_type: string;
      target_id: string;
      metadata: string;
      created_at: number;
    }>();
    expect(rows.results).toHaveLength(1);
    const row = rows.results[0];
    expect(row).toMatchObject({
      actor_type: 'viewer',
      actor_id: hash,
      target_type: 'viewer',
      target_id: hash,
      created_at: at,
    });
    expect(hash).not.toBe(viewer?.id);
    expect(JSON.parse(row?.metadata ?? '{}')).toEqual({
      viewerIdHash: hash,
      viewEvents: counts.viewEvents,
      viewStats: counts.viewStats,
    });
    expect(JSON.stringify(rows.results)).not.toContain(email);
  };

  it('asks every viewer and records nothing optional before a choice, while the access record is kept', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);

    const reel = (await (
      await pub(ctx, 'GET', share.token, '/reel', { cookie: buyer })
    ).json()) as {
      consent: unknown;
    };
    expect(reel.consent).toEqual({
      required: true,
      analytics: null,
      policyVersion: CONSENT_POLICY_VERSION,
    });
    expect(
      (await pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) }))
        .status,
    ).toBe(204);
    expect(await optional()).toEqual({ events: 0, stats: 0 });
    // Essential: who verified on the link, and the audit of it, do not wait for the choice.
    expect(await count(`SELECT COUNT(*) AS n FROM viewers WHERE email = '${BUYER}'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'viewer.verify'`)).toBe(
      1,
    );
  });

  it('after Allow records watch analytics and the sender sees them', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    expect((await choose(ctx, share.token, buyer, true)).status).toBe(200);

    const reel = (await (
      await pub(ctx, 'GET', share.token, '/reel', { cookie: buyer })
    ).json()) as {
      consent: { analytics: boolean | null };
    };
    expect(reel.consent.analytics).toBe(true);
    for (const type of ['open', 'play'] as const) {
      expect(
        (
          await pub(ctx, 'POST', share.token, '/events', {
            cookie: buyer,
            json: { ...event(videoId), type },
          })
        ).status,
      ).toBe(204);
    }
    expect(await optional()).toEqual({ events: 2, stats: 1 });
    const stats = await env.DB.prepare('SELECT opens, plays FROM view_stats WHERE video_id = ?')
      .bind(videoId)
      .first<{ opens: number; plays: number }>();
    expect(stats).toEqual({ opens: 1, plays: 1 });
  });

  it('after Decline records nothing optional, while watching and questions still work', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    expect((await choose(ctx, share.token, buyer, false)).status).toBe(200);

    const reel = (await (
      await pub(ctx, 'GET', share.token, '/reel', { cookie: buyer })
    ).json()) as {
      consent: { analytics: boolean | null };
    };
    expect(reel.consent.analytics).toBe(false);
    expect(
      (await pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) }))
        .status,
    ).toBe(204);
    expect(await optional()).toEqual({ events: 0, stats: 0 });
    await expectErasureAudit(BUYER, START, { viewEvents: 0, viewStats: 0 });
    expect((await choose(ctx, share.token, buyer, false)).status).toBe(200);
    await expectErasureAudit(BUYER, START, { viewEvents: 0, viewStats: 0 });
    expect(
      (await pub(ctx, 'POST', share.token, `/videos/${videoId}/playback-grant`, { cookie: buyer }))
        .status,
    ).toBe(200);
    expect(
      (
        await pub(ctx, 'POST', share.token, '/questions', {
          cookie: buyer,
          json: { body: 'Still allowed to ask?' },
        })
      ).status,
    ).toBe(201);
  });

  it('follows the latest choice: Allow then Decline erases the play, and each choice is kept', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    const post = () =>
      pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) });

    await choose(ctx, share.token, buyer, true);
    await post();
    clock.t = START + 1000;
    await choose(ctx, share.token, buyer, false);
    await post();
    expect(await optional()).toEqual({ events: 0, stats: 0 });
    expect(await count('SELECT COUNT(*) AS n FROM viewer_consents')).toBe(2);
    await expectErasureAudit(BUYER, START + 1000, { viewEvents: 1, viewStats: 1 });
  });

  it('records a withdrawal as a new receipt and leaves the earlier one unchanged', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    await choose(ctx, share.token, buyer, true);
    await pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) });
    const before = await env.DB.prepare(
      'SELECT id, analytics, policy_version, decided_at FROM viewer_consents',
    ).all<{ id: string; analytics: number; policy_version: string; decided_at: number }>();

    clock.t = START + 1000;
    expect((await choose(ctx, share.token, buyer, false)).status).toBe(200);
    expect(
      (await pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) }))
        .status,
    ).toBe(204);
    expect(await optional()).toEqual({ events: 0, stats: 0 });

    const after = await env.DB.prepare(
      'SELECT id, analytics, policy_version, decided_at FROM viewer_consents ORDER BY decided_at, id',
    ).all<{ id: string; analytics: number; policy_version: string; decided_at: number }>();
    expect(after.results).toHaveLength(2);
    expect(after.results[0]).toEqual(before.results[0]);
    expect(after.results[1]).toMatchObject({
      analytics: 0,
      policy_version: CONSENT_POLICY_VERSION,
      decided_at: START + 1000,
    });
  });

  it('does not store another receipt when the same choice is posted again', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    const first = await choose(ctx, share.token, buyer, true);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
    });

    clock.t = START + 1000;
    const again = await choose(ctx, share.token, buyer, true);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
    });
    expect(await count('SELECT COUNT(*) AS n FROM viewer_consents')).toBe(1);
    expect(
      await env.DB.prepare('SELECT decided_at FROM viewer_consents').first<{
        decided_at: number;
      }>(),
    ).toEqual({ decided_at: START });
  });

  it('limits consent posts per viewer and keeps the usual rate-limit response', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    // Identical allows still count. They stay inside the same hour and do not add rows.
    for (let i = 0; i < 30; i += 1) {
      clock.t = START + i;
      const res = await choose(ctx, share.token, buyer, true);
      expect(res.status, `allow ${i}`).toBe(200);
    }
    clock.t = START + 30;
    const over = await choose(ctx, share.token, buyer, true);
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe('3600');
    expect(await over.json()).toMatchObject({
      error: { code: 'rate_limited', message: 'Too many requests' },
    });
    expect(await count('SELECT COUNT(*) AS n FROM viewer_consents')).toBe(1);

    const colleague = await verifyAs(ctx, share.token, COLLEAGUE);
    expect((await choose(ctx, share.token, colleague, true)).status).toBe(200);

    clock.t = START + 60 * 60 * 1000;
    expect((await choose(ctx, share.token, buyer, true)).status).toBe(200);
  });

  it('stores a withdrawal after the hourly allow limit is spent', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    for (let i = 0; i < 30; i += 1) {
      clock.t = START + i;
      const res = await choose(ctx, share.token, buyer, true);
      expect(res.status, `allow ${i}`).toBe(200);
    }
    clock.t = START + 30;
    const deny = await choose(ctx, share.token, buyer, false);
    expect(deny.status).toBe(200);
    expect(await deny.json()).toEqual({
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
    });
    const rows = await env.DB.prepare(
      'SELECT analytics, decided_at FROM viewer_consents ORDER BY decided_at, id',
    ).all<{ analytics: number; decided_at: number }>();
    expect(rows.results).toEqual([
      { analytics: 1, decided_at: START },
      { analytics: 0, decided_at: START + 30 },
    ]);
    expect((await choose(ctx, share.token, buyer, true)).status).toBe(429);
  });

  it("a withdrawal erases that viewer's watch history and leaves the other viewer's", async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    const colleague = await verifyAs(ctx, share.token, COLLEAGUE);
    const historyFor = (email: string) =>
      Promise.all([
        count(
          `SELECT COUNT(*) AS n FROM view_events e JOIN viewers v ON v.id = e.viewer_id WHERE v.email = ?`,
          email,
        ),
        count(
          `SELECT COUNT(*) AS n FROM view_stats s JOIN viewers v ON v.id = s.viewer_id WHERE v.email = ?`,
          email,
        ),
      ]).then(([events, stats]) => ({ events, stats }));

    await choose(ctx, share.token, buyer, true);
    await choose(ctx, share.token, colleague, true);
    await pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) });
    await pub(ctx, 'POST', share.token, '/events', { cookie: colleague, json: event(videoId) });
    expect(
      (
        await pub(ctx, 'POST', share.token, '/questions', {
          cookie: buyer,
          json: { body: 'Please keep this question' },
        })
      ).status,
    ).toBe(201);
    clock.t = START + 1000;
    expect((await choose(ctx, share.token, buyer, false)).status).toBe(200);

    expect(await historyFor(BUYER)).toEqual({ events: 0, stats: 0 });
    expect(await historyFor(COLLEAGUE)).toEqual({ events: 1, stats: 1 });
    await expectErasureAudit(BUYER, START + 1000, { viewEvents: 1, viewStats: 1 });
    expect(await count('SELECT COUNT(*) AS n FROM share_questions')).toBe(1);
    expect(
      (await pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) }))
        .status,
    ).toBe(204);
    expect(await historyFor(BUYER)).toEqual({ events: 0, stats: 0 });
    expect(await historyFor(COLLEAGUE)).toEqual({ events: 1, stats: 1 });
  });

  it('keeps one viewer’s Allow to that viewer', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    const colleague = await verifyAs(ctx, share.token, COLLEAGUE);
    await choose(ctx, share.token, buyer, true);
    await pub(ctx, 'POST', share.token, '/events', { cookie: colleague, json: event(videoId) });
    expect(await optional()).toEqual({ events: 0, stats: 0 });
    await pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) });
    expect(await optional()).toEqual({ events: 1, stats: 1 });
    expect(
      await count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'viewer.watch_erasure'`),
    ).toBe(0);
  });

  it('a leftover consent-mode setting cannot switch optional analytics on without a choice', async () => {
    const ctx = await setup();
    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('viewerAnalyticsConsent', '"not_required"')`,
    ).run();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    await pub(ctx, 'POST', share.token, '/events', { cookie: buyer, json: event(videoId) });
    expect(await optional()).toEqual({ events: 0, stats: 0 });

    const res = await call(ctx.app, 'PUT', '/api/admin/settings/rooms', {
      cookie: ctx.admin.cookie,
      json: { rightsGate: 'off', viewerAnalyticsConsent: 'not_required' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('viewerAnalyticsConsent');
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'settings.rooms_update' AND target_id = 'viewerAnalyticsConsent'`,
      ),
    ).toBe(0);
  });
});

// ------------------------------------------------------------------ privacy

describe('privacy export and erase', () => {
  it('exports and erases the viewer’s questions and consent receipts', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const share = await seedShare(ctx, [videoId]);
    const buyer = await verifyAs(ctx, share.token, BUYER);
    await pub(ctx, 'POST', share.token, '/questions', {
      cookie: buyer,
      json: { body: 'Please reach me at ana.buyer@buyer.example' },
    });
    await pub(ctx, 'POST', share.token, '/consent', {
      cookie: buyer,
      json: { analytics: false, policyVersion: CONSENT_POLICY_VERSION },
    });

    const exported = (await (
      await call(ctx.app, 'POST', '/api/admin/privacy/export', {
        cookie: ctx.admin.cookie,
        json: { email: BUYER },
      })
    ).json()) as { questions: unknown[]; consents: unknown[] };
    expect(exported.questions).toHaveLength(1);
    expect(exported.consents).toEqual([
      expect.objectContaining({ analytics: false, policyVersion: CONSENT_POLICY_VERSION }),
    ]);

    const erased = await call(ctx.app, 'POST', '/api/admin/privacy/erase', {
      cookie: ctx.admin.cookie,
      json: { email: BUYER, confirm: BUYER },
    });
    expect(erased.status).toBe(200);
    expect(await count('SELECT COUNT(*) AS n FROM share_questions')).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM viewer_consents')).toBe(0);
  });
});
