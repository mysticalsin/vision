import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { createDb, users } from '@vision/db';
import worker, { VisionMedia } from '../src/worker.js';
import { ORIGIN } from './helpers.js';

// Calls the Worker's fetch handler with the real test bindings (including ASSETS).
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
const get = (path: string, init?: RequestInit<IncomingRequestCfProperties>) =>
  worker.fetch(new IncomingRequest(`${ORIGIN}${path}`, init), env, createExecutionContext());

describe('worker wiring (test wrangler config: assets, run_worker_first)', () => {
  it('serves the SPA shell through the Worker with security headers', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Vision');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('strict-transport-security')).toBe(
      'max-age=63072000; includeSubDomains',
    );
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });

  it('does not serve the page for a missing script', async () => {
    const missing = await get('/assets/missing.js');
    const body = await missing.text();
    expect(missing.status, body).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');
    expect(missing.headers.get('content-type') ?? '').not.toContain('text/html');
    expect(body).not.toContain('<html');
    expect(body.toLowerCase()).not.toContain('vision');
    const page = await get('/library');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Vision');
  });

  it('falls back to the SPA for client routes and sends no-referrer on /s/*', async () => {
    const res = await get('/s/some-token');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Vision');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('answers unknown /api paths with the JSON 404, not the SPA', async () => {
    const res = await get('/api/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: expect.any(String) } });
  });

  it('mounts the admin upload routes behind the staff session', async () => {
    const res = await get('/api/admin/uploads/01ARYZ6S41TSV4RRFFQ69G5FAV');
    expect(res.status).toBe(401);
  });

  it('rejects an API POST without the CSRF header', async () => {
    const res = await get('/api/anything', { method: 'POST', headers: { Origin: ORIGIN } });
    expect(res.status).toBe(403);
  });

  it('serves /internal/storage through the Worker: 401 without a token, not the SPA', async () => {
    const res = await get('/internal/storage/videos/a/b');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('exports the media container class for the Durable Object binding', () => {
    expect(typeof VisionMedia).toBe('function');
  });

  it('fails fast when MEDIA_PROVIDER=container has no MEDIA binding', async () => {
    const container = { ...env, MEDIA_PROVIDER: 'container' };
    expect(() =>
      worker.fetch(new IncomingRequest(`${ORIGIN}/api/nope`), container, createExecutionContext()),
    ).toThrow(/MEDIA/);
  });

  it('fails fast when MAILER=cloudflare has no EMAIL binding', async () => {
    const cloudflare = { ...env, MAILER: 'cloudflare' };
    expect(() =>
      worker.fetch(new IncomingRequest(`${ORIGIN}/api/nope`), cloudflare, createExecutionContext()),
    ).toThrow(/Invalid configuration:.*EMAIL/);
  });

  it('starts with MAILER=cloudflare when the EMAIL binding and EMAIL_FROM exist', async () => {
    const cloudflare = {
      ...env,
      MAILER: 'cloudflare',
      EMAIL: { send: () => Promise.resolve({ messageId: 'm1' }) },
      EMAIL_FROM: 'no-reply@example.test',
    };
    const res = await worker.fetch(
      new IncomingRequest(`${ORIGIN}/api/nope`),
      cloudflare,
      createExecutionContext(),
    );
    expect(res.status).toBe(404);
  });

  it('starts with MEDIA_PROVIDER=container when the MEDIA binding exists', async () => {
    const container = {
      ...env,
      MEDIA_PROVIDER: 'container',
      MEDIA: {} as DurableObjectNamespace<VisionMedia>,
    };
    const res = await worker.fetch(
      new IncomingRequest(`${ORIGIN}/api/nope`),
      container,
      createExecutionContext(),
    );
    expect(res.status).toBe(404);
  });

  it('runs the retention job from the scheduled handler', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const now = Date.now();
    await env.DB.prepare('DELETE FROM otp_challenges').run();
    const insert = env.DB.prepare(
      `INSERT INTO otp_challenges (id, purpose, email, code_hash, expires_at, created_at) VALUES (?, 'staff', 'a@mantu.com', 'h', ?, ?)`,
    );
    await env.DB.batch([
      insert.bind('OLD', now, now - 25 * 3_600_000),
      insert.bind('NEW', now + 600_000, now - 3_600_000),
    ]);
    const ctx = createExecutionContext();
    worker.scheduled(
      createScheduledController({ cron: '0 3 * * *', scheduledTime: now }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    const left = await env.DB.prepare('SELECT id FROM otp_challenges').all<{ id: string }>();
    expect(left.results.map((r) => r.id)).toEqual(['NEW']);
    expect(log).toHaveBeenCalledWith(
      'retention.done',
      expect.stringContaining('"otpChallenges":1'),
    );
    log.mockRestore();
  });

  it('does not purge when RETENTION_PURGE is false, 0, dryrun, OFF, or a spaced off', async () => {
    const now = Date.now();
    for (const value of ['false', '0', 'dryrun', 'OFF', ' off ']) {
      await env.DB.prepare('DELETE FROM otp_challenges').run();
      await env.DB.prepare(
        `INSERT INTO otp_challenges (id, purpose, email, code_hash, expires_at, created_at) VALUES ('OLD', 'staff', 'a@example.test', 'h', ?, ?)`,
      )
        .bind(now, now - 25 * 3_600_000)
        .run();
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const returned = worker.scheduled(
        createScheduledController({ cron: '0 3 * * *', scheduledTime: now }),
        { ...env, RETENTION_PURGE: value },
        createExecutionContext(),
      );
      await returned;
      const left = await env.DB.prepare('SELECT id FROM otp_challenges').all<{ id: string }>();
      expect
        .soft(
          left.results.map((row) => row.id),
          value,
        )
        .toEqual(['OLD']);
      const reason = value.trim().toLowerCase() === 'off' ? 'kill_switch' : 'unrecognised_mode';
      expect.soft(log, value).toHaveBeenCalledWith('retention.skipped', JSON.stringify({ reason }));
      expect.soft(JSON.stringify(log.mock.calls), value).not.toContain(value.trim());
      log.mockRestore();
    }
  });

  it('skips the scheduled purge when RETENTION_PURGE is off', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const db = createDb(env.DB);
    const user = await users.create(db, {
      email: 'kill-switch@example.test',
      role: 'admin',
      createdAt: Date.now(),
    });
    await env.DB.prepare('DELETE FROM access_scopes WHERE user_id = ?').bind(user.id).run();
    await env.DB.prepare('DELETE FROM otp_challenges').run();
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO otp_challenges (id, purpose, email, code_hash, expires_at, created_at) VALUES ('OLD', 'staff', 'a@example.test', 'h', ?, ?)`,
    )
      .bind(now, now - 25 * 3_600_000)
      .run();
    try {
      const returned = worker.scheduled(
        createScheduledController({ cron: '0 3 * * *', scheduledTime: now }),
        { ...env, RETENTION_PURGE: 'off' },
        createExecutionContext(),
      );
      await returned;
      const left = await env.DB.prepare('SELECT id FROM otp_challenges').all<{ id: string }>();
      expect(left.results.map((row) => row.id)).toEqual(['OLD']);
      expect(log).toHaveBeenCalledWith(
        'retention.skipped',
        JSON.stringify({ reason: 'kill_switch' }),
      );
      const scope = await env.DB.prepare('SELECT user_id FROM access_scopes WHERE user_id = ?')
        .bind(user.id)
        .first<{ user_id: string }>();
      expect(scope?.user_id).toBe(user.id);
    } finally {
      log.mockRestore();
      await env.DB.prepare('DELETE FROM otp_challenges').run();
      await env.DB.prepare('DELETE FROM access_scopes WHERE user_id = ?').bind(user.id).run();
      await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(user.id).run();
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();
    }
  });

  it('reports a scheduled dry run and deletes nothing', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await env.DB.prepare('DELETE FROM otp_challenges').run();
    await env.DB.prepare(`DELETE FROM audit_log WHERE action = 'retention.run'`).run();
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO otp_challenges (id, purpose, email, code_hash, expires_at, created_at) VALUES ('OLD', 'staff', 'a@example.test', 'h', ?, ?)`,
    )
      .bind(now, now - 25 * 3_600_000)
      .run();
    try {
      const returned = worker.scheduled(
        createScheduledController({ cron: '0 3 * * *', scheduledTime: now }),
        { ...env, RETENTION_PURGE: 'dry-run' },
        createExecutionContext(),
      );
      await returned;
      const left = await env.DB.prepare('SELECT id FROM otp_challenges').all<{ id: string }>();
      expect(left.results.map((row) => row.id)).toEqual(['OLD']);
      const dry = log.mock.calls.find((call) => call[0] === 'retention.dry_run');
      expect(String(dry?.[1] ?? '')).toContain('"otpChallenges":1');
      const audits = await env.DB.prepare(
        `SELECT id FROM audit_log WHERE action = 'retention.run'`,
      ).all();
      expect(audits.results).toEqual([]);
    } finally {
      log.mockRestore();
      await env.DB.prepare('DELETE FROM otp_challenges').run();
    }
  });

  it('keeps the scheduled event open until the retention audit row is written', async () => {
    await env.DB.prepare(`DELETE FROM audit_log WHERE action = 'retention.run'`).run();
    const ctx = createExecutionContext();
    const returned = worker.scheduled(
      createScheduledController({ cron: '0 3 * * *', scheduledTime: Date.now() }),
      env,
      ctx,
    );
    expect(returned).toBeInstanceOf(Promise);
    await returned;
    const rows = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'retention.run'`,
    ).all<{ metadata: string }>();
    expect(rows.results.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows.results[0]?.metadata);
    expect(text).not.toContain('@');
    expect(text).not.toContain('buyer');
  });

  it('logs and counts scope recompute failures after the scheduled job', async () => {
    const db = createDb(env.DB);
    const disabled = await users.create(db, {
      email: 'disabled-scope@example.test',
      role: 'member',
      createdAt: Date.now(),
    });
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(Date.now(), disabled.id)
      .run();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await worker.scheduled(
        createScheduledController({ cron: '0 3 * * *', scheduledTime: Date.now() }),
        { ...env, RETENTION_PURGE: 'off' },
        createExecutionContext(),
      );
      const entry = log.mock.calls.find((call) => call[0] === 'scope.recompute_failed');
      expect(entry?.[1]).toBeDefined();
      const body = JSON.parse(String(entry?.[1]));
      expect(body.failed).toBeGreaterThan(0);
      expect(body.errors.AppError).toBeGreaterThan(0);
    } finally {
      log.mockRestore();
      await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(disabled.id).run();
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(disabled.id).run();
    }
  });

  it('recomputes access after an audit-insert failure, then rejects without the message', async () => {
    const db = createDb(env.DB);
    const user = await users.create(db, {
      email: 'audit-fail@example.test',
      role: 'admin',
      createdAt: Date.now(),
    });
    await env.DB.prepare('DELETE FROM access_scopes WHERE user_id = ?').bind(user.id).run();
    await env.DB.prepare('DELETE FROM otp_challenges').run();
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO otp_challenges (id, purpose, email, code_hash, expires_at, created_at) VALUES ('OLD', 'staff', 'a@example.test', 'h', ?, ?)`,
    )
      .bind(now, now - 25 * 3_600_000)
      .run();
    const secret = 'buyer@example.test secret-audit';
    await env.DB.prepare(
      `CREATE TRIGGER fail_retention_audit BEFORE INSERT ON audit_log
       WHEN NEW.action = 'retention.run'
       BEGIN SELECT RAISE(ABORT, '${secret}'); END`,
    ).run();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ctx = createExecutionContext();
      const returned = worker.scheduled(
        createScheduledController({ cron: '0 3 * * *', scheduledTime: now }),
        env,
        ctx,
      );
      const caught = await returned.then(
        () => null,
        (err: unknown) => err,
      );
      expect(caught).toMatchObject({ name: 'RetentionAuditError' });
      expect(String(caught)).not.toContain(secret);
      expect(String(caught)).not.toContain('buyer@example.test');
      expect((caught as { cause?: unknown }).cause).toBeUndefined();
      const auditLog = log.mock.calls.find((call) => call[0] === 'retention.audit_failed');
      // D1's query error reports its class as Error. The log keeps that token and not the message.
      expect(auditLog?.[1]).toBe(JSON.stringify({ error: 'Error', phase: 'begin' }));
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
      expect(JSON.stringify(log.mock.calls)).not.toContain('buyer@example.test');
      const scope = await env.DB.prepare('SELECT user_id FROM access_scopes WHERE user_id = ?')
        .bind(user.id)
        .first<{ user_id: string }>();
      expect(scope?.user_id).toBe(user.id);
      const left = await env.DB.prepare('SELECT id FROM otp_challenges').all<{ id: string }>();
      expect(left.results.map((row) => row.id)).toEqual(['OLD']);
    } finally {
      log.mockRestore();
      await env.DB.prepare('DROP TRIGGER IF EXISTS fail_retention_audit').run();
      await env.DB.prepare('DELETE FROM access_scopes WHERE user_id = ?').bind(user.id).run();
      await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(user.id).run();
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();
    }
  });
});
