import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSUMPTION_ID_MAX,
  ASSUMPTION_UNIT_MAX,
  CONSENT_POLICY_VERSION,
  newId,
  newShareToken,
  newViewerSessionToken,
} from '@vision/core';
import { problemRoom, createDb } from '@vision/db';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

const NOW = 1_700_000_000_000;
let now = NOW;
const deps = testDeps({ clock: { now: () => now } });
const app = testApp(deps);

const run = (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .run();

beforeEach(async () => {
  now = NOW;
  await env.DB.batch(
    [
      'view_events',
      'assumption_entries',
      'calculator_opens',
      'champion_briefs',
      'buyer_content_clock',
      'proof_bindings',
      'problem_templates',
      'share_questions',
      'audit_log',
      'viewer_sessions',
      'viewer_consents',
      'viewers',
      'share_items',
      'share_recipients',
      'shares',
      'video_rights',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

async function seedShare() {
  const staff = await signedIn(deps, 'member');
  const { token, tokenHash } = await newShareToken();
  const shareId = newId(NOW);
  await run(
    `INSERT INTO shares (id, token_hash, created_by, title, expires_at, created_at) VALUES (?, ?, ?, 'Synthetic screening', ?, ?)`,
    shareId,
    tokenHash,
    staff.user.id,
    NOW + 86_400_000,
    NOW,
  );
  await run(
    `INSERT INTO share_recipients (share_id, email, invited_at) VALUES (?, 'buyer@example.test', ?)`,
    shareId,
    NOW,
  );
  return { staff, token, shareId };
}

async function seedVideo(
  synthetic: 0 | 1,
  status: 'cleared' | 'revoked' | 'illustrative' = 'cleared',
  videoStatus: 'published' | 'archived' | 'deleted' | 'processing' = 'published',
) {
  const videoId = newId(NOW);
  await run(
    `INSERT INTO videos (id, title, status, created_at, updated_at, synthetic) VALUES (?, 'Synthetic story', ?, ?, ?, ?)`,
    videoId,
    videoStatus,
    NOW,
    NOW,
    synthetic,
  );
  await run(
    `INSERT INTO video_rights (video_id, status, audience, channels, caveats, updated_at) VALUES (?, ?, 'external', '["link"]', 'Figures are illustrative', ?)`,
    videoId,
    status,
    NOW,
  );
  return videoId;
}

async function place(shareId: string, videoId: string) {
  await run(
    `INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 0)`,
    shareId,
    videoId,
  );
}

async function viewerCookie(shareId: string, email = 'buyer@example.test') {
  const viewerId = newId(NOW);
  await run(
    `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES (?, ?, ?, 'example.test', 'invited', ?, ?)`,
    viewerId,
    shareId,
    email,
    NOW,
    NOW,
  );
  const session = await newViewerSessionToken(deps.config.secrets.sessionPepper);
  await run(
    `INSERT INTO viewer_sessions (id_hash, viewer_id, share_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
    session.idHash,
    viewerId,
    shareId,
    NOW + 86_400_000,
    NOW,
  );
  return { viewerId, cookie: `__Host-vision_viewer=${session.token}` };
}

/** Lower case and a hyphen: a ULID is Crockford base32, and a timestamp is digits. */
const LEAK_SENTINEL = 'leak-sentinel';

const templateBody = {
  name: 'Invoice delay',
  statement: 'Invoices wait on a missing match.',
  assumptions: [{ id: 'days', name: 'Days', unit: 'days', min: 0, max: 90 }],
  synthetic: false,
  value: LEAK_SENTINEL,
};

describe('problem room', () => {
  it('is unavailable without a template and refuses a proof that is not cleared synthetic', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const missing = await call(app, 'GET', `/api/public/s/${token}/room`, { cookie: buyer.cookie });
    expect(missing.status).toBe(200);
    expect(await missing.json()).toMatchObject({ available: false });

    const incomplete = await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: { name: 'Only a name', synthetic: true },
    });
    expect(incomplete.status).toBe(400);

    const approved = await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    expect(approved.status).toBe(200);
    const stored = await env.DB.prepare(`SELECT synthetic FROM problem_templates`).first<{
      synthetic: number;
    }>();
    expect(stored?.synthetic).toBe(1);

    const uncleared = await seedVideo(1, 'revoked');
    await place(shareId, uncleared);
    const refused = await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId: uncleared, synthetic: true },
    });
    expect(refused.status).toBe(400);

    const notSynthetic = await seedVideo(0, 'cleared');
    await place(shareId, notSynthetic);
    const hidden = await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId: notSynthetic, synthetic: true },
    });
    expect(hidden.status).toBe(400);

    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    const bound = await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId, synthetic: false },
    });
    expect(bound.status).toBe(200);

    const room = await call(app, 'GET', `/api/public/s/${token}/room`, { cookie: buyer.cookie });
    expect(room.status).toBe(200);
    expect(await room.json()).toMatchObject({
      available: true,
      statement: 'Invoices wait on a missing match.',
      caveats: 'Figures are illustrative',
    });

    const audit = await env.DB.prepare(`SELECT metadata FROM audit_log`).all<{
      metadata: string;
    }>();
    const metadata = audit.results.map(
      (row) => JSON.parse(row.metadata) as Record<string, unknown>,
    );
    expect(metadata).toHaveLength(2);
    expect(metadata).toContainEqual({ shareId });
    expect(metadata).toContainEqual({ shareId, videoId });
    expect(JSON.stringify(audit.results)).not.toContain(LEAK_SENTINEL);
    expect(JSON.stringify(audit.results)).not.toContain('counsel');

    await run(`UPDATE videos SET synthetic = 0 WHERE id = ?`, videoId);
    const clearedFlag = await call(app, 'GET', `/api/public/s/${token}/room`, {
      cookie: buyer.cookie,
    });
    expect(await clearedFlag.json()).toMatchObject({ available: false });

    const other = await signedIn(deps, 'member');
    const denied = await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: other.cookie,
      json: templateBody,
    });
    expect(denied.status).toBe(404);
  });

  it('refuses a template name or an assumption list past the limit', async () => {
    const { staff, shareId } = await seedShare();
    const longName = await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: { ...templateBody, name: 'n'.repeat(201) },
    });
    expect(longName.status).toBe(400);
    const many = await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: {
        ...templateBody,
        assumptions: Array.from({ length: 21 }, (_, index) => ({
          id: `a${index}`,
          name: 'Days',
          unit: 'days',
          min: 0,
          max: 90,
        })),
      },
    });
    expect(many.status).toBe(400);
    const longStatement = await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: { ...templateBody, statement: 's'.repeat(2001) },
    });
    expect(longStatement.status).toBe(400);
    const stored = await env.DB.prepare(`SELECT COUNT(*) AS n FROM problem_templates`).first<{
      n: number;
    }>();
    expect(stored?.n).toBe(0);
  });

  it('refuses a proof that is not live or is not in this screening', async () => {
    const { staff, shareId } = await seedShare();
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const outsider = await seedVideo(1, 'cleared');
    const outside = await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId: outsider },
    });
    expect(outside.status).toBe(400);

    const archived = await seedVideo(1, 'cleared', 'archived');
    await place(shareId, archived);
    const parked = await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId: archived },
    });
    expect(parked.status).toBe(400);
    const bindings = await env.DB.prepare(`SELECT COUNT(*) AS n FROM proof_bindings`).first<{
      n: number;
    }>();
    expect(bindings?.n).toBe(0);
  });

  it('reads an available room before a choice and stores no open or assumption', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId },
    });
    const room = await call(app, 'GET', `/api/public/s/${token}/room`, { cookie: buyer.cookie });
    expect(room.status).toBe(200);
    const opens = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calculator_opens`).first<{
      n: number;
    }>();
    const entries = await env.DB.prepare(`SELECT COUNT(*) AS n FROM assumption_entries`).first<{
      n: number;
    }>();
    expect(opens?.n).toBe(0);
    expect(entries?.n).toBe(0);
  });

  it('records nothing before a choice, and a denial stops a later open, save, and brief', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const other = await viewerCookie(shareId, 'other@example.test');
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId },
    });

    const undecided = await call(app, 'GET', `/api/public/s/${token}/room`, {
      cookie: buyer.cookie,
    });
    expect(undecided.status).toBe(200);
    const beforeChoice = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calculator_opens`).first<{
      n: number;
    }>();
    expect(beforeChoice?.n).toBe(0);

    const allow = await call(app, 'POST', `/api/public/s/${token}/consent`, {
      cookie: buyer.cookie,
      json: { analytics: true, policyVersion: CONSENT_POLICY_VERSION },
    });
    expect(allow.status).toBe(200);
    const opened = await call(app, 'GET', `/api/public/s/${token}/room`, { cookie: buyer.cookie });
    expect(opened.status).toBe(200);
    const afterGet = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calculator_opens`).first<{
      n: number;
    }>();
    expect(afterGet?.n).toBe(0);
    const marked = await call(app, 'POST', `/api/public/s/${token}/room/open`, {
      cookie: buyer.cookie,
    });
    expect(marked.status).toBe(204);
    const afterAllow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calculator_opens`).first<{
      n: number;
    }>();
    expect(afterAllow?.n).toBe(1);
    const saved = await call(app, 'POST', `/api/public/s/${token}/room/assumptions`, {
      cookie: buyer.cookie,
      json: { assumptionId: 'days', value: 12, unit: 'days' },
    });
    expect(saved.status).toBe(200);
    const brief = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: 'Synthetic brief the buyer started' },
    });
    expect(brief.status).toBe(200);

    now += 1;
    const deny = await call(app, 'POST', `/api/public/s/${token}/consent`, {
      cookie: buyer.cookie,
      json: { analytics: false, policyVersion: CONSENT_POLICY_VERSION },
    });
    expect(deny.status).toBe(200);
    const again = await call(app, 'GET', `/api/public/s/${token}/room`, { cookie: buyer.cookie });
    expect(again.status).toBe(200);
    const assumption = await call(app, 'POST', `/api/public/s/${token}/room/assumptions`, {
      cookie: buyer.cookie,
      json: { assumptionId: 'days', value: 9, unit: 'days' },
    });
    expect(assumption.status).toBe(403);
    const assumptionBody = (await assumption.json()) as { error?: { message?: string } };
    expect(assumptionBody.error?.message).toBe('You said no, so this was not saved.');
    expect(assumption.headers.get('cache-control')).toBe('private, no-store');
    const briefAgain = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: 'A later brief' },
    });
    expect(briefAgain.status).toBe(403);
    const briefBody = (await briefAgain.json()) as { error?: { message?: string } };
    expect(briefBody.error?.message).toBe('You said no, so this was not saved.');

    const opens = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calculator_opens`).first<{
      n: number;
    }>();
    const entries = await env.DB.prepare(`SELECT COUNT(*) AS n FROM assumption_entries`).first<{
      n: number;
    }>();
    const briefs = await env.DB.prepare(`SELECT COUNT(*) AS n FROM champion_briefs`).first<{
      n: number;
    }>();
    const clocks = await env.DB.prepare(`SELECT COUNT(*) AS n FROM buyer_content_clock`).first<{
      n: number;
    }>();
    expect(opens?.n).toBe(0);
    expect(entries?.n).toBe(0);
    expect(briefs?.n).toBe(0);
    expect(clocks?.n).toBe(0);

    await run(
      `INSERT INTO champion_briefs (id, share_id, viewer_id, status, body, first_stored_at) VALUES (?, ?, ?, 'draft', 'left behind after no', ?)`,
      newId(NOW),
      shareId,
      buyer.viewerId,
      NOW,
    );
    const otherAllow = await call(app, 'POST', `/api/public/s/${token}/consent`, {
      cookie: other.cookie,
      json: { analytics: true, policyVersion: CONSENT_POLICY_VERSION },
    });
    expect(otherAllow.status).toBe(200);
    const otherBrief = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: other.cookie,
      json: { body: 'The other buyer brief' },
    });
    expect(otherBrief.status).toBe(200);
    const detail = await call(app, 'GET', `/api/shares/${shareId}`, { cookie: staff.cookie });
    const shown = (await detail.json()) as { briefs?: { viewerId: string; body: string }[] };
    expect(shown.briefs?.map((row) => row.viewerId)).toEqual([other.viewerId]);
    expect(JSON.stringify(shown.briefs)).not.toContain('left behind after no');
  });

  it('counts repeated calculator opens once for the same buyer', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const other = await viewerCookie(shareId, 'other@example.test');
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId },
    });
    const allow = await call(app, 'POST', `/api/public/s/${token}/consent`, {
      cookie: buyer.cookie,
      json: { analytics: true, policyVersion: CONSENT_POLICY_VERSION },
    });
    expect(allow.status).toBe(200);
    const otherAllow = await call(app, 'POST', `/api/public/s/${token}/consent`, {
      cookie: other.cookie,
      json: { analytics: true, policyVersion: CONSENT_POLICY_VERSION },
    });
    expect(otherAllow.status).toBe(200);
    const spy = vi.spyOn(problemRoom, 'markOpen');
    const first = await call(app, 'POST', `/api/public/s/${token}/room/open`, {
      cookie: buyer.cookie,
    });
    const second = await call(app, 'POST', `/api/public/s/${token}/room/open`, {
      cookie: buyer.cookie,
    });
    const third = await call(app, 'POST', `/api/public/s/${token}/room/open`, {
      cookie: other.cookie,
    });
    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
    expect(third.status).toBe(204);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
    const rows = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calculator_opens`).first<{
      n: number;
    }>();
    expect(rows?.n).toBe(2);
  });

  it('rejects a cross-origin calculator open before it is recorded', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId },
    });
    await call(app, 'POST', `/api/public/s/${token}/consent`, {
      cookie: buyer.cookie,
      json: { analytics: true, policyVersion: CONSENT_POLICY_VERSION },
    });
    const crossed = await app.request(`${ORIGIN}/api/public/s/${token}/room/open`, {
      method: 'POST',
      headers: {
        'X-Vision-Request': '1',
        Origin: 'https://evil.example',
        Cookie: buyer.cookie,
      },
    });
    expect(crossed.status).toBe(403);
    expect(await crossed.json()).toEqual({
      error: { code: 'forbidden', message: 'Cross-site request rejected' },
    });
    const rows = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calculator_opens`).first<{
      n: number;
    }>();
    expect(rows?.n).toBe(0);
    const same = await call(app, 'POST', `/api/public/s/${token}/room/open`, {
      cookie: buyer.cookie,
    });
    expect(same.status).toBe(204);
  });

  it('returns only the internal code when the room read fails', async () => {
    const { token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const spy = vi
      .spyOn(problemRoom, 'roomFor')
      .mockRejectedValueOnce(new Error('value 14 furlongs Synthetic brief text'));
    const errors: string[] = [];
    const log = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
    const response = await call(app, 'GET', `/api/public/s/${token}/room`, {
      cookie: buyer.cookie,
    });
    spy.mockRestore();
    log.mockRestore();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: 'internal' } });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const logged = errors.join('\n');
    expect(logged).not.toContain('value 14');
    expect(logged).not.toContain('furlongs');
    expect(logged).not.toContain('Synthetic brief text');
  });

  it('keeps a room failure cause in the log and out of the response', async () => {
    const { token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const spy = vi
      .spyOn(problemRoom, 'roomFor')
      .mockRejectedValueOnce(new TypeError('value 14 furlongs Synthetic brief text'));
    const errors: string[] = [];
    const log = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
    const response = await call(app, 'GET', `/api/public/s/${token}/room`, {
      cookie: buyer.cookie,
    });
    spy.mockRestore();
    log.mockRestore();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: 'internal' } });
    const logged = errors.join('\n');
    expect(logged).toContain('TypeError');
    expect(logged).not.toContain('value 14');
    expect(logged).not.toContain('furlongs');
    expect(logged).not.toContain('Synthetic brief text');
  });

  it('logs a room query failure without the bound text', async () => {
    const { token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const err = new Error(
      "Failed query: insert into champion_briefs (body) values ('buyer@example.test')",
    );
    err.cause = new Error('CHECK constraint failed: champion_briefs');
    const spy = vi.spyOn(problemRoom, 'roomFor').mockRejectedValueOnce(err);
    const errors: string[] = [];
    const log = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
    const response = await call(app, 'GET', `/api/public/s/${token}/room`, {
      cookie: buyer.cookie,
    });
    spy.mockRestore();
    log.mockRestore();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: 'internal' } });
    const logged = errors.join('\n');
    expect(logged).toMatch(/room failed: query$/m);
    expect(logged).not.toContain('champion_briefs');
    expect(logged).not.toContain('CHECK');
    expect(logged).not.toContain('constraint');
    expect(logged).not.toContain('insert into');
    expect(logged).not.toContain('buyer@example.test');
    expect(logged).not.toContain('Failed query');
  });

  it('writes the open in the same batch as the assumption', async () => {
    const { staff, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const db = createDb(env.DB);
    const lengths: number[] = [];
    const original = env.DB.batch.bind(env.DB);
    const spy = vi.spyOn(env.DB, 'batch').mockImplementation(async (stmts) => {
      lengths.push(stmts.length);
      const result = await original(stmts);
      if (lengths.length === 1) {
        await env.DB.prepare(`DELETE FROM calculator_opens`).run();
        await env.DB.prepare(`DELETE FROM buyer_content_clock WHERE kind = 'open'`).run();
      }
      return result;
    });
    await problemRoom.saveRoomAssumption(db, {
      shareId,
      viewerId: buyer.viewerId,
      assumptionId: 'days',
      value: 12,
      unit: 'days',
      at: NOW,
    });
    spy.mockRestore();
    expect(lengths[0]).toBeGreaterThanOrEqual(4);
    expect(lengths).toHaveLength(1);
    const opens = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calculator_opens`).first<{
      n: number;
    }>();
    expect(opens?.n).toBe(0);
  });

  it('returns a buyer draft on the screening detail', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId },
    });
    const text = 'Synthetic brief the buyer started';
    const draft = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: text },
    });
    expect(draft.status).toBe(200);
    const detail = await call(app, 'GET', `/api/shares/${shareId}`, { cookie: staff.cookie });
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as {
      briefs?: { viewerId: string; email: string; status: string; body: string }[];
    };
    expect(body.briefs).toEqual([
      {
        viewerId: buyer.viewerId,
        email: 'buyer@example.test',
        status: 'draft',
        body: text,
      },
    ]);
  });

  it('counts one buyer once across three assumptions', async () => {
    const { staff, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    await run(
      `INSERT INTO calculator_opens (share_id, viewer_id, first_stored_at) VALUES (?, ?, ?)`,
      shareId,
      buyer.viewerId,
      NOW,
    );
    for (const [index, assumptionId] of ['days', 'hours', 'cost'].entries()) {
      await run(
        `INSERT INTO assumption_entries (id, share_id, viewer_id, assumption_id, value, unit, first_stored_at) VALUES (?, ?, ?, ?, 1, 'days', ?)`,
        newId(NOW + index + 1),
        shareId,
        buyer.viewerId,
        assumptionId,
        NOW,
      );
    }
    const detail = await call(app, 'GET', `/api/shares/${shareId}`, { cookie: staff.cookie });
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as {
      problemMetric: {
        days30: { saves: number; opens: number };
        days90: { saves: number; opens: number };
      };
    };
    expect(body.problemMetric.days30).toEqual({ saves: 1, opens: 1 });
    expect(body.problemMetric.days90).toEqual({ saves: 1, opens: 1 });
  });

  it('returns the screening detail when the metric query fails', async () => {
    const { staff, shareId } = await seedShare();
    const spy = vi
      .spyOn(problemRoom, 'roomMetric')
      .mockRejectedValueOnce(new Error(`value ${LEAK_SENTINEL} furlongs`));
    const detail = await call(app, 'GET', `/api/shares/${shareId}`, { cookie: staff.cookie });
    spy.mockRestore();
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as { problemMetric?: { error?: boolean } };
    expect(body.problemMetric).toEqual({ error: true });
    expect(JSON.stringify(body)).not.toContain(LEAK_SENTINEL);
    expect(JSON.stringify(body)).not.toContain('furlongs');
  });

  it('returns the screening detail when the brief list fails', async () => {
    const { staff, shareId } = await seedShare();
    const spy = vi
      .spyOn(problemRoom, 'briefsFor')
      .mockRejectedValueOnce(new Error('brief text furlongs'));
    const detail = await call(app, 'GET', `/api/shares/${shareId}`, { cookie: staff.cookie });
    spy.mockRestore();
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as { problemMetric?: { error?: boolean } };
    expect(body.problemMetric).toEqual({ error: true });
    expect(JSON.stringify(body)).not.toContain('furlongs');
  });

  it('stores an in-range assumption for the session buyer only', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const other = await viewerCookie(shareId, 'other@example.test');
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId },
    });
    const questionsBefore = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM share_questions`,
    ).first<{
      n: number;
    }>();

    const saved = await call(app, 'POST', `/api/public/s/${token}/room/assumptions`, {
      cookie: buyer.cookie,
      json: { assumptionId: 'days', value: 10, unit: 'days', viewerId: other.viewerId },
    });
    expect(saved.status).toBe(200);
    expect(saved.headers.get('cache-control')).toBe('private, no-store');
    const again = await call(app, 'POST', `/api/public/s/${token}/room/assumptions`, {
      cookie: buyer.cookie,
      json: { assumptionId: 'days', value: 12, unit: 'days' },
    });
    expect(again.status).toBe(200);
    const rows = await env.DB.prepare(
      `SELECT viewer_id, value, first_stored_at FROM assumption_entries`,
    ).all<{ viewer_id: string; value: number; first_stored_at: number }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({ viewer_id: buyer.viewerId, value: 12 });

    const refused = await call(app, 'POST', `/api/public/s/${token}/room/assumptions`, {
      cookie: buyer.cookie,
      json: { assumptionId: 'days', value: 200, unit: 'furlongs' },
    });
    expect(refused.status).toBe(400);
    const refusedBody = JSON.stringify(await refused.json());
    expect(refusedBody).not.toContain('200');
    expect(refusedBody).not.toContain('furlongs');
    expect(refused.headers.get('cache-control')).toBe('private, no-store');
    const kept = await env.DB.prepare(`SELECT value, unit FROM assumption_entries`).first<{
      value: number;
      unit: string;
    }>();
    expect(kept).toEqual({ value: 12, unit: 'days' });

    const theirs = await call(app, 'GET', `/api/public/s/${token}/room`, { cookie: other.cookie });
    expect(JSON.stringify(await theirs.json())).not.toContain('12');
    const events = await env.DB.prepare(`SELECT COUNT(*) AS n FROM view_events`).first<{
      n: number;
    }>();
    expect(events?.n).toBe(0);
    const questionsAfter = await env.DB.prepare(`SELECT COUNT(*) AS n FROM share_questions`).first<{
      n: number;
    }>();
    expect(questionsAfter?.n).toBe(questionsBefore?.n);

    const anonymous = await call(app, 'POST', `/api/public/s/${token}/room/assumptions`, {
      json: { assumptionId: 'days', value: 10, unit: 'days' },
    });
    expect(anonymous.status).toBe(401);

    await run(`UPDATE shares SET revoked_at = ? WHERE id = ?`, NOW, shareId);
    const revoked = await call(app, 'POST', `/api/public/s/${token}/room/assumptions`, {
      cookie: buyer.cookie,
      json: { assumptionId: 'days', value: 11, unit: 'days' },
    });
    expect(revoked.status).toBe(410);

    const fresh = await call(app, 'GET', `/api/public/s/${token}/room`, {
      cookie: buyer.cookie,
    });
    expect(fresh.status).not.toBe(304);
    expect(fresh.headers.get('cache-control')).toBe('private, no-store');
  });

  it('releases a draft once and does not send anything', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const other = await viewerCookie(shareId, 'other@example.test');
    await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
      cookie: staff.cookie,
      json: templateBody,
    });
    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
      cookie: staff.cookie,
      json: { videoId },
    });
    const text = 'synthetic brief the buyer can share internally';
    const outboxBefore = await env.DB.prepare(`SELECT COUNT(*) AS n FROM dev_outbox`).first<{
      n: number;
    }>();
    const notesBefore = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notifications`).first<{
      n: number;
    }>();

    const draft = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: text, status: 'released' },
    });
    expect(draft.status).toBe(200);
    const edited = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: `${text} edited` },
    });
    expect(edited.status).toBe(200);
    const rows = await env.DB.prepare(
      `SELECT status, body, first_stored_at FROM champion_briefs`,
    ).all<{ status: string; body: string; first_stored_at: number }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]?.status).toBe('draft');
    expect(rows.results[0]?.body).toBe(`${text} edited`);

    const hidden = await call(app, 'GET', `/api/public/s/${token}/room`, { cookie: other.cookie });
    expect(JSON.stringify(await hidden.json())).not.toContain(text);

    const released = await call(
      app,
      'POST',
      `/api/shares/${shareId}/briefs/${buyer.viewerId}/release`,
      {
        cookie: staff.cookie,
      },
    );
    expect(released.status).toBe(200);
    const second = await call(
      app,
      'POST',
      `/api/shares/${shareId}/briefs/${buyer.viewerId}/release`,
      {
        cookie: staff.cookie,
      },
    );
    expect(second.status).toBe(400);
    const buyerRelease = await call(
      app,
      'POST',
      `/api/shares/${shareId}/briefs/${buyer.viewerId}/release`,
      { cookie: buyer.cookie },
    );
    expect(buyerRelease.status).toBe(401);

    const outboxAfter = await env.DB.prepare(`SELECT COUNT(*) AS n FROM dev_outbox`).first<{
      n: number;
    }>();
    const notesAfter = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notifications`).first<{
      n: number;
    }>();
    expect(outboxAfter?.n).toBe(outboxBefore?.n);
    expect(notesAfter?.n).toBe(notesBefore?.n);
    const audit = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'problem.release'`,
    ).all<{ metadata: string }>();
    expect(JSON.stringify(audit.results)).not.toContain(text);

    await run(`UPDATE video_rights SET status = 'revoked' WHERE video_id = ?`, videoId);
    const blocked = await call(app, 'GET', `/api/public/s/${token}/room`, { cookie: buyer.cookie });
    expect(JSON.stringify(await blocked.json())).not.toContain(text);
  });

  it('rejects a champion brief that is only spaces', async () => {
    const { token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const saved = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: ' \n\t ' },
    });
    expect(saved.status).toBe(400);
    const body = (await saved.json()) as { error?: { message?: string } };
    expect(body.error?.message).toBe('Invalid request body');
    expect(JSON.stringify(body)).not.toContain('stored');
    const rows = await env.DB.prepare(`SELECT COUNT(*) AS n FROM champion_briefs`).first<{
      n: number;
    }>();
    expect(rows?.n).toBe(0);
  });

  it('stores a champion brief with the surrounding spaces removed', async () => {
    const { token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const text = ` ${'a'.repeat(4000)} `;
    const saved = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: text },
    });
    expect(saved.status).toBe(200);
    const row = await env.DB.prepare(`SELECT body FROM champion_briefs`).first<{ body: string }>();
    expect(row?.body).toBe('a'.repeat(4000));
  });

  it('returns 409 when a released champion brief is saved again', async () => {
    const { staff, token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const original = 'Synthetic brief kept after release';
    const draft = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: original },
    });
    expect(draft.status).toBe(200);
    const released = await call(
      app,
      'POST',
      `/api/shares/${shareId}/briefs/${buyer.viewerId}/release`,
      {
        cookie: staff.cookie,
      },
    );
    expect(released.status).toBe(200);
    const again = await call(app, 'POST', `/api/public/s/${token}/room/brief`, {
      cookie: buyer.cookie,
      json: { body: 'Synthetic brief that must not replace it' },
    });
    expect(again.status).toBe(409);
    expect(again.headers.get('cache-control')).toBe('private, no-store');
    expect(await again.json()).toEqual({
      error: { code: 'conflict', message: 'This brief has been released' },
    });
    const row = await env.DB.prepare(`SELECT status, body FROM champion_briefs`).first<{
      status: string;
      body: string;
    }>();
    expect(row).toEqual({ status: 'released', body: original });
  });

  it.each([
    ['id', { assumptionId: 'a'.repeat(ASSUMPTION_ID_MAX + 1), value: 12, unit: 'days' }],
    ['unit', { assumptionId: 'days', value: 12, unit: 'u'.repeat(ASSUMPTION_UNIT_MAX + 1) }],
    ['blank id', { assumptionId: '   ', value: 12, unit: 'days' }],
  ])('rejects an assumption %s that is past the wire maximum', async (_label, json) => {
    const { token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const saved = await call(app, 'POST', `/api/public/s/${token}/room/assumptions`, {
      cookie: buyer.cookie,
      json,
    });
    expect(saved.status).toBe(400);
    const body = (await saved.json()) as { error?: { message?: string } };
    expect(body.error?.message).toBe('Invalid request body');
    const echoed = JSON.stringify(body);
    expect(echoed).not.toContain('a'.repeat(40));
    expect(echoed).not.toContain('u'.repeat(40));
    const rows = await env.DB.prepare(`SELECT COUNT(*) AS n FROM assumption_entries`).first<{
      n: number;
    }>();
    expect(rows?.n).toBe(0);
  });

  it('rejects a non-finite assumption value on the wire', async () => {
    const { token, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const saved = await app.request(`${ORIGIN}/api/public/s/${token}/room/assumptions`, {
      method: 'POST',
      headers: {
        ...csrfHeaders,
        'Content-Type': 'application/json',
        Cookie: buyer.cookie,
      },
      body: '{"assumptionId":"days","value":1e309,"unit":"days"}',
    });
    expect(saved.status).toBe(400);
    const body = (await saved.json()) as { error?: { message?: string } };
    expect(body.error?.message).toBe('Invalid request body');
    const rows = await env.DB.prepare(`SELECT COUNT(*) AS n FROM assumption_entries`).first<{
      n: number;
    }>();
    expect(rows?.n).toBe(0);
  });
});

describe('mark a story synthetic', () => {
  it('sets the flag on the server for the owner or a video writer and ignores a client boolean', async () => {
    const { staff, shareId } = await seedShare();
    const videoId = await seedVideo(0, 'cleared');
    await run(
      `INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 0)`,
      shareId,
      videoId,
    );

    const refused = await call(app, 'POST', `/api/shares/${shareId}/videos/${videoId}/synthetic`, {
      cookie: staff.cookie,
      json: { synthetic: false },
    });
    expect(refused.status).toBe(404);

    await run(`UPDATE videos SET owner_user_id = ? WHERE id = ?`, staff.user.id, videoId);
    const marked = await call(app, 'POST', `/api/shares/${shareId}/videos/${videoId}/synthetic`, {
      cookie: staff.cookie,
      json: { synthetic: false },
    });
    expect(marked.status).toBe(404);
    const row = await env.DB.prepare(`SELECT synthetic FROM videos WHERE id = ?`)
      .bind(videoId)
      .first<{ synthetic: number }>();
    expect(row?.synthetic).toBe(0);
    const audit = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'problem.synthetic'`,
    ).all<{ metadata: string }>();
    expect(audit.results).toEqual([]);

    const stranger = await seedVideo(0, 'cleared');
    const absent = await call(app, 'POST', `/api/shares/${shareId}/videos/${stranger}/synthetic`, {
      cookie: staff.cookie,
      json: {},
    });
    expect(absent.status).toBe(404);

    const admin = await signedIn(deps, 'admin');
    const ownedByNoOne = await seedVideo(0, 'cleared');
    await run(
      `INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 1)`,
      shareId,
      ownedByNoOne,
    );
    const byWriter = await call(
      app,
      'POST',
      `/api/shares/${shareId}/videos/${ownedByNoOne}/synthetic`,
      { cookie: admin.cookie, json: { synthetic: false } },
    );
    expect(byWriter.status).toBe(404);
    const written = await env.DB.prepare(`SELECT synthetic FROM videos WHERE id = ?`)
      .bind(ownedByNoOne)
      .first<{ synthetic: number }>();
    expect(written?.synthetic).toBe(0);
  });

  it('refuses a story a buyer has seen, watched, or shared elsewhere', async () => {
    const email = 'buyer@example.test';

    const withViewer = await seedShare();
    const seen = await seedVideo(0, 'cleared');
    await run(`UPDATE videos SET owner_user_id = ? WHERE id = ?`, withViewer.staff.user.id, seen);
    await run(
      `INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 0)`,
      withViewer.shareId,
      seen,
    );
    await viewerCookie(withViewer.shareId, email);
    const seenResponse = await call(
      app,
      'POST',
      `/api/shares/${withViewer.shareId}/videos/${seen}/synthetic`,
      { cookie: withViewer.staff.cookie, json: {} },
    );
    const seenBody = JSON.stringify(await seenResponse.json());
    expect(seenResponse.status).toBe(404);
    expect(seenBody).not.toContain(email);
    expect(seenBody).not.toMatch(/viewer|watch|event/i);
    expect(
      (
        await env.DB.prepare(`SELECT synthetic FROM videos WHERE id = ?`)
          .bind(seen)
          .first<{ synthetic: number }>()
      )?.synthetic,
    ).toBe(0);

    const withWatch = await seedShare();
    const watched = await seedVideo(0, 'cleared');
    await run(`UPDATE videos SET owner_user_id = ? WHERE id = ?`, withWatch.staff.user.id, watched);
    await run(
      `INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 0)`,
      withWatch.shareId,
      watched,
    );
    const otherShare = newId(NOW + 2);
    await run(
      `INSERT INTO shares (id, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)`,
      otherShare,
      `hash-${otherShare}`,
      withWatch.staff.user.id,
      NOW,
    );
    const outsider = newId(NOW + 3);
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES (?, ?, 'other@example.test', 'example.test', 'invited', ?, ?)`,
      outsider,
      otherShare,
      NOW,
      NOW,
    );
    await run(
      `INSERT INTO view_events (id, share_id, viewer_id, video_id, type, position_ms, watched_ms, created_at) VALUES (?, ?, ?, ?, 'play', 0, 0, ?)`,
      newId(NOW + 4),
      otherShare,
      outsider,
      watched,
      NOW,
    );
    const watchedResponse = await call(
      app,
      'POST',
      `/api/shares/${withWatch.shareId}/videos/${watched}/synthetic`,
      { cookie: withWatch.staff.cookie, json: {} },
    );
    expect(watchedResponse.status).toBe(404);
    expect(JSON.stringify(await watchedResponse.json())).not.toContain('play');
    expect(
      (
        await env.DB.prepare(`SELECT synthetic FROM videos WHERE id = ?`)
          .bind(watched)
          .first<{ synthetic: number }>()
      )?.synthetic,
    ).toBe(0);

    const withSecond = await seedShare();
    const shared = await seedVideo(0, 'cleared');
    await run(`UPDATE videos SET owner_user_id = ? WHERE id = ?`, withSecond.staff.user.id, shared);
    await run(
      `INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 0)`,
      withSecond.shareId,
      shared,
    );
    const second = newId(NOW + 5);
    await run(
      `INSERT INTO shares (id, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)`,
      second,
      `hash-${second}`,
      withSecond.staff.user.id,
      NOW,
    );
    await run(
      `INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 0)`,
      second,
      shared,
    );
    const sharedResponse = await call(
      app,
      'POST',
      `/api/shares/${withSecond.shareId}/videos/${shared}/synthetic`,
      { cookie: withSecond.staff.cookie, json: {} },
    );
    expect(sharedResponse.status).toBe(404);
    expect(
      (
        await env.DB.prepare(`SELECT synthetic FROM videos WHERE id = ?`)
          .bind(shared)
          .first<{ synthetic: number }>()
      )?.synthetic,
    ).toBe(0);
  });

  it('does not keep an approval, a proof, or a released brief when the audit row cannot be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { staff, shareId } = await seedShare();
    const buyer = await viewerCookie(shareId);
    const videoId = await seedVideo(1, 'cleared');
    await place(shareId, videoId);
    const count = async (table: string) =>
      (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
    const breakAudit = async () => {
      await env.DB.prepare('DROP TRIGGER IF EXISTS broken_audit').run();
      await env.DB.prepare(
        `CREATE TRIGGER broken_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'audit'); END`,
      ).run();
    };
    const repairAudit = () => env.DB.prepare('DROP TRIGGER IF EXISTS broken_audit').run();

    await breakAudit();
    try {
      const approved = await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
        cookie: staff.cookie,
        json: templateBody,
      });
      expect(approved.status).toBe(500);
      expect(await count('problem_templates')).toBe(0);
    } finally {
      await repairAudit();
    }

    expect(
      (
        await call(app, 'POST', `/api/shares/${shareId}/problem-template`, {
          cookie: staff.cookie,
          json: templateBody,
        })
      ).status,
    ).toBe(200);

    await breakAudit();
    try {
      const bound = await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
        cookie: staff.cookie,
        json: { videoId },
      });
      expect(bound.status).toBe(500);
      expect(await count('proof_bindings')).toBe(0);
    } finally {
      await repairAudit();
    }
    expect(
      (
        await call(app, 'POST', `/api/shares/${shareId}/problem-proof`, {
          cookie: staff.cookie,
          json: { videoId },
        })
      ).status,
    ).toBe(200);

    await run(
      `INSERT INTO champion_briefs (id, share_id, viewer_id, status, body, first_stored_at) VALUES (?, ?, ?, 'draft', 'synthetic brief', ?)`,
      newId(NOW),
      shareId,
      buyer.viewerId,
      NOW,
    );
    await breakAudit();
    try {
      const released = await call(
        app,
        'POST',
        `/api/shares/${shareId}/briefs/${buyer.viewerId}/release`,
        { cookie: staff.cookie },
      );
      expect(released.status).toBe(500);
      const row = await env.DB.prepare(`SELECT status FROM champion_briefs`).first<{
        status: string;
      }>();
      expect(row?.status).toBe('draft');
    } finally {
      await repairAudit();
    }
    expect(
      (
        await call(app, 'POST', `/api/shares/${shareId}/briefs/${buyer.viewerId}/release`, {
          cookie: staff.cookie,
        })
      ).status,
    ).toBe(200);
    expect(await count('audit_log')).toBeGreaterThan(0);
  });
});
