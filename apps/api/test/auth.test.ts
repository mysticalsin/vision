import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createMailer } from '@vision/cf';
import {
  MANTU_GROUP_SIGN_IN_DOMAINS,
  MailerDisabledError,
  ROLE_IDS,
  type Mailer,
  type RateLimiter,
} from '@vision/core';
import { createDb, users } from '@vision/db';
import { requireAdmin, requireUser } from '../src/middleware/auth.js';
import { onError } from '../src/middleware/errors.js';
import type { AppEnv, StaffUser } from '../src/types.js';
import worker from '../src/worker.js';
import { csrfHeaders, ORIGIN, testApp, testConfig } from './helpers.js';

const COOKIE = '__Host-vision_session';
const START = 1_700_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const GENERIC = { error: { code: 'validation', message: 'Invalid or expired code' } };

const db = createDb(env.DB);
const time = { now: START };
const clock = { now: () => time.now };

type App = ReturnType<typeof testApp>;

beforeEach(async () => {
  time.now = START;
  await env.DB.batch(
    ['sessions', 'otp_challenges', 'dev_outbox', 'rate_limits', 'users'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
  await env.DB.prepare(
    `DELETE FROM allowed_domains WHERE domain IN ('extra.test', 'vision.invalid', 'example.invalid')`,
  ).run();
});

afterEach(() => vi.restoreAllMocks());

// ------------------------------------------------------------------ helpers

function post(app: App, path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      ...csrfHeaders,
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '203.0.113.7',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const requestCode = (app: App, email: string, headers?: Record<string, string>) =>
  post(app, '/api/auth/otp/request', { email }, headers);

const verify = (app: App, email: string, code: string, cookie?: string) =>
  post(app, '/api/auth/otp/verify', { email, code }, cookie ? { Cookie: cookie } : {});

const get = (app: App, path: string, cookie?: string) =>
  app.request(`${ORIGIN}${path}`, { headers: cookie ? { Cookie: cookie } : {} });

async function outbox() {
  const { results } = await env.DB.prepare(
    // rowid = insertion order; the test clock is frozen, so created_at and the ULID cannot order messages.
    'SELECT to_email, subject, text FROM dev_outbox ORDER BY rowid',
  ).all<{ to_email: string; subject: string; text: string }>();
  return results;
}

async function latestCode(email: string): Promise<string> {
  const rows = (await outbox()).filter((m) => m.to_email === email);
  const match = /\b(\d{6})\b/.exec(rows.at(-1)?.text ?? '');
  if (!match?.[1]) throw new Error(`no code emailed to ${email}`);
  return match[1];
}

/** Everything before the first `;` of the Set-Cookie header: `name=value`. */
const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0];

async function signIn(app: App, email: string, existing?: string) {
  expect((await requestCode(app, email)).status).toBe(202);
  const res = await verify(app, email, await latestCode(email), existing);
  expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  if (!cookie) throw new Error('no session cookie');
  return { cookie, res };
}

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

/** Seeded domains are company fixtures. The synthetic staff address is allowed only inside a test. */
async function allowSyntheticStaffDomain() {
  await env.DB.prepare(
    `INSERT INTO allowed_domains (domain, created_at) VALUES ('vision.invalid', 1)`,
  ).run();
}

async function hmacHex(secret: string, message: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------------ guards

function guarded(user: StaffUser | undefined) {
  const app = new Hono<AppEnv>();
  app.onError(onError);
  app.use('*', async (c, next) => {
    if (user) c.set('user', user);
    await next();
  });
  app.get('/user', requireUser, (c) => c.json({ id: c.var.user?.id }));
  app.get('/admin', requireAdmin, (c) => c.json({ id: c.var.user?.id }));
  return app;
}

const member: StaffUser = {
  id: 'u1',
  email: 'm@mantu.com',
  name: null,
  role: 'member',
  sections: ['videos', 'shares'],
  roles: [{ id: 'role_manager', name: 'Manager' }],
};
const admin: StaffUser = {
  id: 'u2',
  email: 'a@mantu.com',
  name: null,
  role: 'admin',
  sections: ['platform.admin'],
  roles: [{ id: 'role_admin', name: 'Admin' }],
};

describe('auth guards (deny by default)', () => {
  it('rejects an anonymous caller with 401 on both guards', async () => {
    expect((await guarded(undefined).request('/user')).status).toBe(401);
    expect((await guarded(undefined).request('/admin')).status).toBe(401);
  });

  it('lets a member through requireUser but not requireAdmin (403)', async () => {
    expect((await guarded(member).request('/user')).status).toBe(200);
    expect((await guarded(member).request('/admin')).status).toBe(403);
  });

  it('lets an admin through both', async () => {
    expect(await (await guarded(admin).request('/admin')).json()).toEqual({ id: 'u2' });
    expect((await guarded(admin).request('/user')).status).toBe(200);
  });
});

// ------------------------------------------------------------------ requesting a code

describe('POST /api/auth/otp/request', () => {
  it('emails a code to an allowed address and answers 202 {ok:true}', async () => {
    await allowSyntheticStaffDomain();
    const res = await requestCode(testApp({ clock }), 'owner.person@vision.invalid');
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    const mail = await outbox();
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({
      to_email: 'owner.person@vision.invalid',
      subject: 'Your Vision sign-in code',
    });
    expect(await latestCode('owner.person@vision.invalid')).toMatch(/^\d{6}$/);
  });

  it('lets every documented Mantu Group domain sign in and use the app', async () => {
    const app = testApp({ clock });
    for (const domain of MANTU_GROUP_SIGN_IN_DOMAINS) {
      const email = `colleague@${domain}`;
      const { cookie } = await signIn(app, email);
      const me = await get(app, '/api/me', cookie);
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({ user: { email, role: 'member' } });
    }
    await requestCode(app, 'outsider@gmail.com');
    expect(await users.findByEmail(db, 'outsider@gmail.com')).toBeNull();
    expect((await outbox()).map((m) => m.to_email)).not.toContain('outsider@gmail.com');
  });

  it('answers 202 for an address outside the allowed domains, with no email and no challenge', async () => {
    const res = await requestCode(testApp({ clock }), 'someone@gmail.com');
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    expect(await outbox()).toEqual([]);
    expect(await count('otp_challenges')).toBe(0);
  });

  it('matches domains exactly (no subdomains, no suffix tricks)', async () => {
    const app = testApp({ clock });
    await requestCode(app, 'a@sub.mantu.com');
    await requestCode(app, 'a@mantu.com.evil.test');
    await requestCode(app, 'a@evilmantu.com');
    expect(await outbox()).toEqual([]);
  });

  it('gives byte-identical responses whatever the address (allowed, new, disallowed, disabled, bootstrap)', async () => {
    const app = testApp({ clock });
    await users.create(db, { email: 'old@mantu.com', role: 'member', createdAt: START });
    const gone = await users.create(db, {
      email: 'gone@mantu.com',
      role: 'member',
      createdAt: START,
    });
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(START, gone.id)
      .run();

    const emails = [
      'old@mantu.com',
      'new@amaris.com',
      'x@gmail.com',
      'gone@mantu.com',
      'admin@mantu.com',
    ];
    const responses = await Promise.all(emails.map((e) => requestCode(app, e)));
    const snapshots = await Promise.all(
      responses.map(async (r) => ({
        status: r.status,
        contentType: r.headers.get('content-type'),
        cookie: r.headers.get('set-cookie'),
        body: await r.text(),
      })),
    );
    for (const s of snapshots) expect(s).toEqual(snapshots[0]);
    expect(snapshots[0]).toMatchObject({ status: 202, body: '{"ok":true}', cookie: null });
    expect((await outbox()).map((m) => m.to_email).sort()).toEqual([
      'admin@mantu.com',
      'new@amaris.com',
      'old@mantu.com',
    ]);
  });

  it('normalizes the address before use', async () => {
    await allowSyntheticStaffDomain();
    await requestCode(testApp({ clock }), '  Owner.Person@VISION.invalid ');
    expect((await outbox()).map((m) => m.to_email)).toEqual(['owner.person@vision.invalid']);
  });

  it('lets the bootstrap admin request a code even outside the allowed domains', async () => {
    const config = testConfig({ BOOTSTRAP_ADMIN_EMAIL: 'Boss@External.org' });
    const app = testApp({ clock, config });
    await requestCode(app, 'boss@external.org');
    await requestCode(app, 'other@external.org');
    expect((await outbox()).map((m) => m.to_email)).toEqual(['boss@external.org']);
  });

  it('sends nothing to a disabled user', async () => {
    const u = await users.create(db, { email: 'gone@mantu.com', role: 'member', createdAt: START });
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').bind(START, u.id).run();
    const res = await requestCode(testApp({ clock }), 'gone@mantu.com');
    expect(res.status).toBe(202);
    expect(await outbox()).toEqual([]);
  });

  it('picks up allowed domains added by an admin', async () => {
    await env.DB.prepare(
      `INSERT INTO allowed_domains (domain, created_at) VALUES ('extra.test', 1)`,
    ).run();
    await requestCode(testApp({ clock }), 'a@extra.test');
    expect(await outbox()).toHaveLength(1);
  });

  it('still answers 202 when email delivery is disabled', async () => {
    const mailer = createMailer('disabled', { db, clock });
    const res = await requestCode(testApp({ clock, mailer }), 'sam.staff@mantu.com');
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('answers 202 and logs without the address when the mailer fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mailer: Mailer = {
      send: () => Promise.reject(new Error('smtp down for sam.staff@mantu.com')),
    };
    const res = await requestCode(testApp({ clock, mailer }), 'sam.staff@mantu.com');
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain('sam.staff@mantu.com');
  });

  it('does not log an expected MailerDisabledError', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mailer: Mailer = { send: () => Promise.reject(new MailerDisabledError()) };
    await requestCode(testApp({ clock, mailer }), 'sam.staff@mantu.com');
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ['not json', 'nope'],
    ['no email', '{}'],
    ['bad email', '{"email":"not-an-email"}'],
    ['non-string email', '{"email":42}'],
  ])('rejects a malformed body (%s) with 400 validation', async (_name, body) => {
    const res = await post(testApp({ clock }), '/api/auth/otp/request', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'validation' } });
  });

  it('refuses a cross-site request (CSRF gate)', async () => {
    const res = await testApp({ clock }).request(`${ORIGIN}/api/auth/otp/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.test',
        'X-Vision-Request': '1',
      },
      body: '{"email":"sam.staff@mantu.com"}',
    });
    expect(res.status).toBe(403);
    expect(await outbox()).toEqual([]);
  });

  it('delivers through the Worker entry, off the response path (waitUntil)', async () => {
    const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new IncomingRequest(`${ORIGIN}/api/auth/otp/request`, {
        method: 'POST',
        headers: {
          ...csrfHeaders,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.9',
        },
        body: '{"email":"worker.user@mantu.com"}',
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(202);
    await waitOnExecutionContext(ctx);
    expect((await outbox()).map((m) => m.to_email)).toEqual(['worker.user@mantu.com']);
  });
});

describe('POST /api/auth/otp/request rate limits', () => {
  it('allows 5 requests per address per 15 minutes; the 6th gets 429 with Retry-After', async () => {
    const app = testApp({ clock });
    for (let i = 1; i <= 5; i++) {
      expect((await requestCode(app, 'sam.staff@mantu.com')).status, `request ${i}`).toBe(202);
    }
    const res = await requestCode(app, 'sam.staff@mantu.com');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('900');
    expect(await res.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect(await outbox()).toHaveLength(5);
  });

  it('counts disallowed addresses too, so the limit reveals nothing', async () => {
    const app = testApp({ clock });
    for (let i = 0; i < 5; i++) await requestCode(app, 'x@gmail.com');
    expect((await requestCode(app, 'x@gmail.com')).status).toBe(429);
  });

  it('resets after the window', async () => {
    const app = testApp({ clock });
    for (let i = 0; i < 6; i++) await requestCode(app, 'sam.staff@mantu.com');
    time.now += 15 * MIN;
    expect((await requestCode(app, 'sam.staff@mantu.com')).status).toBe(202);
  });

  it('allows 20 requests per /24 network; the 21st gets 429, another network is unaffected', async () => {
    const app = testApp({ clock });
    for (let i = 0; i < 20; i++) {
      const res = await requestCode(app, `user${i}@mantu.com`, {
        'CF-Connecting-IP': `192.0.2.${i + 1}`,
      });
      expect(res.status, `request ${i + 1}`).toBe(202);
    }
    const over = await requestCode(app, 'user99@mantu.com', { 'CF-Connecting-IP': '192.0.2.200' });
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe('900');
    const elsewhere = await requestCode(app, 'user99@mantu.com', {
      'CF-Connecting-IP': '192.0.3.1',
    });
    expect(elsewhere.status).toBe(202);
  });

  it('never issues a code when the limiter denies (check runs before issuance)', async () => {
    const hits: string[] = [];
    const rateLimiter: RateLimiter = {
      hit: (key) => {
        hits.push(key);
        return Promise.resolve({ allowed: false, retryAfterMs: 61_000 });
      },
    };
    const res = await requestCode(testApp({ clock, rateLimiter }), 'sam.staff@mantu.com');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('61');
    expect(hits).toEqual(['otp:email:sam.staff@mantu.com', 'otp:ip:203.0.113.0/24']);
    expect(await count('otp_challenges')).toBe(0);
    expect(await outbox()).toEqual([]);
  });

  it('never issues a code when only the per-network limit denies', async () => {
    const rateLimiter: RateLimiter = {
      hit: (key) =>
        Promise.resolve(
          key.startsWith('otp:ip:')
            ? { allowed: false, retryAfterMs: 1000 }
            : { allowed: true, retryAfterMs: 0 },
        ),
    };
    const res = await requestCode(testApp({ clock, rateLimiter }), 'sam.staff@mantu.com');
    expect(res.status).toBe(429);
    expect(await count('otp_challenges')).toBe(0);
  });

  it('never issues a code when the limiter itself fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const rateLimiter: RateLimiter = { hit: () => Promise.reject(new Error('d1 unavailable')) };
    const res = await requestCode(testApp({ clock, rateLimiter }), 'sam.staff@mantu.com');
    expect(res.status).toBe(500);
    expect(await count('otp_challenges')).toBe(0);
    expect(await outbox()).toEqual([]);
  });
});

describe('parallel OTP request then verify (workerd pool)', () => {
  // Four requests stay inside the production five-per-address limit. The limiter is unchanged.
  it('accepts exactly one code from a burst and rejects every code after that', async () => {
    await env.DB.prepare(
      `INSERT INTO allowed_domains (domain, created_at) VALUES ('example.invalid', 1)`,
    ).run();
    const email = 'ada@example.invalid';
    const app = testApp({ clock });
    const burst = 4;
    const asked = await Promise.all(
      Array.from({ length: burst }, async () => {
        const res = await requestCode(app, email);
        await res.text();
        return res.status;
      }),
    );
    expect(asked).toEqual([202, 202, 202, 202]);

    const messages = (await outbox()).filter((message) => message.to_email === email);
    expect(messages).toHaveLength(burst);
    const codes = messages.map((message) => {
      const match = /\b(\d{6})\b/.exec(message.text);
      if (!match?.[1]) throw new Error('missing code');
      return match[1];
    });
    expect(new Set(codes).size).toBe(codes.length);

    const pepper = testConfig().secrets.otpPepper;
    const digests = await Promise.all(
      codes.map(async (code) => ({
        code,
        hash: await hmacHex(pepper, `staff:${email}::${code}`),
      })),
    );
    // This pool finishes each request's invalidate and insert before the next request starts, so the
    // burst above leaves one open row. A yielding D1 overlaps those two statements (the db test leaves
    // six open). Put every mailed challenge back to open, which is that overlapped state, then verify.
    await env.DB.prepare(
      `UPDATE otp_challenges SET consumed_at = NULL, attempts = 0 WHERE email = ?`,
    )
      .bind(email)
      .run();
    const openRows = async () => {
      const rows = await env.DB.prepare(
        `SELECT code_hash FROM otp_challenges WHERE consumed_at IS NULL ORDER BY created_at DESC, id DESC`,
      ).all<{ code_hash: string }>();
      return rows.results.map((row) => row.code_hash);
    };
    const openBefore = await openRows();
    expect(openBefore).toHaveLength(burst);
    const signedIn: number[] = [];
    while (signedIn.length < codes.length) {
      const [latest] = await openRows();
      if (!latest) break;
      const code = digests.find((item) => item.hash === latest)?.code;
      if (!code) break;
      const res = await verify(app, email, code);
      await res.text();
      if (res.status !== 200) break;
      signedIn.push(res.status);
    }
    expect({ signedIn: signedIn.length, sessions: await count('sessions') }).toEqual({
      signedIn: 1,
      sessions: 1,
    });

    const again: number[] = [];
    for (const code of codes) {
      const res = await verify(app, email, code);
      await res.text();
      again.push(res.status);
    }
    expect(again.every((status) => status === 400)).toBe(true);
    expect(await count('sessions')).toBe(1);
  });
});

// ------------------------------------------------------------------ verifying a code

describe('POST /api/auth/otp/verify', () => {
  it('allows 50 checks per /24 network per 15 minutes; the 51st is 429 before the code is looked at', async () => {
    const app = testApp({ clock });
    const check = (ip: string) =>
      post(
        app,
        '/api/auth/otp/verify',
        { email: 'sam.staff@mantu.com', code: '000000' },
        {
          'CF-Connecting-IP': ip,
        },
      );
    for (let i = 0; i < 50; i++)
      expect((await check(`198.51.100.${(i % 250) + 1}`)).status).toBe(400);
    // Even a correct code is refused once the network is over its budget.
    await requestCode(app, 'sam.staff@mantu.com', { 'CF-Connecting-IP': '198.51.100.99' });
    const real = await latestCode('sam.staff@mantu.com');
    const over = await post(
      app,
      '/api/auth/otp/verify',
      { email: 'sam.staff@mantu.com', code: real },
      { 'CF-Connecting-IP': '198.51.100.99' },
    );
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe('900');
    expect(await count('sessions')).toBe(0);
    expect((await check('198.51.101.1')).status).toBe(400); // another network
    time.now += 15 * MIN;
    expect((await check('198.51.100.1')).status).toBe(400);
  });

  it('audits the sign-in by ids only: staff.signin, the user as actor and target, the method, a truncated IP', async () => {
    await env.DB.prepare('DELETE FROM audit_log').run();
    await allowSyntheticStaffDomain();
    const app = testApp({ clock });
    const { res } = await signIn(app, 'owner.person@vision.invalid');
    const { user } = (await res.json()) as { user: { id: string } };
    const rows = await env.DB.prepare('SELECT * FROM audit_log').all<Record<string, unknown>>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({
      actor_type: 'user',
      actor_id: user.id,
      action: 'staff.signin',
      target_type: 'user',
      target_id: user.id,
      ip_prefix: '203.0.113.0/24',
      metadata: JSON.stringify({ method: 'otp' }),
    });
    expect(JSON.stringify(rows.results)).not.toContain('owner.person');
  });

  it('writes no sign-in audit row for a refused code', async () => {
    await env.DB.prepare('DELETE FROM audit_log').run();
    const app = testApp({ clock });
    await requestCode(app, 'sam.staff@mantu.com');
    await verify(app, 'sam.staff@mantu.com', '000000');
    expect(await count('audit_log')).toBe(0);
  });

  it('creates a member on first sign-in, names them from the address, and sets the cookie', async () => {
    await allowSyntheticStaffDomain();
    const app = testApp({ clock });
    const { res } = await signIn(app, 'owner.person@vision.invalid');
    const body = (await res.json()) as { user: { id: string } };
    expect(body).toEqual({
      user: {
        id: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/),
        email: 'owner.person@vision.invalid',
        name: 'Owner Person',
        role: 'member',
        sections: ['videos', 'shares'],
        roles: [{ id: ROLE_IDS.manager, name: 'Manager' }],
      },
    });
    const row = await users.findByEmail(db, 'owner.person@vision.invalid');
    expect(row).toMatchObject({
      id: body.user.id,
      role: 'member',
      name: 'Owner Person',
      lastLoginAt: START,
    });
  });

  it('access default: a new non-bootstrap user resolves to the Manager role', async () => {
    const email = 'new.staff@mantu.com';
    expect(email).not.toBe(env.BOOTSTRAP_ADMIN_EMAIL);
    const { res } = await signIn(testApp({ clock }), email);
    const body = (await res.json()) as { user: { id: string; role: string } };
    expect(body.user.role).toBe('member');
    const roles = await env.DB.prepare(
      `SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id`,
    )
      .bind(body.user.id)
      .all<{ role_id: string }>();
    expect(roles.results.map((row) => row.role_id)).toEqual([ROLE_IDS.manager]);
  });

  it('makes BOOTSTRAP_ADMIN_EMAIL an admin on first sign-in', async () => {
    const { res } = await signIn(testApp({ clock }), 'admin@mantu.com');
    expect(((await res.json()) as { user: { role: string } }).user.role).toBe('admin');
    expect((await users.findByEmail(db, 'admin@mantu.com'))?.role).toBe('admin');
  });

  it('keeps the role and name of an existing user and updates last_login_at', async () => {
    await users.create(db, {
      email: 'lead@amaris.com',
      name: 'The Lead',
      role: 'admin',
      createdAt: 5,
    });
    time.now = START + HOUR;
    const { res } = await signIn(testApp({ clock }), 'lead@amaris.com');
    expect(((await res.json()) as { user: unknown }).user).toMatchObject({
      name: 'The Lead',
      role: 'admin',
    });
    expect((await users.findByEmail(db, 'lead@amaris.com'))?.lastLoginAt).toBe(START + HOUR);
    expect(await count('users')).toBe(1);
  });

  it('sets a __Host- session cookie with the required flags', async () => {
    const { res } = await signIn(testApp({ clock }), 'sam.staff@mantu.com');
    const header = res.headers.get('set-cookie') ?? '';
    const parts = header.split('; ');
    expect(parts[0]).toMatch(new RegExp(`^${COOKIE}=[A-Za-z0-9_-]{43}$`));
    expect(parts).toEqual(
      expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=604800']),
    );
    expect(header).not.toMatch(/domain=/i);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('stores only the HMAC of the cookie value, never the value', async () => {
    const { cookie } = await signIn(testApp({ clock }), 'sam.staff@mantu.com');
    const token = cookie.slice(COOKIE.length + 1);
    const rows = (
      await env.DB.prepare(
        'SELECT id_hash, expires_at, created_at, last_seen_at, ip_prefix FROM sessions',
      ).all<Record<string, unknown>>()
    ).results;
    expect(rows).toEqual([
      {
        id_hash: await hmacHex(env.SESSION_PEPPER, token),
        created_at: START,
        last_seen_at: START,
        expires_at: START + 7 * 24 * HOUR,
        ip_prefix: '203.0.113.0/24',
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('collapses wrong, reused, expired, locked and never-issued codes into one identical 400', async () => {
    const app = testApp({ clock });
    const email = 'sam.staff@mantu.com';
    const outcomes: string[] = [];
    const record = async (res: Response) => {
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.status).toBe(400);
      outcomes.push(await res.text());
    };

    // never issued
    await record(await verify(app, 'nobody@mantu.com', '123456'));
    // wrong code
    await requestCode(app, email);
    const code = await latestCode(email);
    const wrong = code === '000000' ? '000001' : '000000';
    await record(await verify(app, email, wrong));
    // reused code
    expect((await verify(app, email, code)).status).toBe(200);
    await record(await verify(app, email, code));
    // expired
    time.now += 5 * MIN;
    await requestCode(app, email);
    const stale = await latestCode(email);
    time.now += 10 * MIN;
    await record(await verify(app, email, stale));
    // locked: 5 wrong attempts, then even the right code fails
    time.now += 20 * MIN;
    await requestCode(app, email);
    const right = await latestCode(email);
    for (let i = 0; i < 5; i++) await verify(app, email, right === '000000' ? '000001' : '000000');
    await record(await verify(app, email, right));

    expect(outcomes).toHaveLength(5);
    for (const body of outcomes) expect(JSON.parse(body)).toEqual(GENERIC);
    expect(new Set(outcomes).size).toBe(1);
  });

  it('rejects a disabled user with the same generic error and creates no session', async () => {
    const app = testApp({ clock });
    const u = await users.create(db, { email: 'gone@mantu.com', role: 'member', createdAt: START });
    await requestCode(app, 'gone@mantu.com');
    const code = await latestCode('gone@mantu.com');
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').bind(START, u.id).run();

    const res = await verify(app, 'gone@mantu.com', code);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(GENERIC);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(0);
  });

  it('rejects a code issued before its domain was removed, and creates no user', async () => {
    const app = testApp({ clock });
    await env.DB.prepare(
      `INSERT INTO allowed_domains (domain, created_at) VALUES ('extra.test', 1)`,
    ).run();
    await requestCode(app, 'a@extra.test');
    const code = await latestCode('a@extra.test');
    await env.DB.prepare(`DELETE FROM allowed_domains WHERE domain = 'extra.test'`).run();

    const res = await verify(app, 'a@extra.test', code);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(GENERIC);
    expect(await count('users')).toBe(0);
  });

  it('rotates: the session presented at sign-in is deleted and a fresh one issued', async () => {
    const app = testApp({ clock });
    const first = await signIn(app, 'sam.staff@mantu.com');
    expect(await count('sessions')).toBe(1);
    const second = await signIn(app, 'sam.staff@mantu.com', first.cookie);
    expect(second.cookie).not.toBe(first.cookie);
    expect(await count('sessions')).toBe(1);
    expect((await get(app, '/api/me', first.cookie)).status).toBe(401);
    expect((await get(app, '/api/me', second.cookie)).status).toBe(200);
  });

  it('never adopts a session id supplied by the client (fixation)', async () => {
    const app = testApp({ clock });
    const planted = `${COOKIE}=${'A'.repeat(43)}`;
    const { cookie } = await signIn(app, 'sam.staff@mantu.com', planted);
    expect(cookie).not.toBe(planted);
    expect(await count('sessions')).toBe(1);
    expect((await get(app, '/api/me', planted)).status).toBe(401);
  });

  it.each([
    ['five digits', '{"email":"sam.staff@mantu.com","code":"12345"}'],
    ['letters', '{"email":"sam.staff@mantu.com","code":"abcdef"}'],
    ['numeric code', '{"email":"sam.staff@mantu.com","code":123456}'],
    ['no email', '{"code":"123456"}'],
    ['not json', 'nope'],
  ])('rejects a malformed body (%s) with 400 validation and no cookie', async (_name, body) => {
    const res = await post(testApp({ clock }), '/api/auth/otp/verify', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'validation' } });
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});

// ------------------------------------------------------------------ sessions

describe('sessions: GET /api/me, expiry, sign-out', () => {
  it('returns 401 without a session and for a garbage cookie', async () => {
    const app = testApp({ clock });
    const anon = await get(app, '/api/me');
    expect(anon.status).toBe(401);
    expect(await anon.json()).toMatchObject({ error: { code: 'unauthenticated' } });
    expect((await get(app, '/api/me', `${COOKIE}=garbage`)).status).toBe(401);
    expect((await get(app, '/api/me', `${COOKIE}=${'B'.repeat(43)}`)).status).toBe(401);
  });

  it('returns the signed-in user', async () => {
    await allowSyntheticStaffDomain();
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'owner.person@vision.invalid');
    const res = await get(app, '/api/me', cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      user: {
        id: expect.any(String),
        email: 'owner.person@vision.invalid',
        name: 'Owner Person',
        role: 'member',
        sections: ['videos', 'shares'],
        roles: [{ id: ROLE_IDS.manager, name: 'Manager' }],
      },
    });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('returns the assigned role names for a new member on sign-in and on /api/me', async () => {
    await env.DB.prepare(`DELETE FROM allowed_domains WHERE domain = 'example.invalid'`).run();
    await env.DB.prepare(
      `INSERT INTO allowed_domains (domain, created_at) VALUES ('example.invalid', 1)`,
    ).run();
    const app = testApp({ clock });
    const email = 'ada.member@example.invalid';
    const signed = await signIn(app, email);
    const verifyBody = (await signed.res.json()) as {
      user: { role: string; roles?: { id: string; name: string }[] };
    };
    expect(verifyBody.user.role).toBe('member');
    expect(verifyBody.user.roles).toEqual([{ id: ROLE_IDS.manager, name: 'Manager' }]);

    const me = await get(app, '/api/me', signed.cookie);
    expect(me.status).toBe(200);
    expect(
      ((await me.json()) as { user: { roles?: { id: string; name: string }[] } }).user.roles,
    ).toEqual([{ id: ROLE_IDS.manager, name: 'Manager' }]);
    await env.DB.prepare(`DELETE FROM allowed_domains WHERE domain = 'example.invalid'`).run();
  });

  it('expires after 8 hours idle (401) and removes the row', async () => {
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'sam.staff@mantu.com');
    time.now = START + 8 * HOUR - 1;
    expect((await get(app, '/api/me', cookie)).status).toBe(200);
    time.now = START + 16 * HOUR; // 8 h after the last request
    expect((await get(app, '/api/me', cookie)).status).toBe(401);
    expect(await count('sessions')).toBe(0);
  });

  it('keeps a session alive through activity, but ends it 7 days after sign-in', async () => {
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'sam.staff@mantu.com');
    for (time.now = START + 6 * HOUR; time.now < START + 7 * 24 * HOUR; time.now += 6 * HOUR) {
      expect((await get(app, '/api/me', cookie)).status, `at +${(time.now - START) / HOUR} h`).toBe(
        200,
      );
    }
    time.now = START + 7 * 24 * HOUR;
    expect((await get(app, '/api/me', cookie)).status).toBe(401);
  });

  it('slides last_seen_at at most once per 5 minutes', async () => {
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'sam.staff@mantu.com');
    const lastSeen = async () =>
      (await env.DB.prepare('SELECT last_seen_at AS t FROM sessions').first<{ t: number }>())?.t;

    time.now = START + 4 * MIN;
    await get(app, '/api/me', cookie);
    expect(await lastSeen()).toBe(START);
    time.now = START + 5 * MIN;
    await get(app, '/api/me', cookie);
    expect(await lastSeen()).toBe(START + 5 * MIN);
    time.now = START + 9 * MIN;
    await get(app, '/api/me', cookie);
    expect(await lastSeen()).toBe(START + 5 * MIN);
  });

  it('ends the session of a user who gets disabled', async () => {
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'sam.staff@mantu.com');
    await env.DB.prepare('UPDATE users SET disabled_at = ?').bind(START).run();
    expect((await get(app, '/api/me', cookie)).status).toBe(401);
  });

  it('sign-out deletes the row, clears the cookie, and the old cookie stops working', async () => {
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'sam.staff@mantu.com');
    const res = await post(app, '/api/auth/signout', {}, { Cookie: cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('set-cookie')?.split('; ')).toEqual(
      expect.arrayContaining([
        `${COOKIE}=`,
        'Max-Age=0',
        'Path=/',
        'HttpOnly',
        'Secure',
        'SameSite=Lax',
      ]),
    );
    expect(await count('sessions')).toBe(0);
    expect((await get(app, '/api/me', cookie)).status).toBe(401);
  });

  it('sign-out without a session still succeeds and clears the cookie', async () => {
    const res = await post(testApp({ clock }), '/api/auth/signout', {});
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('sign-out is protected by the CSRF gate', async () => {
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'sam.staff@mantu.com');
    const res = await app.request(`${ORIGIN}/api/auth/signout`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(403);
    expect(await count('sessions')).toBe(1);
  });

  it('uses the current role on every request (demotion applies immediately)', async () => {
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'admin@mantu.com');
    expect(
      ((await (await get(app, '/api/me', cookie)).json()) as { user: { role: string } }).user.role,
    ).toBe('admin');
    await env.DB.prepare(`UPDATE users SET role = 'member'`).run();
    expect(
      ((await (await get(app, '/api/me', cookie)).json()) as { user: { role: string } }).user.role,
    ).toBe('member');
  });
});

describe('/api/admin/* is guarded by requireAdmin', () => {
  it('401 anonymous, 403 member, passes an admin through to routing (404: no routes yet)', async () => {
    const app = testApp({ clock });
    const memberSession = await signIn(app, 'member@mantu.com');
    const adminSession = await signIn(app, 'admin@mantu.com');

    const status = async (cookie?: string) =>
      (await get(app, '/api/admin/anything', cookie)).status;
    expect(await status()).toBe(401);
    expect(await status(memberSession.cookie)).toBe(403);
    expect(await status(adminSession.cookie)).toBe(404);
  });

  it('applies to POST and to the bare /api/admin path too', async () => {
    const app = testApp({ clock });
    const { cookie } = await signIn(app, 'member@mantu.com');
    expect((await get(app, '/api/admin')).status).toBe(401);
    expect((await get(app, '/api/admin', cookie)).status).toBe(403);
    expect((await post(app, '/api/admin/users', {}, { Cookie: cookie })).status).toBe(403);
    expect((await post(app, '/api/admin/users', {})).status).toBe(401);
  });
});

describe('staff.signin audit comes before the session', () => {
  it('a failed audit write fails the sign-in and leaves no session and no cookie', async () => {
    const app = testApp({ clock });
    await requestCode(app, 'sam.staff@mantu.com');
    const code = await latestCode('sam.staff@mantu.com');
    await env.DB.exec(
      `CREATE TRIGGER fail_signin_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'staff.signin' BEGIN SELECT RAISE(ABORT, 'audit down'); END`,
    );
    try {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = await verify(app, 'sam.staff@mantu.com', code);
      expect(res.status).toBe(500);
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(await count('sessions')).toBe(0);
    } finally {
      await env.DB.exec('DROP TRIGGER fail_signin_audit');
    }
  });
});
