import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONSENT_POLICY_VERSION,
  MailerDisabledError,
  newId,
  newShareToken,
  signGrant,
  verifyGrant,
  VIEWER_CODE_REQUESTED,
  type Mailer,
  type RateLimiter,
} from '@vision/core';
import { createDb, shares, users, videos } from '@vision/db';
import { csrfHeaders, ORIGIN, testApp, testConfig, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const MIN = 60_000;
const DAY = 86_400_000;
const db = createDb(env.DB);
const clock = { t: START, now: () => clock.t };
const COOKIE = '__Host-vision_viewer';
/** A well-formed viewer cookie that matches no session. It still has to be HMACed. */
const FORGED_COOKIE = `${COOKIE}=${'a'.repeat(43)}`;
const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p/index.m3u8\n';

beforeEach(async () => {
  clock.t = START;
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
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
      'share_questions',
      'viewers',
      'share_recipients',
      'share_items',
      'shares',
      'video_analysis',
      'video_versions',
      'videos',
      'sessions',
      'users',
      'settings',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
});

// ------------------------------------------------------------------ helpers

async function setup(overrides: Parameters<typeof testDeps>[0] = {}) {
  const deps = testDeps({ clock, ...overrides });
  const creator =
    (await users.findByEmail(db, 'sender.name@mantu.com')) ??
    (await users.create(db, {
      email: 'sender.name@mantu.com',
      name: 'Sender Name',
      role: 'member',
      createdAt: START,
    }));
  return { deps, app: testApp(deps), creator };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function seedVideo(
  ctx: Ctx,
  o: { title?: string; status?: string; durationMs?: number; chapters?: boolean } = {},
) {
  const videoId = newId(START);
  const versionId = newId(START);
  const status = o.status ?? 'published';
  const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: o.title ?? 'Invoice matching',
    sourceKey: `videos/${videoId}/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.creator.id,
    at: START,
  });
  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', hls_prefix = ?, poster_key = ?, duration_ms = ? WHERE id = ?`,
  )
    .bind(hlsPrefix, `posters/${videoId}.jpg`, o.durationMs ?? 90_000, versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = ?, section = 'customers', published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(status, versionId, START, videoId)
    .run();
  if (o.chapters) {
    await env.DB.prepare(
      `INSERT INTO video_analysis (version_id, chapters, created_at) VALUES (?, ?, ?)`,
    )
      .bind(versionId, JSON.stringify([{ startMs: 0, title: 'Intro' }]), START)
      .run();
  }
  await env.BUCKET.put(`posters/${videoId}.jpg`, `POSTER-${videoId}`);
  await env.BUCKET.put(`${hlsPrefix}master.m3u8`, MASTER);
  return { videoId, versionId };
}

async function seedShare(
  ctx: Ctx,
  videoIds: string[],
  o: {
    recipients?: string[];
    expiresAt?: number | null;
    watermark?: boolean;
    accessMode?: 'email' | 'public';
  } = {},
) {
  const { token, tokenHash } = await newShareToken();
  const id = await shares.createScreening(db, {
    tokenHash,
    createdBy: ctx.creator.id,
    title: 'Q4 demo',
    message: 'Have a look',
    expiresAt: o.expiresAt === undefined ? START + 30 * DAY : o.expiresAt,
    watermark: o.watermark ?? true,
    accessMode: o.accessMode ?? 'email',
    createdAt: START,
    videoIds,
    recipients: o.recipients ?? [],
    audits: [],
  });
  return { id, token };
}

const IP = { 'CF-Connecting-IP': '203.0.113.7' };

function req(
  ctx: Ctx,
  method: 'GET' | 'POST',
  token: string,
  path: string,
  o: { json?: unknown; cookie?: string; ip?: string } = {},
) {
  return ctx.app.request(`${ORIGIN}/api/public/s/${token}${path}`, {
    method,
    headers: {
      ...(method === 'POST' ? csrfHeaders : {}),
      ...(o.json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(o.cookie ? { Cookie: o.cookie } : {}),
      'CF-Connecting-IP': o.ip ?? IP['CF-Connecting-IP'],
    },
    ...(o.json === undefined ? {} : { body: JSON.stringify(o.json) }),
  });
}

const requestCode = (ctx: Ctx, token: string, email: string, ip?: string) =>
  req(ctx, 'POST', token, '/otp/request', { json: { email }, ...(ip ? { ip } : {}) });

async function outbox() {
  const { results } = await env.DB.prepare(
    'SELECT to_email, subject, text FROM dev_outbox ORDER BY rowid',
  ).all<{ to_email: string; subject: string; text: string }>();
  return results;
}

async function latestCode(email: string): Promise<string> {
  const mail = (await outbox()).filter((m) => m.to_email === email).pop();
  const code = /\b(\d{6})\b/.exec(mail?.text ?? '')?.[1];
  if (!code) throw new Error(`no code mailed to ${email}`);
  return code;
}

/** The cookie header value a browser would send back after this response. */
function cookieOf(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  const m = new RegExp(`${COOKIE}=([^;]*)`).exec(set);
  if (!m) throw new Error('no viewer cookie');
  return `${COOKIE}=${m[1]}`;
}

/** Requests a code and verifies it; returns the cookie header to present next (carrying `existing` tokens). */
async function verifyAs(ctx: Ctx, token: string, email: string, existing?: string) {
  expect((await requestCode(ctx, token, email)).status).toBe(202);
  const res = await req(ctx, 'POST', token, '/otp/verify', {
    json: { email, code: await latestCode(email.trim().toLowerCase()) },
    ...(existing ? { cookie: existing } : {}),
  });
  expect(res.status).toBe(200);
  return { res, cookie: cookieOf(res) };
}

/** Like `verifyAs`, then the viewer chooses Allow: optional watch analytics are recorded only after it. */
async function allowedAs(ctx: Ctx, token: string, email: string, existing?: string) {
  const verified = await verifyAs(ctx, token, email, existing);
  const res = await req(ctx, 'POST', token, '/consent', {
    json: { analytics: true, policyVersion: CONSENT_POLICY_VERSION },
    cookie: verified.cookie,
  });
  expect(res.status).toBe(200);
  return verified;
}

/** Counts D1 prepares during `work`, including session lookups, so a skipped branch cannot hide in the clock. */
async function withPrepareCount<T>(
  work: () => Promise<T>,
): Promise<{ value: T; calls: number; sessionLookups: number }> {
  const original = env.DB.prepare.bind(env.DB);
  let calls = 0;
  let sessionLookups = 0;
  (env.DB as { prepare: (query: string) => ReturnType<typeof original> }).prepare = (query) => {
    calls += 1;
    if (query.includes('viewer_sessions')) sessionLookups += 1;
    return original(query);
  };
  try {
    return { value: await work(), calls, sessionLookups };
  } finally {
    env.DB.prepare = original;
  }
}

const rows = async <T = Record<string, unknown>>(sql: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .all<T>()
  ).results;

async function standard(o: { recipients?: string[]; expiresAt?: number | null } = {}) {
  const ctx = await setup();
  const v = await seedVideo(ctx, { chapters: true });
  const share = await seedShare(ctx, [v.videoId], { recipients: ['jane@client.com'], ...o });
  return { ctx, v, share };
}

// ------------------------------------------------------------------ landing

describe('GET /api/public/meta', () => {
  it('gives the privacy contact to anyone, with no link and no session, uncached and without a referrer', async () => {
    const ctx = await setup();
    const res = await ctx.app.request(`${ORIGIN}/api/public/meta`);
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      privacyContactEmail: 'privacy@mantu.com',
      authProvider: 'otp',
      retentionMonths: 24,
    });
  });
});

describe('GET /api/public/s/:token', () => {
  it('does not name the sender or the title before a session', async () => {
    const { ctx, share } = await standard();
    const res = await req(ctx, 'GET', share.token, '');
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ state: 'verify' });
    expect(JSON.stringify(body)).not.toContain('Sender Name');
    expect(JSON.stringify(body)).not.toContain('Q4 demo');
    expect(JSON.stringify(body)).not.toContain('Have a look');
  });

  it('keeps the message off the unverified landing and returns it only after verification', async () => {
    const { ctx, share } = await standard();
    const landing = (await (await req(ctx, 'GET', share.token, '')).json()) as Record<
      string,
      unknown
    >;
    expect(landing).not.toHaveProperty('message');
    expect(JSON.stringify(landing)).not.toContain('Have a look');

    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const reel = (await (await req(ctx, 'GET', share.token, '/reel', { cookie })).json()) as {
      message?: string;
    };
    expect(reel.message).toBe('Have a look');
  });

  it('answers unknown, malformed, revoked, expired and ended links with one identical body', async () => {
    const { ctx, share } = await standard();
    const revoked = await seedShare(ctx, [(await seedVideo(ctx)).videoId]);
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, revoked.id)
      .run();
    const expired = await seedShare(ctx, [(await seedVideo(ctx)).videoId], {
      expiresAt: START + 1,
    });
    clock.t = START + 1;
    const unknownToken = (await newShareToken()).token;
    const bodies: string[] = [];
    for (const token of [
      unknownToken,
      'x',
      'a'.repeat(300),
      '%E0%A4%A',
      '..%2F..%2Fadmin',
      revoked.token,
      expired.token,
    ]) {
      const res = await req(ctx, 'GET', token, '');
      expect(res.status, token.slice(0, 20)).toBe(200);
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      bodies.push(await res.text());
    }
    expect(new Set(bodies)).toEqual(new Set([JSON.stringify({ state: 'verify' })]));
    expect(await (await req(ctx, 'GET', share.token, '')).json()).toEqual({ state: 'verify' });
  });

  it('keeps the public page the same at the expiry instant, and closes the reel for a session', async () => {
    const { ctx, share } = await standard({ expiresAt: START + DAY });
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    clock.t = START + DAY - 1;
    expect(await (await req(ctx, 'GET', share.token, '')).json()).toEqual({ state: 'verify' });
    expect((await req(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(200);
    clock.t = START + DAY;
    expect(await (await req(ctx, 'GET', share.token, '')).json()).toEqual({ state: 'verify' });
    expect((await req(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(410);
  });
});

// ------------------------------------------------------------------ code request

describe('POST /otp/request', () => {
  it('mails a code to any address on a live link (forwarding is allowed) and always answers 202', async () => {
    const { ctx, share } = await standard();
    const res = await requestCode(ctx, share.token, '  Stranger@Other.COM ');
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, message: VIEWER_CODE_REQUESTED });
    const mail = await outbox();
    expect(mail.map((m) => m.to_email)).toEqual(['stranger@other.com']);
    expect(mail[0]?.subject).toContain('Q4 demo');
  });

  it('sends nothing for unknown, revoked or expired links, but answers the same 202', async () => {
    const { ctx, share } = await standard();
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, share.id)
      .run();
    const unknown = (await newShareToken()).token;
    const a = await requestCode(ctx, unknown, 'jane@client.com');
    const b = await requestCode(ctx, share.token, 'jane@client.com');
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(await a.text()).toBe(await b.text());
    expect(await outbox()).toEqual([]);
    expect((await rows('SELECT id FROM otp_challenges')).length).toBe(0);
  });

  it('allows 5 per address per link per 15 minutes; the 6th is 429 with Retry-After', async () => {
    const { ctx, share } = await standard();
    for (let i = 1; i <= 5; i++) {
      expect((await requestCode(ctx, share.token, 'jane@client.com')).status, `request ${i}`).toBe(
        202,
      );
    }
    const res = await requestCode(ctx, share.token, 'jane@client.com');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('900');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    // Another address on the same link is unaffected; so is the same address after the window.
    expect((await requestCode(ctx, share.token, 'bob@client.com')).status).toBe(202);
    clock.t += 15 * MIN;
    expect((await requestCode(ctx, share.token, 'jane@client.com')).status).toBe(202);
  });

  it('rate limits a dead link exactly like a live one', async () => {
    const { ctx } = await standard();
    const unknown = (await newShareToken()).token;
    for (let i = 0; i < 5; i++) await requestCode(ctx, unknown, 'jane@client.com');
    expect((await requestCode(ctx, unknown, 'jane@client.com')).status).toBe(429);
  });

  it('allows 20 per /24 network per 15 minutes; the 21st is 429, another network is not', async () => {
    const { ctx, share } = await standard();
    for (let i = 0; i < 20; i++) {
      expect(
        (await requestCode(ctx, share.token, `user${i}@client.com`, `192.0.2.${i + 1}`)).status,
      ).toBe(202);
    }
    const over = await requestCode(ctx, share.token, 'user99@client.com', '192.0.2.200');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe('900');
    expect((await requestCode(ctx, share.token, 'user99@client.com', '192.0.3.1')).status).toBe(
      202,
    );
  });

  it('decides the limit before issuing anything', async () => {
    const rateLimiter: RateLimiter = {
      hit: () => Promise.resolve({ allowed: false, retryAfterMs: 61_000 }),
    };
    const { ctx, share } = await standard();
    const limited = { ...ctx, app: testApp(testDeps({ clock, rateLimiter })) };
    const res = await requestCode(limited, share.token, 'jane@client.com');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('61');
    expect((await rows('SELECT id FROM otp_challenges')).length).toBe(0);
  });

  it('answers 202 for a refused lock, an inactive link, a disabled mailer, and an allowed address', async () => {
    const body = { ok: true, message: VIEWER_CODE_REQUESTED };

    const locked = await standard();
    await env.DB.prepare('UPDATE shares SET domain_lock = ? WHERE id = ?')
      .bind(JSON.stringify(['buyer.example']), locked.share.id)
      .run();
    const refused = await requestCode(locked.ctx, locked.share.token, 'stranger@other.com');
    expect(refused.status).toBe(202);
    expect(await refused.json()).toEqual(body);

    const dead = await standard();
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, dead.share.id)
      .run();
    const inactive = await requestCode(dead.ctx, dead.share.token, 'jane@client.com');
    expect(inactive.status).toBe(202);
    expect(await inactive.json()).toEqual(body);

    const mailer: Mailer = { send: () => Promise.reject(new MailerDisabledError()) };
    const quiet = { ...(await standard()).ctx, app: testApp(testDeps({ clock, mailer })) };
    const open = await seedShare(quiet, [(await seedVideo(quiet)).videoId]);
    const muted = await requestCode(quiet, open.token, 'jane@client.com');
    expect(muted.status).toBe(202);
    expect(await muted.json()).toEqual(body);

    const live = await standard();
    const allowed = await requestCode(live.ctx, live.share.token, 'ana@buyer.example');
    expect(allowed.status).toBe(202);
    expect(await allowed.json()).toEqual(body);

    const mailed = (await outbox()).map((m) => m.to_email);
    expect(mailed).toEqual(['ana@buyer.example']);
    expect(mailed).not.toContain('stranger@other.com');
    expect(mailed).not.toContain('jane@client.com');
  });

  it('stays 202 when the mailer is switched off or fails, logging no address', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const failure of [new MailerDisabledError(), new Error('smtp down jane@client.com')]) {
      const mailer: Mailer = { send: () => Promise.reject(failure) };
      const ctx = { ...(await standard()).ctx, app: testApp(testDeps({ clock, mailer })) };
      const share = await seedShare(ctx, [(await seedVideo(ctx)).videoId]);
      expect((await requestCode(ctx, share.token, 'jane@client.com')).status).toBe(202);
    }
    expect(JSON.stringify(err.mock.calls)).not.toContain('jane@client.com');
    err.mockRestore();
  });

  it('rejects a malformed body with 400', async () => {
    const { ctx, share } = await standard();
    const res = await req(ctx, 'POST', share.token, '/otp/request', { json: { email: 'nope' } });
    expect(res.status).toBe(400);
  });
});

// ------------------------------------------------------------------ verification

describe('POST /otp/verify', () => {
  it('sets a __Host- cookie (HttpOnly, Secure, Lax, Path=/) whose token is not what the database stores', async () => {
    const { ctx, share } = await standard();
    const { res, cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    expect(await res.json()).toEqual({ ok: true });
    const set = res.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/^__Host-vision_viewer=[A-Za-z0-9_-]{43};/);
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', `Max-Age=${7 * 86400}`]) {
      expect(set, attr).toContain(attr);
    }
    expect(set).not.toContain('Domain');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const token = cookie.split('=')[1] ?? '';
    const [session] = await rows<{ id_hash: string }>('SELECT id_hash FROM viewer_sessions');
    expect(session?.id_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(session?.id_hash).not.toContain(token);
  });

  it('ends the session with the share when that is sooner than 7 days, but keeps the cookie for 7 days', async () => {
    const { ctx, share } = await standard({ expiresAt: START + DAY });
    const { res, cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    expect(res.headers.get('set-cookie')).toContain(`Max-Age=${7 * 86400}`);
    const [s] = await rows<{ expires_at: number }>('SELECT expires_at FROM viewer_sessions');
    expect(s?.expires_at).toBe(START + DAY);
    clock.t = START + DAY;
    expect((await req(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(410);
  });

  it('a short-lived share does not take the cookie of the others with it', async () => {
    const ctx = await setup();
    const long = await seedShare(ctx, [(await seedVideo(ctx)).videoId], { expiresAt: null });
    const short = await seedShare(ctx, [(await seedVideo(ctx)).videoId], {
      expiresAt: START + 60 * MIN,
    });
    const first = await verifyAs(ctx, long.token, 'jane@client.com');
    const second = await verifyAs(ctx, short.token, 'jane@client.com', first.cookie);
    expect(second.res.headers.get('set-cookie')).toContain(`Max-Age=${7 * 86400}`);
    clock.t = START + 2 * 60 * MIN;
    expect((await req(ctx, 'GET', long.token, '/reel', { cookie: second.cookie })).status).toBe(
      200,
    );
    expect((await req(ctx, 'GET', short.token, '/reel', { cookie: second.cookie })).status).toBe(
      410,
    );
  });

  it('prunes at verify: expired tokens and an older session of the same share free their slots', async () => {
    const ctx = await setup();
    const short = await seedShare(ctx, [(await seedVideo(ctx)).videoId], {
      expiresAt: START + MIN,
    });
    const other = await seedShare(ctx, [(await seedVideo(ctx)).videoId], { expiresAt: null });
    const target = await seedShare(ctx, [(await seedVideo(ctx)).videoId], { expiresAt: null });
    const a = await verifyAs(ctx, short.token, 'jane@client.com');
    const b = await verifyAs(ctx, other.token, 'jane@client.com', a.cookie);
    const c = await verifyAs(ctx, target.token, 'jane@client.com', b.cookie);
    expect((c.cookie.split('=')[1] ?? '').split('.')).toHaveLength(3);
    clock.t = START + 5 * MIN; // `short` has expired
    const d = await verifyAs(ctx, target.token, 'jane@client.com', c.cookie); // same share again
    const tokens = (d.cookie.split('=')[1] ?? '').split('.');
    // new session + the live session of the OTHER share only
    expect(tokens).toHaveLength(2);
    expect(tokens[1]).toBe(b.cookie.split('=')[1]?.split('.')[0]);
    expect((await req(ctx, 'GET', other.token, '/reel', { cookie: d.cookie })).status).toBe(200);
    expect((await req(ctx, 'GET', target.token, '/reel', { cookie: d.cookie })).status).toBe(200);
  });

  it('never expires a session later than 7 days, even for a share that never expires', async () => {
    const { ctx, share } = await standard({ expiresAt: null });
    await verifyAs(ctx, share.token, 'jane@client.com');
    const [s] = await rows<{ expires_at: number }>('SELECT expires_at FROM viewer_sessions');
    expect(s?.expires_at).toBe(START + 7 * DAY);
  });

  it('treats "  Jane@Client.COM " and jane@client.com as one invited viewer, not a forward', async () => {
    const { ctx, share } = await standard();
    await verifyAs(ctx, share.token, '  Jane@Client.COM ');
    await verifyAs(ctx, share.token, 'jane@client.com');
    expect(await rows('SELECT email, domain, origin FROM viewers')).toEqual([
      { email: 'jane@client.com', domain: 'client.com', origin: 'invited' },
    ]);
    expect(await rows('SELECT id FROM notifications')).toEqual([]);
    expect((await outbox()).filter((m) => m.to_email === 'sender.name@mantu.com')).toEqual([]);
  });

  it('records an unknown address as a forward and tells the creator once (notification and email)', async () => {
    const { ctx, share } = await standard();
    await verifyAs(ctx, share.token, 'Stranger@Other.com');
    await verifyAs(ctx, share.token, 'stranger@other.com'); // verifying again is not a second forward
    expect(await rows('SELECT email, domain, origin FROM viewers')).toEqual([
      { email: 'stranger@other.com', domain: 'other.com', origin: 'forward' },
    ]);
    const notes = await rows<{ user_id: string; kind: string; payload: string }>(
      'SELECT user_id, kind, payload FROM notifications',
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ user_id: ctx.creator.id, kind: 'share_forwarded' });
    expect(JSON.parse(notes[0]?.payload ?? '{}')).toMatchObject({
      shareId: share.id,
      email: 'stranger@other.com',
      domain: 'other.com',
    });
    const mails = (await outbox()).filter((m) => m.to_email === 'sender.name@mantu.com');
    expect(mails).toHaveLength(1);
    expect(mails[0]?.subject).toBe('Your screening was forwarded');
    expect(mails[0]?.text).toContain('stranger@other.com');
  });

  it('logs a failed forward-notice email without the address or the link', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const real = testDeps({ clock });
    const mailer: Mailer = {
      send: (m) =>
        m.to === 'sender.name@mantu.com'
          ? Promise.reject(new Error(`boom ${m.to} stranger@other.com`))
          : real.mailer.send(m),
    };
    const ctx = { ...(await standard()).ctx, app: testApp({ ...real, mailer }) };
    const share = await seedShare(ctx, [(await seedVideo(ctx)).videoId]);
    const { res } = await verifyAs(ctx, share.token, 'stranger@other.com');
    expect(res.status).toBe(200);
    expect(JSON.stringify(err.mock.calls)).not.toMatch(/stranger@other\.com|sender\.name|boom/);
    expect(JSON.stringify(err.mock.calls)).not.toContain(share.token);
    err.mockRestore();
  });

  it('writes a viewer.verify audit row with ids only', async () => {
    const { ctx, share } = await standard();
    await verifyAs(ctx, share.token, 'jane@client.com');
    const [viewer] = await rows<{ id: string }>('SELECT id FROM viewers');
    const audit = await rows<Record<string, unknown>>(
      `SELECT actor_type, actor_id, action, target_type, target_id, metadata, ip_prefix FROM audit_log WHERE action = 'viewer.verify'`,
    );
    expect(audit).toEqual([
      {
        actor_type: 'viewer',
        actor_id: viewer?.id,
        action: 'viewer.verify',
        target_type: 'share',
        target_id: share.id,
        metadata: null,
        ip_prefix: '203.0.113.0/24',
      },
    ]);
  });

  it('answers a wrong, reused, expired, locked, never-issued or dead-link code with one identical 400', async () => {
    const { ctx, share } = await standard();
    const attempt = async (token: string, email: string, code: string) => {
      const res = await req(ctx, 'POST', token, '/otp/verify', { json: { email, code } });
      return { status: res.status, body: await res.text(), cookie: res.headers.get('set-cookie') };
    };
    const results = [];
    // never issued
    results.push(await attempt(share.token, 'nobody@client.com', '123456'));
    // wrong
    await requestCode(ctx, share.token, 'jane@client.com');
    const real = await latestCode('jane@client.com');
    const wrong = real === '000000' ? '000001' : '000000';
    results.push(await attempt(share.token, 'jane@client.com', wrong));
    // reused
    await verifyAs(ctx, share.token, 'jane@client.com');
    results.push(
      await attempt(share.token, 'jane@client.com', await latestCode('jane@client.com')),
    );
    // expired
    await requestCode(ctx, share.token, 'bob@client.com');
    const bobCode = await latestCode('bob@client.com');
    clock.t += 11 * MIN;
    results.push(await attempt(share.token, 'bob@client.com', bobCode));
    // locked after 5 wrong tries
    await requestCode(ctx, share.token, 'eve@client.com');
    const eveCode = await latestCode('eve@client.com');
    const eveWrong = eveCode === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) await attempt(share.token, 'eve@client.com', eveWrong);
    results.push(await attempt(share.token, 'eve@client.com', eveCode));
    // dead link
    results.push(await attempt((await newShareToken()).token, 'jane@client.com', real));

    for (const r of results) {
      expect(r.status).toBe(400);
      expect(r.cookie).toBeNull();
    }
    expect(new Set(results.map((r) => r.body)).size).toBe(1);
    expect(JSON.parse(results[0]?.body ?? '{}')).toMatchObject({
      error: { code: 'validation', message: 'Invalid or expired code' },
    });
  });

  it('does not accept a code issued for another screening', async () => {
    const { ctx, share } = await standard();
    const other = await seedShare(ctx, [(await seedVideo(ctx)).videoId]);
    await requestCode(ctx, share.token, 'jane@client.com');
    const res = await req(ctx, 'POST', other.token, '/otp/verify', {
      json: { email: 'jane@client.com', code: await latestCode('jane@client.com') },
    });
    expect(res.status).toBe(400);
  });

  it('allows 50 checks per /24 network per 15 minutes; the 51st is 429', async () => {
    const { ctx, share } = await standard();
    const check = (ip: string) =>
      req(ctx, 'POST', share.token, '/otp/verify', {
        json: { email: 'jane@client.com', code: '000000' },
        ip,
      });
    for (let i = 0; i < 50; i++) expect((await check(`192.0.2.${(i % 250) + 1}`)).status).toBe(400);
    const over = await check('192.0.2.77');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe('900');
    expect((await check('192.0.9.1')).status).toBe(400);
    clock.t += 15 * MIN;
    expect((await check('192.0.2.77')).status).toBe(400);
  });
});

// ------------------------------------------------------------------ the viewer cookie

describe('viewer cookie', () => {
  it('holds one session per screening, newest first, so a customer verifies each only once', async () => {
    const ctx = await setup();
    const a = await seedShare(ctx, [(await seedVideo(ctx)).videoId]);
    const b = await seedShare(ctx, [(await seedVideo(ctx)).videoId]);
    const first = await verifyAs(ctx, a.token, 'jane@client.com');
    const second = await verifyAs(ctx, b.token, 'jane@client.com', first.cookie);
    const tokens = (second.cookie.split('=')[1] ?? '').split('.');
    expect(tokens).toHaveLength(2);
    expect(tokens[1]).toBe(first.cookie.split('=')[1]);
    for (const token of [a.token, b.token]) {
      expect((await req(ctx, 'GET', token, '/reel', { cookie: second.cookie })).status).toBe(200);
    }
  });

  it('drops the oldest session beyond five', async () => {
    const ctx = await setup();
    const all = [];
    for (let i = 0; i < 6; i++) all.push(await seedShare(ctx, [(await seedVideo(ctx)).videoId]));
    let cookie: string | undefined;
    for (const s of all) cookie = (await verifyAs(ctx, s.token, 'jane@client.com', cookie)).cookie;
    expect((cookie?.split('=')[1] ?? '').split('.')).toHaveLength(5);
    expect(
      (await req(ctx, 'GET', all[0]?.token ?? '', '/reel', cookie ? { cookie } : {})).status,
    ).toBe(401);
    for (const s of all.slice(1)) {
      expect((await req(ctx, 'GET', s.token, '/reel', cookie ? { cookie } : {})).status).toBe(200);
    }
  });

  it('ignores malformed tokens in the cookie and still honours a valid one next to them', async () => {
    const { ctx, share } = await standard();
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const mixed = `${COOKIE}=garbage.${cookie.split('=')[1]}.%00..${'a'.repeat(500)}`;
    expect((await req(ctx, 'GET', share.token, '/reel', { cookie: mixed })).status).toBe(200);
    expect(
      (await req(ctx, 'GET', share.token, '/reel', { cookie: `${COOKIE}=garbage.x..` })).status,
    ).toBe(401);
  });
});

// ------------------------------------------------------------------ reel

describe('GET /reel', () => {
  it('needs a viewer session', async () => {
    const { ctx, share } = await standard();
    expect((await req(ctx, 'GET', share.token, '/reel')).status).toBe(401);
  });

  it('will not show share B to a viewer session of share A', async () => {
    const { ctx, share } = await standard();
    const other = await seedShare(ctx, [(await seedVideo(ctx, { title: 'Secret' })).videoId]);
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const res = await req(ctx, 'GET', other.token, '/reel', { cookie });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain('Secret');
  });

  it('lists the videos in order with posters, chapters, watermark, viewer and sender', async () => {
    const ctx = await setup();
    const one = await seedVideo(ctx, { title: 'One', durationMs: 60_000, chapters: true });
    const two = await seedVideo(ctx, { title: 'Two', durationMs: 30_000 });
    const share = await seedShare(ctx, [two.videoId, one.videoId], { watermark: false });
    const { cookie } = await verifyAs(ctx, share.token, 'Jane@Client.com');
    const res = await req(ctx, 'GET', share.token, '/reel', { cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.json()).toEqual({
      title: 'Q4 demo',
      message: 'Have a look',
      expiresAt: START + 30 * DAY,
      sender: { name: 'Sender Name', email: 'sender.name@mantu.com' },
      viewerEmail: 'jane@client.com',
      access: 'email',
      watermark: false,
      consent: { required: true, analytics: null, policyVersion: 'viewer-analytics-v1' },
      items: [
        {
          videoId: two.videoId,
          title: 'Two',
          durationMs: 30_000,
          posterUrl: `/api/public/s/${share.token}/videos/${two.videoId}/poster`,
          chapters: [],
          illustrative: false,
          available: true,
        },
        {
          videoId: one.videoId,
          title: 'One',
          durationMs: 60_000,
          posterUrl: `/api/public/s/${share.token}/videos/${one.videoId}/poster`,
          chapters: [{ startMs: 0, title: 'Intro' }],
          illustrative: false,
          available: true,
        },
      ],
    });
  });

  it('never exposes storage keys, hashes or other viewers', async () => {
    const { ctx, share } = await standard();
    await verifyAs(ctx, share.token, 'other.person@client.com');
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const text = await (await req(ctx, 'GET', share.token, '/reel', { cookie })).text();
    expect(text).not.toMatch(
      /other\.person|hls|posters\/|token_hash|tokenHash|createdBy|versions\//,
    );
  });

  it('flags a video that is no longer published as unavailable (re-checked on every read)', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    await env.DB.prepare(`UPDATE videos SET status = 'archived' WHERE id = ?`)
      .bind(v.videoId)
      .run();
    const body = (await (await req(ctx, 'GET', share.token, '/reel', { cookie })).json()) as {
      items: { available: boolean; posterUrl: string | null; chapters: unknown[] }[];
    };
    expect(body.items[0]).toMatchObject({ available: false, posterUrl: null, chapters: [] });
  });

  it('is 410 once the screening is revoked or has expired, with the session cookie still presented', async () => {
    const { ctx, share } = await standard({ expiresAt: START + DAY });
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    expect((await req(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(200);
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START + 1, share.id)
      .run();
    const revoked = await req(ctx, 'GET', share.token, '/reel', { cookie });
    expect(revoked.status).toBe(410);
    expect(revoked.headers.get('referrer-policy')).toBe('no-referrer');

    await env.DB.prepare('UPDATE shares SET revoked_at = NULL WHERE id = ?').bind(share.id).run();
    clock.t = START + DAY;
    expect((await req(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(410);
  });

  it('still lets a verified viewer withdraw after a revoke or an expiry, without reopening the screening', async () => {
    const withdraw = async (ended: 'revoked' | 'expired') => {
      const { ctx, v, share } = await standard({ expiresAt: START + DAY });
      const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
      expect(
        (
          await req(ctx, 'POST', share.token, '/events', {
            json: { videoId: v.videoId, type: 'play', positionMs: 0, watchedDeltaMs: 0 },
            cookie,
          })
        ).status,
      ).toBe(204);
      if (ended === 'revoked') {
        await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
          .bind(START + 1000, share.id)
          .run();
      } else {
        clock.t = START + DAY;
      }

      const denial = await req(ctx, 'POST', share.token, '/consent', {
        json: { analytics: false, policyVersion: CONSENT_POLICY_VERSION },
        cookie,
      });
      expect(denial.status).toBe(200);
      expect(await rows('SELECT id FROM view_events WHERE share_id = ?', share.id)).toEqual([]);
      expect(await rows('SELECT share_id FROM view_stats WHERE share_id = ?', share.id)).toEqual(
        [],
      );
      expect((await req(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(410);
      expect(
        (
          await req(ctx, 'POST', share.token, '/events', {
            json: { videoId: v.videoId, type: 'play', positionMs: 0, watchedDeltaMs: 0 },
            cookie,
          })
        ).status,
      ).toBe(410);
      expect(
        (
          await req(ctx, 'POST', share.token, '/consent', {
            json: { analytics: true, policyVersion: CONSENT_POLICY_VERSION },
            cookie,
          })
        ).status,
      ).toBe(410);
    };

    await withdraw('revoked');
    await withdraw('expired');
  });

  it('lets a locked-out viewer withdraw on a live share, and still blocks Allow and playback', async () => {
    const { ctx, v, share } = await standard({ recipients: [] });
    const { cookie } = await allowedAs(ctx, share.token, 'outsider@elsewhere.test');
    expect(
      (
        await req(ctx, 'POST', share.token, '/events', {
          json: { videoId: v.videoId, type: 'play', positionMs: 0, watchedDeltaMs: 0 },
          cookie,
        })
      ).status,
    ).toBe(204);
    await env.DB.prepare('UPDATE shares SET domain_lock = ? WHERE id = ?')
      .bind(JSON.stringify(['buyer.example']), share.id)
      .run();

    const denial = await req(ctx, 'POST', share.token, '/consent', {
      json: { analytics: false, policyVersion: CONSENT_POLICY_VERSION },
      cookie,
    });
    expect(denial.status).toBe(200);
    expect(await rows('SELECT id FROM view_events WHERE share_id = ?', share.id)).toEqual([]);
    expect(await rows('SELECT share_id FROM view_stats WHERE share_id = ?', share.id)).toEqual([]);

    const allow = await req(ctx, 'POST', share.token, '/consent', {
      json: { analytics: true, policyVersion: CONSENT_POLICY_VERSION },
      cookie,
    });
    expect(allow.status).toBe(403);
    expect((await req(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(403);
    expect(
      (
        await req(ctx, 'POST', share.token, '/events', {
          json: { videoId: v.videoId, type: 'play', positionMs: 0, watchedDeltaMs: 0 },
          cookie,
        })
      ).status,
    ).toBe(403);
    expect(
      (await req(ctx, 'POST', share.token, `/videos/${v.videoId}/playback-grant`, { cookie }))
        .status,
    ).toBe(403);
  });

  it('is 401 for an unknown token with no session, like a revoked one', async () => {
    const { ctx } = await standard();
    expect((await req(ctx, 'GET', (await newShareToken()).token, '/reel')).status).toBe(401);
  });

  it('answers unknown, revoked and expired tokens with the same status, body, headers and database work', async () => {
    const { ctx, share: revokedShare } = await standard({ expiresAt: START + DAY });
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START + 1, revokedShare.id)
      .run();
    const { share: expiredShare } = await standard({ expiresAt: START });
    const unknownToken = (await newShareToken()).token;
    const tokens = [unknownToken, revokedShare.token, expiredShare.token];
    const snapshot = async (token: string, method: 'GET' | 'POST', path: string) => {
      const counted = await withPrepareCount(async () => {
        const res = await req(ctx, method, token, path, {
          cookie: FORGED_COOKIE,
          ...(method === 'POST'
            ? { json: { analytics: false, policyVersion: CONSENT_POLICY_VERSION } }
            : {}),
        });
        const relevant = ['cache-control', 'content-type'].map(
          (name) => `${name}: ${res.headers.get(name) ?? ''}`,
        );
        return {
          status: res.status,
          body: Buffer.from(await res.arrayBuffer()),
          headers: relevant,
        };
      });
      return { ...counted.value, calls: counted.calls, sessionLookups: counted.sessionLookups };
    };
    for (const [method, path] of [
      ['GET', ''],
      ['GET', '/reel'],
      ['POST', '/consent'],
    ] as const) {
      // One token at a time: the prepare counter is process-wide.
      const shots = [];
      for (const token of tokens) shots.push(await snapshot(token, method, path));
      const [unknownShot, revokedShot, expiredShot] = shots;
      expect(revokedShot).toEqual(unknownShot);
      expect(expiredShot).toEqual(unknownShot);
      if (path === '/consent') expect(unknownShot?.sessionLookups).toBeGreaterThan(0);
    }
    const reel = await snapshot(unknownToken, 'GET', '/reel');
    const consent = await snapshot(unknownToken, 'POST', '/consent');
    expect(consent.status).toBe(reel.status);
    expect(consent.body).toEqual(reel.body);
    expect(consent.headers).toEqual(reel.headers);
  });

  it('gives live, dead and unknown tokens the same unauthenticated status, body shape and headers', async () => {
    const { ctx, share: liveShare } = await standard();
    const { share: deadShare } = await standard();
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START + 1, deadShare.id)
      .run();
    const unknownToken = (await newShareToken()).token;
    const shapeOf = (body: Buffer): unknown => {
      const walk = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(walk);
        if (value !== null && typeof value === 'object') {
          return Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, walk((value as Record<string, unknown>)[key])]),
          );
        }
        return typeof value;
      };
      return walk(JSON.parse(body.toString('utf8')) as unknown);
    };
    const shoot = async (token: string, method: 'GET' | 'POST', path: string, cookie?: string) => {
      const res = await req(ctx, method, token, path, {
        ...(cookie ? { cookie } : {}),
        ...(method === 'POST'
          ? { json: { analytics: false, policyVersion: CONSENT_POLICY_VERSION } }
          : {}),
      });
      const body = Buffer.from(await res.arrayBuffer());
      const headers = [...res.headers.entries()].map(([name, value]) => `${name}: ${value}`).sort();
      return { status: res.status, body, shape: shapeOf(body), headers };
    };
    for (const [method, path] of [
      ['GET', ''],
      ['GET', '/reel'],
      ['POST', '/consent'],
    ] as const) {
      for (const cookie of [undefined, FORGED_COOKIE]) {
        const live = await shoot(liveShare.token, method, path, cookie);
        const dead = await shoot(deadShare.token, method, path, cookie);
        const unknown = await shoot(unknownToken, method, path, cookie);
        expect(dead).toEqual(live);
        expect(unknown).toEqual(live);
      }
    }
  });

  it('refuses a session that has itself expired', async () => {
    const { ctx, share } = await standard({ expiresAt: null });
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    clock.t = START + 7 * DAY;
    expect((await req(ctx, 'GET', share.token, '/reel', { cookie })).status).toBe(401);
  });
});

describe('GET /videos/:videoId/poster', () => {
  it('serves the poster to a viewer of the share, not to others, not for unavailable videos', async () => {
    const { ctx, v, share } = await standard();
    const path = `/videos/${v.videoId}/poster`;
    expect((await req(ctx, 'GET', share.token, path)).status).toBe(401);
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const ok = await req(ctx, 'GET', share.token, path, { cookie });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/jpeg');
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(new TextDecoder().decode(await ok.arrayBuffer())).toBe(`POSTER-${v.videoId}`);
    const foreign = await seedVideo(ctx);
    expect(
      (await req(ctx, 'GET', share.token, `/videos/${foreign.videoId}/poster`, { cookie })).status,
    ).toBe(404);
    expect(
      (await req(ctx, 'GET', share.token, '/videos/not-an-id/poster', { cookie })).status,
    ).toBe(404);
    await env.DB.prepare(`UPDATE videos SET status = 'archived' WHERE id = ?`)
      .bind(v.videoId)
      .run();
    expect((await req(ctx, 'GET', share.token, path, { cookie })).status).toBe(404);
  });

  it('does not store the poster, so a rights block is not served from cache', async () => {
    const { ctx, v, share } = await standard();
    const path = `/videos/${v.videoId}/poster`;
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const putRights = (status: string, expiresAt: number | null) =>
      env.DB.prepare(
        `INSERT INTO video_rights (video_id, status, channels, expires_at, updated_at)
         VALUES (?, ?, '[]', ?, ?)
         ON CONFLICT(video_id) DO UPDATE SET
           status = excluded.status,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      )
        .bind(v.videoId, status, expiresAt, START)
        .run();

    const ok = await req(ctx, 'GET', share.token, path, { cookie });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(new TextDecoder().decode(await ok.arrayBuffer())).toBe(`POSTER-${v.videoId}`);

    await putRights('revoked', null);
    const revoked = await req(ctx, 'GET', share.token, path, { cookie });
    expect(revoked.status).toBe(404);
    expect(revoked.headers.get('cache-control')).toContain('no-store');
    expect(revoked.headers.get('cache-control')).not.toContain('max-age');
    expect(await revoked.text()).not.toContain(`POSTER-${v.videoId}`);

    await putRights('cleared', START);
    const expired = await req(ctx, 'GET', share.token, path, { cookie });
    expect(expired.status).toBe(404);
    expect(expired.headers.get('cache-control')).toContain('no-store');
    expect(await expired.text()).not.toContain(`POSTER-${v.videoId}`);
  });
});

// ------------------------------------------------------------------ playback grants

describe('POST /videos/:videoId/playback-grant', () => {
  const grantOf = (ctx: Ctx, token: string, videoId: string, cookie?: string, json?: unknown) =>
    req(ctx, 'POST', token, `/videos/${videoId}/playback-grant`, {
      ...(cookie ? { cookie } : {}),
      ...(json === undefined ? {} : { json }),
    });
  const play = (ctx: Ctx, grant: string) =>
    ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`);

  it('issues a viewer-bound grant that plays the published version', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const res = await grantOf(ctx, share.token, v.videoId, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const body = (await res.json()) as {
      grant: string;
      exp: number;
      now: number;
      base: string;
    };
    const [viewer] = await rows<{ id: string }>('SELECT id FROM viewers');
    expect(await verifyGrant(body.grant, env.PLAYBACK_SECRET, START)).toEqual({
      sub: `viewer:${viewer?.id}`,
      shareId: share.id,
      videoId: v.videoId,
      versionId: v.versionId,
      exp: START + 300_000,
    });
    expect(body.exp).toBe(START + 300_000);
    expect(body.now).toBe(START);
    expect(body.base).toBe(`/api/play/${body.grant}/`);
    const manifest = await play(ctx, body.grant);
    expect(manifest.status).toBe(200);
    expect(new TextDecoder().decode(await manifest.arrayBuffer())).toContain('#EXTM3U');
  });

  it('gives a native-HLS grant the video length plus 30 minutes, but never beyond the session', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const body = (await (
      await grantOf(ctx, share.token, v.videoId, cookie, { native: true })
    ).json()) as { exp: number };
    expect(body.exp).toBe(START + (90 + 30 * 60) * 1000);

    const short = await standard({ expiresAt: START + 2 * MIN });
    const c2 = (await verifyAs(short.ctx, short.share.token, 'jane@client.com')).cookie;
    const capped = (await (
      await grantOf(short.ctx, short.share.token, short.v.videoId, c2)
    ).json()) as { exp: number };
    expect(capped.exp).toBe(START + 2 * MIN);
  });

  it('needs a session of this share and a video that is in it and available', async () => {
    const { ctx, v, share } = await standard();
    expect((await grantOf(ctx, share.token, v.videoId)).status).toBe(401);
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const foreign = await seedVideo(ctx);
    expect((await grantOf(ctx, share.token, foreign.videoId, cookie)).status).toBe(404);
    const other = await seedShare(ctx, [foreign.videoId]);
    expect((await grantOf(ctx, other.token, foreign.videoId, cookie)).status).toBe(401);
    await env.DB.prepare(`UPDATE videos SET status = 'archived' WHERE id = ?`)
      .bind(v.videoId)
      .run();
    expect((await grantOf(ctx, share.token, v.videoId, cookie)).status).toBe(404);
  });

  it('after a revoke: no new grant (410) and an issued grant stops at its next manifest fetch', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const { grant } = (await (await grantOf(ctx, share.token, v.videoId, cookie)).json()) as {
      grant: string;
    };
    expect((await play(ctx, grant)).status).toBe(200);
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START + 1, share.id)
      .run();
    expect((await grantOf(ctx, share.token, v.videoId, cookie)).status).toBe(410);
    expect((await play(ctx, grant)).status).toBe(403);
  });

  it('cuts a native grant segment the moment the screening is revoked', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const { grant, exp } = (await (
      await grantOf(ctx, share.token, v.videoId, cookie, { native: true })
    ).json()) as { grant: string; exp: number };
    expect(exp).toBeGreaterThan(START);
    const segment = `${ORIGIN}/api/play/${grant}/720p/seg_00000.ts`;
    await env.BUCKET.put(
      `videos/${v.videoId}/versions/${v.versionId}/hls/720p/seg_00000.ts`,
      'SEG',
    );
    expect((await ctx.app.request(segment)).status).toBe(200);
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START + 1, share.id)
      .run();
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`)).status).toBe(403);
    expect((await ctx.app.request(segment)).status).toBe(403);
    expect((await ctx.app.request(segment, { headers: { Range: 'bytes=0-1' } })).status).toBe(403);
  });

  it('refuses a segment, including a byte range, once story rights are revoked or expired', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const { grant, exp } = (await (
      await grantOf(ctx, share.token, v.videoId, cookie, { native: true })
    ).json()) as { grant: string; exp: number };
    expect(exp).toBeGreaterThan(clock.t);
    const segment = `${ORIGIN}/api/play/${grant}/720p/seg_00000.ts`;
    await env.BUCKET.put(
      `videos/${v.videoId}/versions/${v.versionId}/hls/720p/seg_00000.ts`,
      'SEG',
    );
    const putRights = (status: string, expiresAt: number | null) =>
      env.DB.prepare(
        `INSERT INTO video_rights (video_id, status, channels, expires_at, updated_at)
         VALUES (?, ?, '[]', ?, ?)
         ON CONFLICT(video_id) DO UPDATE SET
           status = excluded.status,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      )
        .bind(v.videoId, status, expiresAt, START)
        .run();
    const fetchSegment = (range?: string) =>
      ctx.app.request(segment, range ? { headers: { Range: range } } : undefined);
    const textOf = async (res: Response) => new TextDecoder().decode(await res.arrayBuffer());

    const open = await fetchSegment();
    expect(open.status).toBe(200);
    expect(open.headers.get('cache-control')).toBe('private, no-store');
    expect(await textOf(open)).toBe('SEG');
    const openRange = await fetchSegment('bytes=0-1');
    expect(openRange.status).toBe(206);
    expect(openRange.headers.get('cache-control')).toBe('private, no-store');

    // A rights record that still allows sharing is not itself a refusal.
    await putRights('cleared', START + DAY);
    expect((await fetchSegment()).status).toBe(200);
    expect((await fetchSegment('bytes=0-1')).status).toBe(206);

    await putRights('revoked', null);
    const revoked = await fetchSegment();
    expect(revoked.status).toBe(404);
    expect(await textOf(revoked)).not.toContain('SEG');
    const revokedRange = await fetchSegment('bytes=0-1');
    expect(revokedRange.status).toBe(404);
    expect(await textOf(revokedRange)).not.toContain('SEG');

    await putRights('cleared', START);
    const expired = await fetchSegment();
    expect(expired.status).toBe(404);
    expect(await textOf(expired)).not.toContain('SEG');
    const expiredRange = await fetchSegment('bytes=0-1');
    expect(expiredRange.status).toBe(404);
    expect(await textOf(expiredRange)).not.toContain('SEG');
  });

  it('stops honouring a grant when the share no longer lists the video', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const { grant } = (await (await grantOf(ctx, share.token, v.videoId, cookie)).json()) as {
      grant: string;
    };
    expect((await play(ctx, grant)).status).toBe(200);
    await env.DB.prepare('DELETE FROM share_items WHERE share_id = ?').bind(share.id).run();
    expect((await play(ctx, grant)).status).toBe(403);
  });

  it('stops honouring a grant that is still within its lifetime once the share has expired', async () => {
    const { ctx, v, share } = await standard({ expiresAt: START + 10 * MIN });
    const { cookie } = await verifyAs(ctx, share.token, 'jane@client.com');
    const { grant } = (await (await grantOf(ctx, share.token, v.videoId, cookie)).json()) as {
      grant: string;
    };
    const claims = await verifyGrant(grant, env.PLAYBACK_SECRET, START);
    if (!claims) throw new Error('grant did not verify');
    const longLived = await signGrant({ ...claims, exp: START + DAY }, env.PLAYBACK_SECRET);
    clock.t = START + 10 * MIN - 1;
    expect((await play(ctx, longLived)).status).toBe(200);
    clock.t = START + 10 * MIN;
    expect((await play(ctx, longLived)).status).toBe(403);
  });

  it('refuses viewer grants forged without a share or for a viewer of a different share', async () => {
    const { ctx, v, share } = await standard();
    await verifyAs(ctx, share.token, 'jane@client.com');
    const [viewer] = await rows<{ id: string }>('SELECT id FROM viewers');
    const other = await seedShare(ctx, [v.videoId]);
    const claims = {
      sub: `viewer:${viewer?.id}`,
      videoId: v.videoId,
      versionId: v.versionId,
      exp: START + 60_000,
    };
    for (const forged of [
      claims,
      { ...claims, shareId: other.id },
      { ...claims, shareId: newId() },
    ]) {
      const grant = await signGrant(forged, env.PLAYBACK_SECRET);
      expect((await play(ctx, grant)).status).toBe(403);
    }
    // The same viewer under their own share works.
    const real = await signGrant({ ...claims, shareId: share.id }, env.PLAYBACK_SECRET);
    expect((await play(ctx, real)).status).toBe(200);
  });
});

// ------------------------------------------------------------------ events

describe('POST /events', () => {
  const event = (
    ctx: Ctx,
    token: string,
    cookie: string | undefined,
    json: Record<string, unknown>,
  ) => req(ctx, 'POST', token, '/events', { json, ...(cookie ? { cookie } : {}) });
  const stats = () =>
    rows<Record<string, number>>(
      'SELECT opens, plays, watched_ms, max_position_ms, completed FROM view_stats',
    );

  it('folds open, play, progress and complete into one aggregate and appends every event', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
    const send = (type: string, positionMs: number, watchedDeltaMs: number) =>
      event(ctx, share.token, cookie, { videoId: v.videoId, type, positionMs, watchedDeltaMs });

    clock.t = START + 1000;
    for (const [type, pos, d] of [
      ['open', 0, 0],
      ['play', 0, 0],
      ['progress', 10_000, 10_000],
      ['progress', 20_000, 10_000],
      ['progress', 15_000, 5000], // scrubbing back never lowers the furthest position
    ] as const) {
      const res = await send(type, pos, d);
      expect(res.status, type).toBe(204);
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    }
    expect(await stats()).toEqual([
      { opens: 1, plays: 1, watched_ms: 25_000, max_position_ms: 20_000, completed: 0 },
    ]);
    await send('open', 0, 0);
    await send('complete', 90_000, 4000);
    expect(await stats()).toEqual([
      { opens: 2, plays: 1, watched_ms: 29_000, max_position_ms: 90_000, completed: 1 },
    ]);
    const events = await rows<{ type: string; position_ms: number; watched_ms: number }>(
      'SELECT type, position_ms, watched_ms FROM view_events ORDER BY rowid',
    );
    expect(events.map((e) => e.type)).toEqual([
      'open',
      'play',
      'progress',
      'progress',
      'progress',
      'open',
      'complete',
    ]);
    expect(events[2]).toEqual({ type: 'progress', position_ms: 10_000, watched_ms: 10_000 });
    const [viewer] = await rows<{ last_seen_at: number }>('SELECT last_seen_at FROM viewers');
    expect(viewer?.last_seen_at).toBe(START + 1000);
    const [row] = await rows<{ share_id: string }>('SELECT share_id FROM view_events LIMIT 1');
    expect(row?.share_id).toBe(share.id);
  });

  it('clamps watchedDeltaMs 60000 to 15000 (stored in both the event and the aggregate)', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
    const res = await event(ctx, share.token, cookie, {
      videoId: v.videoId,
      type: 'progress',
      positionMs: 5000,
      watchedDeltaMs: 60_000,
    });
    expect(res.status).toBe(204);
    expect((await stats())[0]?.watched_ms).toBe(15_000);
    expect(
      (await rows<{ watched_ms: number }>('SELECT watched_ms FROM view_events'))[0]?.watched_ms,
    ).toBe(15_000);
  });

  it('clamps positionMs into [0, duration]', async () => {
    const { ctx, v, share } = await standard(); // 90 s video
    const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
    await event(ctx, share.token, cookie, {
      videoId: v.videoId,
      type: 'progress',
      positionMs: 9_999_999,
      watchedDeltaMs: 1000,
    });
    expect((await stats())[0]?.max_position_ms).toBe(90_000);
  });

  it('rejects malformed bodies with 400 and unknown types', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
    for (const bad of [
      { videoId: v.videoId, type: 'seek', positionMs: 0, watchedDeltaMs: 0 },
      { videoId: v.videoId, type: 'play', positionMs: -1, watchedDeltaMs: 0 },
      { videoId: v.videoId, type: 'play', positionMs: 0, watchedDeltaMs: -5 },
      { videoId: v.videoId, type: 'play', positionMs: 1.5, watchedDeltaMs: 0 },
      { type: 'play', positionMs: 0, watchedDeltaMs: 0 },
    ]) {
      expect((await event(ctx, share.token, cookie, bad)).status).toBe(400);
    }
    expect(await stats()).toEqual([]);
  });

  it('404s a video that is not in the share, or no longer available, and stores nothing', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
    const foreign = await seedVideo(ctx);
    const body = { type: 'play', positionMs: 0, watchedDeltaMs: 0 };
    expect(
      (await event(ctx, share.token, cookie, { ...body, videoId: foreign.videoId })).status,
    ).toBe(404);
    await env.DB.prepare(`UPDATE videos SET status = 'archived' WHERE id = ?`)
      .bind(v.videoId)
      .run();
    expect((await event(ctx, share.token, cookie, { ...body, videoId: v.videoId })).status).toBe(
      404,
    );
    expect(await stats()).toEqual([]);
    expect(await rows('SELECT id FROM view_events')).toEqual([]);
  });

  it('needs a session of this share; 410 once the screening has ended', async () => {
    const { ctx, v, share } = await standard();
    const body = { videoId: v.videoId, type: 'play', positionMs: 0, watchedDeltaMs: 0 };
    expect((await event(ctx, share.token, undefined, body)).status).toBe(401);
    const other = await seedShare(ctx, [v.videoId]);
    const { cookie } = await allowedAs(ctx, other.token, 'jane@client.com');
    expect((await event(ctx, share.token, cookie, body)).status).toBe(401);
    const mine = (await allowedAs(ctx, share.token, 'jane@client.com', cookie)).cookie;
    expect((await event(ctx, share.token, mine, body)).status).toBe(204);
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, share.id)
      .run();
    expect((await event(ctx, share.token, mine, body)).status).toBe(410);
    expect(await rows('SELECT id FROM view_events WHERE share_id = ?', share.id)).toHaveLength(1);
  });

  it('allows 120 events a minute per viewer session; the 121st is 429', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
    const body = { videoId: v.videoId, type: 'progress', positionMs: 1000, watchedDeltaMs: 1 };
    for (let i = 1; i <= 120; i++) {
      expect((await event(ctx, share.token, cookie, body)).status, `event ${i}`).toBe(204);
    }
    const over = await event(ctx, share.token, cookie, body);
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe('60');
    expect((await stats())[0]?.watched_ms).toBe(120);
    // Another viewer's session has its own budget; the window also resets.
    const other = (await allowedAs(ctx, share.token, 'bob@client.com')).cookie;
    expect((await event(ctx, share.token, other, body)).status).toBe(204);
    clock.t += MIN;
    expect((await event(ctx, share.token, cookie, body)).status).toBe(204);
  }, 20_000);

  it('keeps each viewer’s numbers apart', async () => {
    const { ctx, v, share } = await standard();
    const jane = (await allowedAs(ctx, share.token, 'jane@client.com')).cookie;
    const bob = (await allowedAs(ctx, share.token, 'bob@client.com')).cookie;
    const body = { videoId: v.videoId, type: 'progress', positionMs: 1000, watchedDeltaMs: 1000 };
    await event(ctx, share.token, jane, body);
    await event(ctx, share.token, jane, body);
    await event(ctx, share.token, bob, body);
    const rowsByViewer = await rows<{ email: string; watched_ms: number }>(
      `SELECT v.email, s.watched_ms FROM view_stats s JOIN viewers v ON v.id = s.viewer_id ORDER BY v.email`,
    );
    expect(rowsByViewer).toEqual([
      { email: 'bob@client.com', watched_ms: 1000 },
      { email: 'jane@client.com', watched_ms: 2000 },
    ]);
  });
});

// ------------------------------------------------------------------ the public surface

describe('the public routes', () => {
  it('require the CSRF header on POST like every other API route', async () => {
    const { ctx, share } = await standard();
    const res = await ctx.app.request(`${ORIGIN}/api/public/s/${share.token}/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...IP },
      body: JSON.stringify({ email: 'jane@client.com' }),
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });
});

// ------------------------------------------------------------------ fix round 1

describe('verify limit buckets', () => {
  const staffVerify = (ctx: Ctx, ip: string) =>
    ctx.app.request(`${ORIGIN}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { ...csrfHeaders, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
      body: JSON.stringify({ email: 'sam.staff@mantu.com', code: '000000' }),
    });
  const viewerVerify = (ctx: Ctx, token: string, ip: string) =>
    req(ctx, 'POST', token, '/otp/verify', {
      json: { email: 'jane@client.com', code: '000000' },
      ip,
    });

  it('junk to a public screening from one network does not block staff sign-in there', async () => {
    const { ctx, share } = await standard();
    for (let i = 0; i < 50; i++) await viewerVerify(ctx, share.token, '192.0.2.5');
    expect((await viewerVerify(ctx, share.token, '192.0.2.6')).status).toBe(429);
    expect((await staffVerify(ctx, '192.0.2.7')).status).toBe(400);
  });

  it('junk to staff sign-in from one network does not block viewers there', async () => {
    const { ctx, share } = await standard();
    for (let i = 0; i < 50; i++) await staffVerify(ctx, '192.0.2.5');
    expect((await staffVerify(ctx, '192.0.2.6')).status).toBe(429);
    expect((await viewerVerify(ctx, share.token, '192.0.2.7')).status).toBe(400);
  });
});

describe('per-screening send ceiling', () => {
  it('stops mailing after 200 emails an hour for one screening, still answering 202', async () => {
    const { ctx, share } = await standard();
    const other = await seedShare(ctx, [(await seedVideo(ctx)).videoId]);
    for (let i = 0; i < 200; i++) {
      // Spread over addresses and networks so only the screening ceiling can bind.
      const res = await requestCode(
        ctx,
        share.token,
        `u${i}@c${i % 40}.com`,
        `10.${i % 250}.${Math.floor(i / 250)}.1`,
      );
      expect(res.status).toBe(202);
    }
    expect(await outbox()).toHaveLength(200);
    const res = await requestCode(ctx, share.token, 'late@client.com', '172.16.0.1');
    expect(res.status).toBe(202);
    expect(await outbox()).toHaveLength(200);
    expect(await rows(`SELECT 1 FROM otp_challenges WHERE email = 'late@client.com'`)).toEqual([]);
    // Another screening is unaffected, and the hour resets.
    await requestCode(ctx, other.token, 'late@client.com', '172.16.0.2');
    expect(await outbox()).toHaveLength(201);
    clock.t += 61 * MIN;
    await requestCode(ctx, share.token, 'late@client.com', '172.16.0.3');
    expect(await outbox()).toHaveLength(202);
  }, 20_000);

  it('counts forward notices against it too, without losing the in-app notification', async () => {
    const { ctx, share } = await standard();
    const limiter: RateLimiter = {
      hit: (key) =>
        Promise.resolve(
          key.startsWith('viewer:sends:') && clock.t > START
            ? { allowed: false, retryAfterMs: 1 }
            : { allowed: true, retryAfterMs: 0 },
        ),
    };
    const limited = { ...ctx, app: testApp(testDeps({ clock, rateLimiter: limiter })) };
    const email = 'stranger@other.com';
    expect((await requestCode(limited, share.token, email)).status).toBe(202);
    const code = await latestCode(email);
    clock.t = START + 1000; // from now on the ceiling is reached
    const res = await req(limited, 'POST', share.token, '/otp/verify', { json: { email, code } });
    expect(res.status).toBe(200);
    expect((await outbox()).filter((m) => m.to_email === 'sender.name@mantu.com')).toEqual([]);
    expect(await rows('SELECT id FROM notifications')).toHaveLength(1);
  });
});

describe('videos without a known duration', () => {
  it('are unavailable to grants, posters and events, as in the reel', async () => {
    const { ctx, v, share } = await standard();
    const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
    await env.DB.prepare('UPDATE video_versions SET duration_ms = NULL WHERE id = ?')
      .bind(v.versionId)
      .run();
    const reel = (await (await req(ctx, 'GET', share.token, '/reel', { cookie })).json()) as {
      items: { available: boolean }[];
    };
    expect(reel.items[0]?.available).toBe(false);
    expect(
      (await req(ctx, 'POST', share.token, `/videos/${v.videoId}/playback-grant`, { cookie }))
        .status,
    ).toBe(404);
    expect(
      (await req(ctx, 'GET', share.token, `/videos/${v.videoId}/poster`, { cookie })).status,
    ).toBe(404);
    const ev = { videoId: v.videoId, type: 'play', positionMs: 0, watchedDeltaMs: 0 };
    expect((await req(ctx, 'POST', share.token, '/events', { json: ev, cookie })).status).toBe(404);
  });
});

describe('complete events', () => {
  it('latch completion only from 90% of the duration; earlier they count as progress', async () => {
    const { ctx, v, share } = await standard(); // 90 s
    const { cookie } = await allowedAs(ctx, share.token, 'jane@client.com');
    const send = (positionMs: number) =>
      req(ctx, 'POST', share.token, '/events', {
        json: { videoId: v.videoId, type: 'complete', positionMs, watchedDeltaMs: 1000 },
        cookie,
      });
    const completed = async () =>
      (await rows<{ completed: number }>('SELECT completed FROM view_stats'))[0]?.completed;
    expect((await send(10_000)).status).toBe(204);
    expect(await completed()).toBe(0);
    expect(
      (await rows<{ type: string }>('SELECT type FROM view_events')).map((e) => e.type),
    ).toEqual(['progress']);
    expect(
      (await rows<{ watched_ms: number }>('SELECT watched_ms FROM view_stats'))[0]?.watched_ms,
    ).toBe(1000);
    await send(81_000);
    expect(await completed()).toBe(1);
  });
});

describe('fully public screenings', () => {
  it('plays with the link alone and does not ask for an email', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { chapters: true });
    const share = await seedShare(ctx, [v.videoId], { accessMode: 'public', watermark: true });

    const landing = await req(ctx, 'GET', share.token, '');
    expect(landing.status).toBe(200);
    expect(await landing.json()).toEqual({ state: 'verify' });

    const reelRes = await req(ctx, 'GET', share.token, '/reel');
    expect(reelRes.status).toBe(200);
    const reel = (await reelRes.json()) as {
      access: string;
      viewerEmail: string | null;
      watermark: boolean;
      consent: { analytics: boolean | null };
      items: { videoId: string; available: boolean }[];
    };
    expect(reel.access).toBe('public');
    expect(reel.viewerEmail).toBeNull();
    expect(reel.watermark).toBe(true);
    expect(reel.consent.analytics).toBeNull();
    expect(reel.items.map((item) => item.videoId)).toEqual([v.videoId]);

    const poster = await req(ctx, 'GET', share.token, `/videos/${v.videoId}/poster`);
    expect(poster.status).toBe(200);
    expect(new TextDecoder().decode(await poster.arrayBuffer())).toBe(`POSTER-${v.videoId}`);

    const grantRes = await req(ctx, 'POST', share.token, `/videos/${v.videoId}/playback-grant`);
    expect(grantRes.status).toBe(200);
    const body = (await grantRes.json()) as { grant: string; exp: number };
    expect(await verifyGrant(body.grant, env.PLAYBACK_SECRET, START)).toMatchObject({
      sub: `public:${share.id}`,
      shareId: share.id,
      videoId: v.videoId,
      versionId: v.versionId,
    });
    const manifest = await ctx.app.request(`${ORIGIN}/api/play/${body.grant}/master.m3u8`);
    expect(manifest.status).toBe(200);
    expect(new TextDecoder().decode(await manifest.arrayBuffer())).toContain('#EXTM3U');

    const room = await req(ctx, 'GET', share.token, '/room');
    expect(room.status).toBe(200);
    expect(await room.json()).toEqual({ available: false });

    const watched = await req(ctx, 'POST', share.token, '/events', {
      json: { videoId: v.videoId, type: 'play', positionMs: 0, watchedDeltaMs: 1000 },
    });
    expect(watched.status).toBe(401);
    expect(await rows('SELECT id FROM viewers WHERE share_id = ?', share.id)).toEqual([]);
    expect(await rows('SELECT id FROM view_events WHERE share_id = ?', share.id)).toEqual([]);

    const library = await ctx.app.request(`${ORIGIN}/api/videos`);
    expect(library.status).toBe(401);
  });

  it('keeps an email-gated screening behind the code, including after a public sibling exists', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const emailGated = await seedShare(ctx, [v.videoId]);
    const opened = await seedShare(ctx, [v.videoId], { accessMode: 'public' });
    expect((await req(ctx, 'GET', emailGated.token, '/reel')).status).toBe(401);
    expect(
      (await req(ctx, 'POST', emailGated.token, `/videos/${v.videoId}/playback-grant`)).status,
    ).toBe(401);
    expect((await req(ctx, 'GET', opened.token, '/reel')).status).toBe(200);
    const { cookie } = await verifyAs(ctx, emailGated.token, 'jane@client.com');
    expect((await req(ctx, 'GET', emailGated.token, '/reel', { cookie })).status).toBe(200);
  });

  it('stops a public link when it is revoked, switched back to email, or the story is internal', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { accessMode: 'public' });
    const { grant } = (await (
      await req(ctx, 'POST', share.token, `/videos/${v.videoId}/playback-grant`)
    ).json()) as { grant: string };
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`)).status).toBe(200);

    await env.DB.prepare(
      `INSERT INTO video_rights (video_id, status, audience, channels, updated_at) VALUES (?, 'cleared', 'internal', '[]', ?)`,
    )
      .bind(v.videoId, START)
      .run();
    const hidden = (await (await req(ctx, 'GET', share.token, '/reel')).json()) as {
      items: unknown[];
    };
    expect(hidden.items).toEqual([]);
    expect((await req(ctx, 'GET', share.token, `/videos/${v.videoId}/poster`)).status).toBe(404);
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`)).status).toBe(404);
    await env.DB.prepare('DELETE FROM video_rights WHERE video_id = ?').bind(v.videoId).run();

    await env.DB.prepare(`UPDATE shares SET access_mode = 'email' WHERE id = ?`)
      .bind(share.id)
      .run();
    expect((await req(ctx, 'GET', share.token, '/reel')).status).toBe(401);
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`)).status).toBe(403);

    await env.DB.prepare(`UPDATE shares SET access_mode = 'public', revoked_at = ? WHERE id = ?`)
      .bind(START + 1, share.id)
      .run();
    expect((await req(ctx, 'GET', share.token, '/reel')).status).toBe(410);
    expect(
      (await req(ctx, 'POST', share.token, `/videos/${v.videoId}/playback-grant`)).status,
    ).toBe(410);
  });

  it('still opens a public link when sign-in codes come from Cloudflare Access', async () => {
    const ctx = await setup({
      config: testConfig({
        AUTH_PROVIDER: 'cloudflare-access',
        ACCESS_TEAM_DOMAIN: 'acme.cloudflareaccess.com',
        ACCESS_AUD_STAFF: 'a'.repeat(64),
        ACCESS_AUD_VIEWER: 'b'.repeat(64),
      }),
    });
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { accessMode: 'public' });
    expect(
      (await req(ctx, 'POST', share.token, '/otp/request', { json: { email: 'a@b.com' } })).status,
    ).toBe(404);
    expect((await req(ctx, 'GET', share.token, '/reel')).status).toBe(200);
    expect(
      (await req(ctx, 'POST', share.token, `/videos/${v.videoId}/playback-grant`)).status,
    ).toBe(200);
  });
});
