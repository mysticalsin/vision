import { env } from 'cloudflare:test';
import {
  BUYER_ROOM_PURGE_NOTICE,
  CONSENT_POLICY_VERSION,
  noticeCookies,
  newId,
  refusalErasesStoredEvents,
} from '@vision/core';
import { createDb, rooms, schema } from '@vision/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const AT = 1_700_000_000_000;

describe('privacy and security', () => {
  beforeEach(async () => {
    await env.DB.batch(
      [
        'viewer_consents',
        'viewers',
        'shares',
        'audit_log',
        'sessions',
        'users',
        'settings',
        'allowed_domains',
      ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    );
  });

  it('reports the resolved retention months and the erasure rule without deleting watch rows', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const db = createDb(env.DB);
    await db.insert(schema.settings).values({ key: 'retentionMonths', value: 12 });
    const res = await call(app, 'GET', '/api/admin/privacy-security', { cookie: admin.cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      cookies: {
        banner: boolean;
        necessary: { name: string; purpose: string; lifetime: string }[];
      };
      consentRule: { refusalErasesStoredEvents: boolean; refusalStopsFutureEvents: boolean };
      retention: {
        months: number;
        fixed: { data: string; period: string }[];
      };
    };
    expect(body.cookies.banner).toBe(false);
    expect(body.cookies.necessary).toEqual([...noticeCookies('otp')]);
    expect(body.consentRule.refusalStopsFutureEvents).toBe(true);
    expect(body.consentRule.refusalErasesStoredEvents).toBe(refusalErasesStoredEvents());
    expect(body.retention.months).toBe(12);
    expect(body.retention.fixed).toEqual(
      expect.arrayContaining([
        { data: 'buyer questions', period: BUYER_ROOM_PURGE_NOTICE },
        { data: 'calculator entries', period: BUYER_ROOM_PURGE_NOTICE },
        { data: 'champion-brief text', period: BUYER_ROOM_PURGE_NOTICE },
      ]),
    );
    const meta = await app.request('https://vision.test/api/public/meta');
    expect(((await meta.json()) as { retentionMonths: number }).retentionMonths).toBe(12);
  });

  it('states the daily buyer purge and the last run, without a buyer address', async () => {
    const notice = BUYER_ROOM_PURGE_NOTICE;
    expect(notice).toBe(
      'Buyer room data older than 90 days is purged at 00:00 BRT (03:00 UTC) on the production schedule. Development and end-to-end environments do not schedule that purge.',
    );
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const first = await call(app, 'GET', '/api/admin/privacy-security', { cookie: admin.cookie });
    const opened = (await first.json()) as {
      retention: {
        fixed: { data: string; period: string }[];
        lastRun: { counts: { questions: number } } | null;
      };
    };
    expect(opened.retention.fixed).toEqual(
      expect.arrayContaining([
        { data: 'buyer questions', period: notice },
        { data: 'calculator entries', period: notice },
        { data: 'champion-brief text', period: notice },
      ]),
    );
    expect(JSON.stringify(opened)).not.toContain('Not automated yet');
    expect(opened.retention.lastRun).toBeNull();

    const counts = {
      otpChallenges: 0,
      sessions: 0,
      viewerSessions: 0,
      rateLimits: 0,
      devOutbox: 0,
      viewEvents: 0,
      auditLog: 0,
      readNotifications: 0,
      viewersAnonymised: 0,
      shareRecipients: 0,
      endedShareSessions: 0,
      abandonedUploads: 0,
      questions: 2,
      entries: 0,
      opens: 0,
      briefs: 0,
      clocks: 0,
    };
    await createDb(env.DB)
      .insert(schema.auditLog)
      .values({
        id: 'run-1',
        actorType: 'system',
        action: 'retention.run',
        metadata: {
          startedAt: AT,
          endedAt: AT + 1000,
          outcome: 'ok',
          counts,
          email: 'buyer@example.test',
        },
        createdAt: AT + 1000,
      });
    const second = await call(app, 'GET', '/api/admin/privacy-security', { cookie: admin.cookie });
    const again = (await second.json()) as {
      retention: {
        lastRun: { startedAt: number; endedAt: number; outcome: string; counts: typeof counts };
      };
    };
    expect(again.retention.lastRun).toEqual({
      startedAt: AT,
      endedAt: AT + 1000,
      outcome: 'ok',
      counts: { ...counts, scopeDecisions: 0 },
    });
    expect(JSON.stringify(again)).not.toContain('buyer@example.test');
  });

  it('lists the sign-in provider cookie only when AUTH_PROVIDER is cloudflare-access', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await call(app, 'GET', '/api/admin/privacy-security', { cookie: admin.cookie });
    const body = (await res.json()) as { cookies: { necessary: { name: string }[] } };
    expect(deps.config.auth.provider).toBe('otp');
    expect(body.cookies.necessary).toEqual([...noticeCookies('otp')]);
    const access = testDeps({
      config: {
        ...deps.config,
        auth: {
          provider: 'cloudflare-access',
          teamDomain: 'team.example',
          audStaff: 'staff-aud',
          audViewer: 'viewer-aud',
        },
      },
    });
    const accessApp = testApp(access);
    const accessAdmin = await signedIn(access, 'admin');
    const accessRes = await call(accessApp, 'GET', '/api/admin/privacy-security', {
      cookie: accessAdmin.cookie,
    });
    const accessBody = (await accessRes.json()) as { cookies: { necessary: { name: string }[] } };
    expect(accessBody.cookies.necessary).toEqual([...noticeCookies('cloudflare-access')]);
  });

  it('lists a refusal receipt, has no delete route, and drops the row when the viewer is erased', async () => {
    const deps = testDeps({ clock: { now: () => AT } });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const db = createDb(env.DB);
    const shareId = newId(AT);
    const viewerId = newId(AT + 1);
    await db.insert(schema.shares).values({
      id: shareId,
      tokenHash: 'b'.repeat(64),
      createdBy: admin.user.id,
      title: 'Synthetic screening',
      createdAt: AT,
    });
    await db.insert(schema.viewers).values({
      id: viewerId,
      shareId,
      email: 'buyer@client.test',
      domain: 'client.test',
      origin: 'invited',
      firstVerifiedAt: AT,
      lastSeenAt: AT,
    });
    await rooms.recordConsent(db, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: AT,
    });
    const listed = await call(app, 'GET', '/api/admin/privacy-security/consents', {
      cookie: admin.cookie,
    });
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      items: { analytics: boolean; policyVersion: string; shareTitle: string; email?: string }[];
    };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      shareTitle: 'Synthetic screening',
      email: 'buyer@client.test',
    });
    const removed = await call(app, 'DELETE', '/api/admin/privacy-security/consents', {
      cookie: admin.cookie,
    });
    expect(removed.status).toBe(404);
    await env.DB.prepare('DELETE FROM viewers WHERE id = ?').bind(viewerId).run();
    const after = await call(app, 'GET', '/api/admin/privacy-security/consents', {
      cookie: admin.cookie,
    });
    expect(((await after.json()) as { items: unknown[] }).items).toEqual([]);
  });

  it('still audits allowed_domain.create on the existing domain route', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await call(app, 'POST', '/api/admin/allowed-domains', {
      cookie: admin.cookie,
      json: { domain: 'example.com' },
    });
    expect(res.status).toBe(201);
    const rows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'allowed_domain.create'`,
    ).all<{ n: number }>();
    expect(rows.results[0]?.n).toBe(1);
  });
});
