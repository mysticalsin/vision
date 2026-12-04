import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, users } from '@vision/db';
import { buildAdminSigninLink, parseCliArgs, wranglerArgs } from '../scripts/admin-link.js';
import { csrfHeaders, ORIGIN, testApp } from './helpers.js';

const COOKIE = '__Host-vision_session';
const START = 1_700_000_000_000;
const MIN = 60_000;

const db = createDb(env.DB);
const time = { now: START };
const clock = { now: () => time.now };

beforeEach(async () => {
  time.now = START;
  await env.DB.batch(
    ['sessions', 'otp_challenges', 'rate_limits', 'audit_log', 'users'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
});

async function sha256Hex(s: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

describe('buildAdminSigninLink', () => {
  const TOKEN = 'T'.repeat(43);
  const ID = '01JSEED00000000000000DATA0';

  it('builds the URL and an INSERT that stores only the token hash, expiring in 15 minutes', async () => {
    const link = await buildAdminSigninLink({
      email: 'sam.staff@example.invalid',
      origin: 'https://vision.example',
      now: START,
      token: TOKEN,
      id: ID,
    });
    expect(link.url).toBe(`https://vision.example/api/auth/link/${TOKEN}`);
    expect(link.token).toBe(TOKEN);
    expect(link.sql).toBe(
      'INSERT INTO otp_challenges (id, purpose, email, share_id, code_hash, attempts, expires_at, consumed_at, created_at) ' +
        `VALUES ('${ID}', 'admin_link', 'sam.staff@example.invalid', NULL, '${await sha256Hex(TOKEN)}', 0, ${START + 15 * MIN}, NULL, ${START});`,
    );
    expect(link.sql).not.toContain(TOKEN);
  });

  it('generates a fresh 256-bit token and ULID by default', async () => {
    const a = await buildAdminSigninLink({
      email: 'sam.staff@example.invalid',
      origin: ORIGIN,
      now: START,
    });
    const b = await buildAdminSigninLink({
      email: 'sam.staff@example.invalid',
      origin: ORIGIN,
      now: START,
    });
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.sql).toMatch(/VALUES \('[0-9A-HJKMNP-TV-Z]{26}', 'admin_link'/);
  });

  it('normalizes the email and the origin', async () => {
    const link = await buildAdminSigninLink({
      email: '  Sam.S@Example.INVALID ',
      origin: 'https://vision.example/some/path/?x=1',
      now: START,
      token: TOKEN,
    });
    expect(link.sql).toContain("'sam.s@example.invalid'");
    expect(link.url).toBe(`https://vision.example/api/auth/link/${TOKEN}`);
  });

  it.each([
    "sam.staff@example.invalid'; DROP TABLE users; --",
    "o'brien@mantu.com",
    'sam.staff@example.invalid; select 1',
    'sam staff@example.invalid',
    'sam.staff@example',
    '@mantu.com',
    'sam.staff@',
    'sa\nm@mantu.com',
    'a@b@mantu.com',
    '"quoted"@mantu.com',
    '',
  ])('rejects the unsafe or invalid email %j', async (email) => {
    await expect(buildAdminSigninLink({ email, origin: ORIGIN, now: START })).rejects.toThrow(
      /email/i,
    );
  });

  it.each(['not a url', 'ftp://vision.example', ''])(
    'rejects the invalid origin %j',
    async (origin) => {
      await expect(
        buildAdminSigninLink({ email: 'sam.staff@example.invalid', origin, now: START }),
      ).rejects.toThrow(/origin/i);
    },
  );

  it('produces SQL that D1 accepts and the app redeems once', async () => {
    await users.create(db, { email: 'sam.staff@example.invalid', role: 'admin', createdAt: START });
    const link = await buildAdminSigninLink({
      email: 'sam.staff@example.invalid',
      origin: ORIGIN,
      now: START,
    });
    await env.DB.prepare(link.sql).run();
    expect(await count('otp_challenges')).toBe(1);
    const res = await testApp({ clock }).request(link.url, {
      method: 'POST',
      headers: csrfHeaders,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('parseCliArgs', () => {
  it('takes the email and defaults to production, which needs an explicit origin', () => {
    expect(() => parseCliArgs(['sam.staff@example.invalid'])).toThrow(/--origin/);
    expect(
      parseCliArgs(['sam.staff@example.invalid', '--origin', 'https://vision.example']),
    ).toEqual({
      email: 'sam.staff@example.invalid',
      env: 'production',
      origin: 'https://vision.example',
      dryRun: false,
    });
  });

  it('defaults the origin for the local environments', () => {
    expect(parseCliArgs(['--env', 'dev', 'sam.staff@example.invalid'])).toMatchObject({
      env: 'dev',
      origin: 'http://localhost:8787',
    });
    expect(parseCliArgs(['sam.staff@example.invalid', '--env=e2e', '--dry-run'])).toMatchObject({
      env: 'e2e',
      origin: 'http://localhost:8788',
      dryRun: true,
    });
  });

  it.each([
    [[], /email/i],
    [['a@mantu.com', 'b@mantu.com'], /email/i],
    [['a@mantu.com', '--env', 'staging'], /--env/],
    [['a@mantu.com', '--env'], /--env/],
    [['a@mantu.com', '--nope'], /--nope/],
    [['a@mantu.com', '--origin'], /--origin/],
  ] as const)('rejects %j', (argv, message) => {
    expect(() => parseCliArgs([...argv])).toThrow(message);
  });
});

describe('wranglerArgs', () => {
  const sql = "INSERT INTO t VALUES ('x');";
  it('targets the production database remotely', () => {
    expect(wranglerArgs('production', sql)).toEqual([
      'wrangler',
      'd1',
      'execute',
      'vision',
      '--remote',
      '--command',
      sql,
    ]);
  });
  it('targets the local simulation for the dev and e2e environments', () => {
    expect(wranglerArgs('dev', sql)).toEqual([
      'wrangler',
      'd1',
      'execute',
      'vision-dev',
      '--env',
      'dev',
      '--local',
      '--command',
      sql,
    ]);
    expect(wranglerArgs('e2e', sql)).toEqual([
      'wrangler',
      'd1',
      'execute',
      'vision-e2e',
      '--env',
      'e2e',
      '--local',
      '--command',
      sql,
    ]);
  });
});

describe('GET /api/auth/link/:token', () => {
  const EXPIRED = '/sign-in?link=expired';

  async function plant(email: string, at = time.now) {
    const link = await buildAdminSigninLink({ email, origin: ORIGIN, now: at });
    await env.DB.prepare(link.sql).run();
    return link;
  }
  const preview = (url: string) => testApp({ clock }).request(url);
  const consumed = async () =>
    (
      await env.DB.prepare(
        `SELECT consumed_at FROM otp_challenges WHERE purpose = 'admin_link'`,
      ).all<{ consumed_at: number | null }>()
    ).results;

  it('renders the confirm step and does not spend the link or open a session', async () => {
    await users.create(db, {
      email: 'sam.staff@example.invalid',
      name: 'Tony',
      role: 'admin',
      createdAt: START,
    });
    const link = await plant('sam.staff@example.invalid');
    const res = await preview(`${link.url}?next=https://evil.example`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/sign-in/link/${link.token}`);
    expect(res.headers.get('location')).not.toContain('evil');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await count('sessions')).toBe(0);
    expect(await consumed()).toEqual([{ consumed_at: null }]);
    const me = await testApp({ clock }).request(`${ORIGIN}/api/me`);
    expect(me.status).toBe(401);
  });

  it('shows the confirm step for a well-formed token that was never issued', async () => {
    const token = 'A'.repeat(43);
    const res = await preview(`${ORIGIN}/api/auth/link/${token}?next=//evil.example`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/sign-in/link/${token}`);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(0);
  });

  it.each(['short', 'A'.repeat(44), `${'A'.repeat(42)}!`, '%00'])(
    'rejects a malformed token (%s) without a cookie',
    async (token) => {
      const res = await preview(`${ORIGIN}/api/auth/link/${token}?next=https://evil.example`);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(EXPIRED);
      expect(res.headers.get('set-cookie')).toBeNull();
    },
  );
});

describe('POST /api/auth/link/:token', () => {
  async function plant(email: string, at = time.now) {
    const link = await buildAdminSigninLink({ email, origin: ORIGIN, now: at });
    await env.DB.prepare(link.sql).run();
    return link;
  }
  const preview = (url: string) => testApp({ clock }).request(url);
  const redeem = (url: string, cookie?: string) =>
    testApp({ clock }).request(url, {
      method: 'POST',
      headers: { ...csrfHeaders, ...(cookie ? { Cookie: cookie } : {}) },
    });

  it('signs an admin in once on POST, after GET left the link unused', async () => {
    await users.create(db, {
      email: 'sam.staff@example.invalid',
      name: 'Sam Staff',
      role: 'admin',
      createdAt: START,
    });
    const link = await plant('sam.staff@example.invalid');
    const app = testApp({ clock });

    const previewRes = await app.request(link.url);
    expect(previewRes.status).toBe(302);
    expect(previewRes.headers.get('set-cookie')).toBeNull();

    const first = await app.request(link.url, { method: 'POST', headers: csrfHeaders });
    expect(first.status).toBe(200);
    expect(first.headers.get('location')).toBeNull();
    expect(first.headers.get('cache-control')).toBe('no-store');
    const header = first.headers.get('set-cookie') ?? '';
    expect(header.split('; ')).toEqual(
      expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=604800']),
    );
    const cookie = header.split(';')[0] ?? '';
    expect(cookie).toMatch(new RegExp(`^${COOKIE}=[A-Za-z0-9_-]{43}$`));
    expect(await first.json()).toEqual({
      user: {
        id: expect.any(String),
        email: 'sam.staff@example.invalid',
        name: 'Sam Staff',
        role: 'admin',
        sections: expect.any(Array),
        roles: [{ id: 'role_admin', name: 'Admin' }],
      },
    });

    const me = await app.request(`${ORIGIN}/api/me`, { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    expect((await users.findByEmail(db, 'sam.staff@example.invalid'))?.lastLoginAt).toBe(START);

    const second = await app.request(link.url, { method: 'POST', headers: csrfHeaders });
    expect(second.status).toBe(400);
    expect(second.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(1);
  });

  it('refuses a cross-site POST and a POST without the request header, and the link still works', async () => {
    await users.create(db, { email: 'sam.staff@example.invalid', role: 'admin', createdAt: START });
    const link = await plant('sam.staff@example.invalid');
    const cross = await testApp({ clock }).request(link.url, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'X-Vision-Request': '1' },
    });
    expect(cross.status).toBe(403);
    const missing = await testApp({ clock }).request(link.url, {
      method: 'POST',
      headers: { Origin: ORIGIN },
    });
    expect(missing.status).toBe(403);
    expect(await count('sessions')).toBe(0);
    expect((await redeem(link.url)).status).toBe(200);
  });

  it('ignores a next parameter on POST (no open redirect)', async () => {
    await users.create(db, { email: 'sam.staff@example.invalid', role: 'admin', createdAt: START });
    const link = await plant('sam.staff@example.invalid');
    const res = await redeem(`${link.url}?next=https://evil.example`);
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(await res.text()).not.toContain('evil');
  });

  it('audits the sign-in as staff.signin with method link, by ids only', async () => {
    const admin = await users.create(db, {
      email: 'sam.staff@example.invalid',
      role: 'admin',
      createdAt: START,
    });
    const link = await plant('sam.staff@example.invalid');
    expect((await redeem(link.url)).status).toBe(200);
    const rows = await env.DB.prepare('SELECT * FROM audit_log').all<Record<string, unknown>>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({
      actor_type: 'user',
      actor_id: admin.id,
      action: 'staff.signin',
      target_type: 'user',
      target_id: admin.id,
      metadata: JSON.stringify({ method: 'link' }),
    });
    expect(JSON.stringify(rows.results)).not.toContain('sam.staff@example.invalid');
  });

  it('writes no sign-in audit row for a refused link', async () => {
    await users.create(db, {
      email: 'sam.staff@example.invalid',
      role: 'member',
      createdAt: START,
    });
    const link = await plant('sam.staff@example.invalid');
    const res = await redeem(link.url);
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('audit_log')).toBe(0);
  });

  it('a failed audit write fails the sign-in and leaves no session and no cookie', async () => {
    await users.create(db, { email: 'sam.staff@example.invalid', role: 'admin', createdAt: START });
    const link = await plant('sam.staff@example.invalid');
    await env.DB.exec(
      `CREATE TRIGGER fail_link_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'staff.signin' BEGIN SELECT RAISE(ABORT, 'audit down'); END`,
    );
    try {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = await redeem(link.url);
      expect(res.status).toBe(500);
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(await count('sessions')).toBe(0);
    } finally {
      await env.DB.exec('DROP TRIGGER fail_link_audit');
    }
  });

  it('rejects an expired link (15 minutes) without a cookie', async () => {
    await users.create(db, { email: 'sam.staff@example.invalid', role: 'admin', createdAt: START });
    const link = await plant('sam.staff@example.invalid');
    time.now = START + 15 * MIN;
    const res = await redeem(link.url);
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(0);
  });

  it('accepts a link one millisecond before it expires', async () => {
    await users.create(db, { email: 'sam.staff@example.invalid', role: 'admin', createdAt: START });
    const link = await plant('sam.staff@example.invalid');
    time.now = START + 15 * MIN - 1;
    expect((await redeem(link.url)).status).toBe(200);
  });

  it.each([
    ['a member', 'member'],
    ['a disabled admin', 'disabled'],
  ])('rejects a link for %s and burns it', async (_name, kind) => {
    const u = await users.create(db, {
      email: 'sam.staff@example.invalid',
      role: kind === 'member' ? 'member' : 'admin',
      createdAt: START,
    });
    if (kind === 'disabled')
      await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').bind(START, u.id).run();
    const link = await plant('sam.staff@example.invalid');
    expect((await preview(link.url)).status).toBe(302);
    const res = await redeem(link.url);
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(0);
    const again = await redeem(link.url);
    expect(again.status).toBe(400);
    expect(await count('sessions')).toBe(0);
  });

  it('rejects a link for an email with no user and creates nobody', async () => {
    const link = await plant('ghost@mantu.com');
    const res = await redeem(link.url);
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('users')).toBe(0);
  });

  it('creates the bootstrap admin on first link use, then signs in and burns the link', async () => {
    const link = await plant('admin@mantu.com');
    const res = await redeem(link.url);
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).toMatch(new RegExp(`^${COOKIE}=`));
    const created = await users.findByEmail(db, 'admin@mantu.com');
    expect(created).toMatchObject({ role: 'admin', name: 'Admin', lastLoginAt: START });
    expect(await count('users')).toBe(1);
    expect((await redeem(link.url)).status).toBe(400);
  });

  it('refuses the bootstrap email when that user is disabled', async () => {
    const u = await users.create(db, { email: 'admin@mantu.com', role: 'admin', createdAt: START });
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').bind(START, u.id).run();
    const res = await redeem((await plant('admin@mantu.com')).url);
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(0);
  });

  it.each(['short', 'A'.repeat(43), 'A'.repeat(44), `${'A'.repeat(42)}!`, '%00'])(
    'rejects an unknown or malformed token (%s)',
    async (token) => {
      const res = await redeem(`${ORIGIN}/api/auth/link/${token}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('set-cookie')).toBeNull();
    },
  );

  it('rotates: a session presented with the link is deleted', async () => {
    await users.create(db, { email: 'sam.staff@example.invalid', role: 'admin', createdAt: START });
    const app = testApp({ clock });
    const first = await redeem((await plant('sam.staff@example.invalid')).url);
    const oldCookie = first.headers.get('set-cookie')?.split(';')[0] ?? '';
    const second = await redeem((await plant('sam.staff@example.invalid')).url, oldCookie);
    const newCookie = second.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(newCookie).not.toBe(oldCookie);
    expect(await count('sessions')).toBe(1);
    expect((await app.request(`${ORIGIN}/api/me`, { headers: { Cookie: oldCookie } })).status).toBe(
      401,
    );
  });

  it('is not an OTP: the staff verify endpoint does not accept the token', async () => {
    await users.create(db, { email: 'sam.staff@example.invalid', role: 'admin', createdAt: START });
    await plant('sam.staff@example.invalid');
    const res = await testApp({ clock }).request(`${ORIGIN}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { ...csrfHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sam.staff@example.invalid', code: '000000' }),
    });
    expect(res.status).toBe(400);
  });
});
