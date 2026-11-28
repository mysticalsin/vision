import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId, newShareToken, OTP_VERIFY_IP_LIMIT, type AccessVerifier } from '@vision/core';
import { createDb, shares, users, videos } from '@vision/db';
import { csrfHeaders, ORIGIN, testApp, testConfig } from './helpers.js';

const START = 1_700_000_000_000;
const DAY = 86_400_000;
const db = createDb(env.DB);
const clock = { t: START, now: () => START };

const AUD_STAFF = 'staff-aud-0123456789abcdef0123456789abcdef';
const AUD_VIEWER = 'viewer-aud-0123456789abcdef0123456789abcdef';
const ACCESS_VARS = {
  AUTH_PROVIDER: 'cloudflare-access',
  ACCESS_TEAM_DOMAIN: 'acme.cloudflareaccess.com',
  ACCESS_AUD_STAFF: AUD_STAFF,
  ACCESS_AUD_VIEWER: AUD_VIEWER,
};

/** Cryptography is tested with the real verifier; here a token is just `<audience>|<email>`. */
const fakeVerifier: AccessVerifier = {
  async verify(token, audience) {
    const [aud, email] = token.split('|');
    return aud === audience && email ? email.toLowerCase() : null;
  },
};
const staffToken = (email: string) => `${AUD_STAFF}|${email}`;
const viewerToken = (email: string) => `${AUD_VIEWER}|${email}`;

const SESSION = '__Host-vision_session';
const VIEWER = '__Host-vision_viewer';
const NOT_ALLOWED = '/sign-in?error=not_allowed';

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'notifications',
      'audit_log',
      'dev_outbox',
      'rate_limits',
      'otp_challenges',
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
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
});

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

function accessApp(vars: Record<string, string> = ACCESS_VARS) {
  return testApp({ clock, config: testConfig(vars), accessVerifier: fakeVerifier });
}

function get(
  app: ReturnType<typeof accessApp>,
  path: string,
  headers: Record<string, string> = {},
) {
  return app.request(`${ORIGIN}${path}`, {
    headers: { 'CF-Connecting-IP': '203.0.113.9', ...headers },
  });
}

describe('GET /auth/staff', () => {
  it('signs in a staff member of an allowed domain: creates a member, sets the session, redirects to next', async () => {
    const res = await get(accessApp(), '/auth/staff?next=/library%3Fq%3D1', {
      'Cf-Access-Jwt-Assertion': staffToken('Jane.Doe@Mantu.com'),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/library?q=1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toMatch(new RegExp(`^${SESSION}=[A-Za-z0-9_-]{43};`));
    const user = await users.findByEmail(db, 'jane.doe@mantu.com');
    expect(user).toMatchObject({ role: 'member', name: 'Jane Doe', lastLoginAt: START });
    expect(await count('sessions')).toBe(1);
  });

  it('audits the sign-in by ids only (staff.signin, method access) and nothing for a refusal', async () => {
    await env.DB.prepare('DELETE FROM audit_log').run();
    await get(accessApp(), '/auth/staff', {
      'Cf-Access-Jwt-Assertion': staffToken('mallory@evil.com'),
    });
    expect(await count('audit_log')).toBe(0);
    await get(accessApp(), '/auth/staff', {
      'Cf-Access-Jwt-Assertion': staffToken('jane.doe@mantu.com'),
    });
    const user = await users.findByEmail(db, 'jane.doe@mantu.com');
    const rows = await env.DB.prepare('SELECT * FROM audit_log').all<Record<string, unknown>>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({
      actor_type: 'user',
      actor_id: user?.id,
      action: 'staff.signin',
      target_type: 'user',
      target_id: user?.id,
      ip_prefix: '203.0.113.0/24',
      metadata: JSON.stringify({ method: 'access' }),
    });
    expect(JSON.stringify(rows.results)).not.toContain('jane.doe');
  });

  it('defaults to / and accepts the CF_Authorization cookie when the header is absent', async () => {
    const res = await get(accessApp(), '/auth/staff', {
      Cookie: `CF_Authorization=${staffToken('jane@amaris.com')}`,
    });
    expect(res.headers.get('location')).toBe('/');
    expect(await users.findByEmail(db, 'jane@amaris.com')).not.toBeNull();
  });

  it('makes the bootstrap admin an admin even outside the allowed domains', async () => {
    const res = await get(accessApp(), '/auth/staff', {
      'Cf-Access-Jwt-Assertion': staffToken('Admin@Mantu.com'),
    });
    expect(res.headers.get('location')).toBe('/');
    expect((await users.findByEmail(db, 'admin@mantu.com'))?.role).toBe('admin');
  });

  it('refuses an address outside the allowed domains and creates nobody', async () => {
    const res = await get(accessApp(), '/auth/staff', {
      'Cf-Access-Jwt-Assertion': staffToken('mallory@evil.com'),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(NOT_ALLOWED);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('users')).toBe(0);
  });

  it('refuses a disabled user', async () => {
    const u = await users.create(db, { email: 'jane@mantu.com', role: 'member', createdAt: START });
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').bind(START, u.id).run();
    const res = await get(accessApp(), '/auth/staff', {
      'Cf-Access-Jwt-Assertion': staffToken('jane@mantu.com'),
    });
    expect(res.headers.get('location')).toBe(NOT_ALLOWED);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(0);
  });

  it.each([
    ['no assertion', {}],
    ['a forged assertion', { 'Cf-Access-Jwt-Assertion': 'forged' }],
    [
      'the viewer application audience',
      { 'Cf-Access-Jwt-Assertion': viewerToken('jane@mantu.com') },
    ],
    [
      'an email header instead of a JWT',
      { 'Cf-Access-Authenticated-User-Email': 'jane@mantu.com' },
    ],
  ])('refuses %s without a session', async (_name, headers) => {
    const res = await get(accessApp(), '/auth/staff', headers);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(NOT_ALLOWED);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(0);
    expect(await count('users')).toBe(0);
  });

  it.each([
    ['//evil.example', '/'],
    ['https://evil.example', '/'],
    ['/\\evil.example', '/'],
    ['javascript:alert(1)', '/'],
    ['/.//evil.com', '/'],
    ['/a/..//evil.com', '/'],
    ['/admin/users', '/admin/users'],
  ])('only follows a same-origin relative next (%s)', async (next, expected) => {
    const res = await get(accessApp(), `/auth/staff?next=${encodeURIComponent(next)}`, {
      'Cf-Access-Jwt-Assertion': staffToken('jane@mantu.com'),
    });
    expect(res.headers.get('location')).toBe(expected);
  });

  it('rotates: the session presented with the request is deleted', async () => {
    const app = accessApp();
    const headers = { 'Cf-Access-Jwt-Assertion': staffToken('jane@mantu.com') };
    const first = await get(app, '/auth/staff', headers);
    const old = first.headers.get('set-cookie')?.split(';')[0] ?? '';
    const second = await get(app, '/auth/staff', { ...headers, Cookie: old });
    expect(second.headers.get('set-cookie')?.split(';')[0]).not.toBe(old);
    expect(await count('sessions')).toBe(1);
  });

  it('is rate limited per IP: past the ceiling even a valid assertion is refused', async () => {
    const app = accessApp();
    const headers = { 'Cf-Access-Jwt-Assertion': staffToken('jane@mantu.com') };
    for (let i = 0; i < OTP_VERIFY_IP_LIMIT; i++) await get(app, '/auth/staff', headers);
    const res = await get(app, '/auth/staff', headers);
    expect(res.headers.get('location')).toBe(NOT_ALLOWED);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('does not exist when AUTH_PROVIDER is otp (the request falls through to the static assets)', async () => {
    const app = testApp(
      { clock, accessVerifier: fakeVerifier },
      { assets: async () => new Response('asset', { status: 404 }) },
    );
    const res = await get(app, '/auth/staff', {
      'Cf-Access-Jwt-Assertion': staffToken('jane@mantu.com'),
    });
    expect(res.status).toBe(404);
    expect(await count('sessions')).toBe(0);
  });
});

async function seedShare(
  o: { expiresAt?: number | null; recipients?: string[]; domainLock?: string[] } = {},
) {
  const creator = await users.create(db, {
    email: 'sender.name@mantu.com',
    name: 'Sender Name',
    role: 'member',
    createdAt: START,
  });
  const videoId = newId(START);
  const versionId = newId(START);
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: 'Invoice matching',
    sourceKey: `videos/${videoId}/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: creator.id,
    at: START,
  });
  const { token, tokenHash } = await newShareToken();
  const id = await shares.createScreening(db, {
    tokenHash,
    createdBy: creator.id,
    title: 'Q4 demo',
    message: null,
    expiresAt: o.expiresAt === undefined ? START + 30 * DAY : o.expiresAt,
    watermark: true,
    createdAt: START,
    videoIds: [videoId],
    recipients: o.recipients ?? ['jane@client.com'],
    domainLock: o.domainLock ?? null,
    audits: [],
  });
  return { id, token, creator };
}

describe('GET /auth/s/:token', () => {
  it('verifies an invited viewer: viewer session cookie, redirect to the screening, audit row', async () => {
    const { id, token } = await seedShare();
    const res = await get(accessApp(), `/auth/s/${token}`, {
      'Cf-Access-Jwt-Assertion': viewerToken('Jane@Client.com'),
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/s/${token}`);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const set = res.headers.get('set-cookie') ?? '';
    expect(set).toMatch(new RegExp(`^${VIEWER}=[A-Za-z0-9_-]{43};`));
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
      expect(set).toContain(attr);
    const viewer = await env.DB.prepare('SELECT email, origin, share_id FROM viewers').first();
    expect(viewer).toEqual({ email: 'jane@client.com', origin: 'invited', share_id: id });
    const audit = await env.DB.prepare('SELECT action, target_id FROM audit_log').first();
    expect(audit).toEqual({ action: 'viewer.verify', target_id: id });
    // The cookie opens the room.
    const reel = await accessApp().request(`${ORIGIN}/api/public/s/${token}/reel`, {
      headers: { Cookie: set.split(';')[0] ?? '' },
    });
    expect(reel.status).toBe(200);
  });

  it('records an address that was not invited as a forward and notifies the creator', async () => {
    const { token, creator } = await seedShare();
    await get(accessApp(), `/auth/s/${token}`, {
      'Cf-Access-Jwt-Assertion': viewerToken('stranger@other.com'),
    });
    expect(await env.DB.prepare('SELECT email, origin FROM viewers').first()).toEqual({
      email: 'stranger@other.com',
      origin: 'forward',
    });
    expect(await env.DB.prepare('SELECT user_id, kind FROM notifications').first()).toEqual({
      user_id: creator.id,
      kind: 'share_forwarded',
    });
  });

  it('sends a revoked or expired screening back to its page, which shows it ended, with no session', async () => {
    const revoked = await seedShare();
    await env.DB.prepare('UPDATE shares SET revoked_at = ?').bind(START).run();
    const res = await get(accessApp(), `/auth/s/${revoked.token}`, {
      'Cf-Access-Jwt-Assertion': viewerToken('jane@client.com'),
    });
    expect(res.headers.get('location')).toBe(`/s/${revoked.token}`);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('viewer_sessions')).toBe(0);
    expect(await count('viewers')).toBe(0);
  });

  it('applies the domain lock to an Access sign-in: the domain and invited exceptions in, others back with an access error', async () => {
    const { token } = await seedShare({
      recipients: ['adviser@partner.example'],
      domainLock: ['client.example'],
    });
    const app = accessApp();

    const refused = await get(app, `/auth/s/${token}`, {
      'Cf-Access-Jwt-Assertion': viewerToken('Stranger@Other.example'),
    });
    expect(refused.status).toBe(302);
    expect(refused.headers.get('location')).toBe(`/s/${token}?error=access`);
    expect(refused.headers.get('set-cookie')).toBeNull();
    expect(await count('viewers')).toBe(0);
    expect(await count('viewer_sessions')).toBe(0);
    expect(await count('notifications')).toBe(0);

    for (const email of ['Jane@Client.example', 'adviser@partner.example']) {
      const res = await get(app, `/auth/s/${token}`, {
        'Cf-Access-Jwt-Assertion': viewerToken(email),
      });
      expect(res.headers.get('location'), email).toBe(`/s/${token}`);
      expect(res.headers.get('set-cookie'), email).toMatch(new RegExp(`^${VIEWER}=`));
    }
    expect(await count('viewer_sessions')).toBe(2);
  });

  it('sends an unknown token to its page without a session', async () => {
    const res = await get(accessApp(), `/auth/s/${'A'.repeat(22)}`, {
      'Cf-Access-Jwt-Assertion': viewerToken('jane@client.com'),
    });
    expect(res.headers.get('location')).toBe(`/s/${'A'.repeat(22)}`);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it.each([
    ['no assertion', {}],
    ['a forged assertion', { 'Cf-Access-Jwt-Assertion': 'forged' }],
    [
      'the staff application audience',
      { 'Cf-Access-Jwt-Assertion': staffToken('jane@client.com') },
    ],
  ])('refuses %s: back to the screening with an error, no session', async (_name, headers) => {
    const { token } = await seedShare();
    const res = await get(accessApp(), `/auth/s/${token}`, headers);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/s/${token}?error=verify`);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('viewer_sessions')).toBe(0);
  });

  it('is rate limited per IP', async () => {
    const { token } = await seedShare();
    const app = accessApp();
    const headers = { 'Cf-Access-Jwt-Assertion': viewerToken('jane@client.com') };
    for (let i = 0; i < OTP_VERIFY_IP_LIMIT; i++) await get(app, `/auth/s/${token}`, headers);
    const res = await get(app, `/auth/s/${token}`, headers);
    expect(res.headers.get('location')).toBe(`/s/${token}?error=verify`);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('does not exist when AUTH_PROVIDER is otp', async () => {
    const { token } = await seedShare();
    const res = await get(testApp({ clock, accessVerifier: fakeVerifier }), `/auth/s/${token}`, {
      'Cf-Access-Jwt-Assertion': viewerToken('jane@client.com'),
    });
    expect(res.status).toBe(404);
  });
});

describe('Vision codes under cloudflare-access', () => {
  it.each(['/api/auth/otp/request', '/api/auth/otp/verify'])(
    'staff %s answers 404 and sends nothing',
    async (path) => {
      const res = await accessApp().request(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: { ...csrfHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'jane@mantu.com', code: '123456' }),
      });
      expect(res.status).toBe(404);
      expect(await count('otp_challenges')).toBe(0);
    },
  );

  it.each(['request', 'verify'])('viewer otp/%s answers 404 and sends nothing', async (step) => {
    const { token } = await seedShare();
    const res = await accessApp().request(`${ORIGIN}/api/public/s/${token}/otp/${step}`, {
      method: 'POST',
      headers: { ...csrfHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'jane@client.com', code: '123456' }),
    });
    expect(res.status).toBe(404);
    expect(await count('otp_challenges')).toBe(0);
  });
});

describe('other /auth paths', () => {
  it('reach the static assets (immutable response headers) instead of failing', async () => {
    const app = testApp(
      { clock, config: testConfig(ACCESS_VARS), accessVerifier: fakeVerifier },
      { assets: async () => Response.redirect(`${ORIGIN}/spa`, 302) },
    );
    const res = await get(app, '/auth/unknown');
    expect(res.status).toBe(302);
  });
});

describe('GET /api/public/meta', () => {
  it('exposes the auth provider and nothing secret', async () => {
    const otp = await get(testApp({ clock }), '/api/public/meta');
    expect(await otp.json()).toMatchObject({ authProvider: 'otp' });
    const access = await get(accessApp(), '/api/public/meta');
    const body = (await access.json()) as Record<string, unknown>;
    expect(body['authProvider']).toBe('cloudflare-access');
    expect(JSON.stringify(body)).not.toContain(AUD_STAFF);
    expect(JSON.stringify(body)).not.toContain('acme');
  });

  it('is also available as /api/auth/config for the staff sign-in page', async () => {
    const res = await get(accessApp(), '/api/auth/config');
    expect(await res.json()).toEqual({ authProvider: 'cloudflare-access' });
  });
});
