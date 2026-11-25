import { env } from 'cloudflare:test';
import { BID_SEND_CONFIRM_TTL_MS, ROLE_IDS, bidDocumentHash } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';
import { knowledgeForm } from './knowledge-helpers.js';

const FUTURE = 1_900_000_000_000;
const RFP = `Buyer: TEST Harbour
Need: A warehouse delivery plan for TEST Harbour
Scope: One region
`;
const CONTEXT = 'Context: TEST value';

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM bid_send_confirmations'),
    env.DB.prepare('DELETE FROM bid_shares'),
    env.DB.prepare('DELETE FROM bid_fields'),
    env.DB.prepare('DELETE FROM bids'),
    env.DB.prepare('DELETE FROM company_fact_revisions'),
    env.DB.prepare('DELETE FROM company_facts'),
    env.DB.prepare('DELETE FROM audit_log'),
    env.DB.prepare('DROP TRIGGER IF EXISTS fail_bid_send'),
    env.DB.prepare('DELETE FROM rate_limits'),
  ]);
});

function mailer(sent: { to: string; subject: string; text: string; html: string }[], failAt = 0) {
  return {
    async send(msg: { to: string; subject: string; text: string; html: string }) {
      if (!msg.to.endsWith('.invalid'))
        throw new Error('refusing a recipient that is not .invalid');
      sent.push(msg);
      if (failAt > 0 && sent.length === failAt) throw new Error('down');
    },
  };
}

async function readyBid(
  app: ReturnType<typeof testApp>,
  cookie: string,
): Promise<{ id: string; text: string; hash: string }> {
  for (const subject of ['legal_name', 'overview', 'certification'] as const) {
    const value = subject === 'legal_name' ? 'TEST Mantu Group' : `TEST ${subject}`;
    const source =
      subject === 'legal_name'
        ? 'The legal name is TEST Mantu Group. INTERNAL-NOTE stays in the register.'
        : `Source for ${value}.`;
    const created = await call(app, 'POST', '/api/bids/facts', {
      cookie,
      json: {
        company: 'mantu',
        kind: 'fact',
        subject,
        value,
        source,
        ownerSection: 'bid.qualify',
        reviewDueAt: FUTURE,
      },
    });
    expect(created.status).toBe(201);
    const factId = ((await created.json()) as { fact: { id: string } }).fact.id;
    expect((await call(app, 'POST', `/api/bids/facts/${factId}/verify`, { cookie })).status).toBe(
      200,
    );
  }
  const created = await app.request(`${ORIGIN}/api/bids`, {
    method: 'POST',
    headers: { ...csrfHeaders, Cookie: cookie },
    body: knowledgeForm(new TextEncoder().encode(RFP), 'rfp.txt', {
      title: 'TEST send bid',
      company: 'mantu',
      context: CONTEXT,
    }),
  });
  expect(created.status).toBe(201);
  const draft = (await created.json()) as {
    bid: { id: string };
    fields: { id: string; status: string; value: string; label: string }[];
  };
  const start = CONTEXT.indexOf('TEST value');
  for (const field of draft.fields) {
    if (field.status === 'filled') continue;
    const validated = await call(
      app,
      'POST',
      `/api/bids/${draft.bid.id}/fields/${field.id}/validate`,
      {
        cookie,
        json: {
          value: 'TEST value',
          citation: { type: 'context', start, end: start + 'TEST value'.length },
        },
      },
    );
    expect(validated.status, field.id).toBe(200);
  }
  const loaded = (await (
    await call(app, 'GET', `/api/bids/${draft.bid.id}`, { cookie })
  ).json()) as { fields: { label: string; value: string; status: string }[] };
  expect(loaded.fields.every((field) => field.status === 'filled')).toBe(true);
  const text = [
    'TEST send bid',
    'Mantu',
    ...loaded.fields.flatMap((field) => [field.label, field.value]),
  ].join('\n\n');
  // The server owns the exact bytes. The hash check below uses the preview once the route exists.
  return { id: draft.bid.id, text, hash: await bidDocumentHash(text) };
}

describe('bid send', () => {
  it('does not send while a field is open, without confirmation, or for someone without bid', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: knowledgeForm(new TextEncoder().encode(RFP), 'rfp.txt', {
        title: 'TEST open bid',
        company: 'mantu',
        context: CONTEXT,
      }),
    });
    const id = ((await created.json()) as { bid: { id: string } }).bid.id;
    const open = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'], documentHash: 'x', confirm: true },
    });
    expect(open.status).toBe(409);
    expect(sent).toHaveLength(0);
    expect(
      (await call(app, 'POST', `/api/bids/${id}/send`, { cookie: member.cookie })).status,
    ).toBe(404);
  });

  it('sends the reviewed document once to a .invalid address and audits the domain', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    const preview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['  Buyer@TEST.invalid '] },
    });
    expect(preview.status).toBe(200);
    expect(sent).toHaveLength(0);
    const body = (await preview.json()) as {
      confirmation: string;
      recipients: string[];
      text: string;
      documentHash: string;
      subject: string;
    };
    expect(typeof body.confirmation).toBe('string');
    expect(body.recipients).toEqual(['buyer@test.invalid']);
    expect(body.text).not.toContain('INTERNAL-NOTE');
    expect(body.text).toContain('TEST Harbour');
    expect(body.text).toContain('TEST value');
    const skipped = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { recipients: body.recipients, confirmation: 'stale' },
    });
    expect(skipped.status).toBe(409);
    expect(sent).toHaveLength(0);
    const sentRes = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { recipients: body.recipients, confirmation: body.confirmation },
    });
    expect(sentRes.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('buyer@test.invalid');
    expect(sent[0]?.text).toBe(body.text);
    expect(sent[0]?.subject).toBe(body.subject);
    expect(sent[0]?.html).not.toContain('<script>');
    const row = await env.DB.prepare(
      `SELECT actor_id, created_at, metadata FROM audit_log WHERE action = 'bid.send' AND target_id = ?`,
    )
      .bind(id)
      .first<{ actor_id: string; created_at: number; metadata: string }>();
    expect(row?.actor_id).toBe(admin.user.id);
    expect(row?.created_at).toBe(deps.clock.now());
    const metadata = JSON.parse(row?.metadata ?? '{}') as {
      domain?: string;
      documentHash?: string;
    };
    expect(metadata.domain).toBe('test.invalid');
    expect(metadata.documentHash).toBe(body.documentHash);
    expect(row?.metadata ?? '').not.toContain('buyer@');
    expect(await bidDocumentHash(body.text)).toBe(body.documentHash);
  });

  it('does not retry a failed send and stops the rest of the list', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent, 2) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    const preview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['one@test.invalid', 'two@test.invalid'] },
    });
    const body = (await preview.json()) as { confirmation: string; recipients: string[] };
    const result = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { recipients: body.recipients, confirmation: body.confirmation },
    });
    expect(result.status).toBe(503);
    expect(sent.map((item) => item.to)).toEqual(['one@test.invalid', 'two@test.invalid']);
    const rows = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'bid.send' AND target_id = ? ORDER BY id`,
    )
      .bind(id)
      .all<{ metadata: string }>();
    expect(rows.results.map((row) => JSON.parse(row.metadata).outcome).sort()).toEqual([
      'failed',
      'sent',
    ]);
  });

  it('refuses the 11th message and does not send it', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    for (let n = 0; n < 10; n += 1) {
      const reviewed = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
        cookie: admin.cookie,
        json: { recipients: ['buyer@test.invalid'] },
      });
      const ticket = (await reviewed.json()) as { confirmation: string; recipients: string[] };
      const res = await call(app, 'POST', `/api/bids/${id}/send`, {
        cookie: admin.cookie,
        json: { recipients: ticket.recipients, confirmation: ticket.confirmation },
      });
      expect(res.status, String(n)).toBe(200);
    }
    const blockedReview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const blockedTicket = (await blockedReview.json()) as {
      confirmation: string;
      recipients: string[];
    };
    const blocked = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { recipients: blockedTicket.recipients, confirmation: blockedTicket.confirmation },
    });
    expect(blocked.status).toBe(429);
    expect(sent).toHaveLength(10);
  });

  it('second send with the same confirmation is refused', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    const preview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const body = (await preview.json()) as { confirmation?: string; recipients: string[] };
    expect(typeof body.confirmation).toBe('string');
    const first = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: body.confirmation, recipients: body.recipients },
    });
    expect(first.status).toBe(200);
    const second = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: body.confirmation, recipients: body.recipients },
    });
    expect(second.status).toBe(409);
    expect(sent).toHaveLength(1);
  });

  it('does not send when the bid.send audit insert fails', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    const preview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const body = (await preview.json()) as {
      confirmation?: string;
      recipients: string[];
      documentHash: string;
    };
    await env.DB.exec(
      `CREATE TRIGGER fail_bid_send BEFORE INSERT ON audit_log WHEN NEW.action = 'bid.send' BEGIN SELECT RAISE(ABORT, 'audit down'); END`,
    );
    const result = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: {
        confirmation: body.confirmation ?? body.documentHash,
        recipients: body.recipients,
        documentHash: body.documentHash,
        confirm: true,
      },
    });
    expect(result.status).toBe(503);
    expect(sent).toHaveLength(0);
  });

  it('refuses an expired confirmation, another user, a different list, and a changed document', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    let now = 1_700_000_000_000;
    const deps = testDeps({ clock: { now: () => now }, mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);

    const otherList = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const listed = (await otherList.json()) as { confirmation: string };
    const changedList = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: listed.confirmation, recipients: ['other@test.invalid'] },
    });
    expect(changedList.status).toBe(409);

    const reviewer = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(reviewer.user.id).run();
    await env.DB.prepare(
      'INSERT INTO user_roles (user_id, role_id, granted_by, granted_at) VALUES (?, ?, NULL, ?)',
    )
      .bind(reviewer.user.id, ROLE_IDS.reviewer, now)
      .run();
    const otherUser = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: reviewer.cookie,
      json: { confirmation: listed.confirmation, recipients: ['buyer@test.invalid'] },
    });
    expect(otherUser.status).toBe(409);

    now += BID_SEND_CONFIRM_TTL_MS + 1;
    const expired = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: listed.confirmation, recipients: ['buyer@test.invalid'] },
    });
    expect(expired.status).toBe(409);

    const fresh = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const ticket = (await fresh.json()) as { confirmation: string };
    await env.DB.prepare(`UPDATE bid_fields SET value = 'TEST other' WHERE bid_id = ?`)
      .bind(id)
      .run();
    const changedDoc = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: ticket.confirmation, recipients: ['buyer@test.invalid'] },
    });
    expect(changedDoc.status).toBe(409);
    expect(sent).toHaveLength(0);
  });

  it('a preview does not store the recipient address', async () => {
    const deps = testDeps({ mailer: mailer([]) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    const preview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid', 'other@test.invalid'] },
    });
    expect(preview.status).toBe(200);
    const stored = JSON.stringify(
      (await env.DB.prepare('SELECT * FROM bid_send_confirmations').all()).results,
    );
    expect(stored).not.toContain('buyer@test.invalid');
    expect(stored).not.toContain('other@test.invalid');
    expect(stored).not.toContain('buyer');
  });

  it('a used confirmation is deleted and an expired one is removed on the next write', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    let now = 1_700_000_000_000;
    const deps = testDeps({ clock: { now: () => now }, mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    const preview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const body = (await preview.json()) as { confirmation: string; recipients: string[] };
    const sentOk = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: body.confirmation, recipients: body.recipients },
    });
    expect(sentOk.status).toBe(200);
    const left = await env.DB.prepare('SELECT id FROM bid_send_confirmations WHERE id = ?')
      .bind(body.confirmation)
      .all();
    expect(left.results).toEqual([]);

    const aged = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const oldId = ((await aged.json()) as { confirmation: string }).confirmation;
    now += BID_SEND_CONFIRM_TTL_MS + 1;
    await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['other@test.invalid'] },
    });
    const gone = await env.DB.prepare('SELECT id FROM bid_send_confirmations WHERE id = ?')
      .bind(oldId)
      .all();
    expect(gone.results).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it('a confirmation from one bid is refused on another', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const first = await readyBid(app, admin.cookie);
    const second = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: knowledgeForm(new TextEncoder().encode(RFP), 'rfp.txt', {
        title: 'TEST other bid',
        company: 'mantu',
        context: CONTEXT,
      }),
    });
    expect(second.status).toBe(201);
    const otherDraft = (await second.json()) as {
      bid: { id: string };
      fields: { id: string; status: string }[];
    };
    const otherId = otherDraft.bid.id;
    const start = CONTEXT.indexOf('TEST value');
    for (const field of otherDraft.fields) {
      if (field.status === 'filled') continue;
      const validated = await call(
        app,
        'POST',
        `/api/bids/${otherId}/fields/${field.id}/validate`,
        {
          cookie: admin.cookie,
          json: {
            value: 'TEST value',
            citation: { type: 'context', start, end: start + 'TEST value'.length },
          },
        },
      );
      expect(validated.status, field.id).toBe(200);
    }
    const preview = await call(app, 'POST', `/api/bids/${first.id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const body = (await preview.json()) as { confirmation: string; recipients: string[] };
    const crossed = await call(app, 'POST', `/api/bids/${otherId}/send`, {
      cookie: admin.cookie,
      json: { confirmation: body.confirmation, recipients: body.recipients },
    });
    expect(crossed.status).toBe(409);
    expect(((await crossed.json()) as { error: { message: string } }).error.message).toBe(
      'That confirmation was not accepted',
    );
    expect(sent).toHaveLength(0);
  });

  it('a rejected confirmation does not spend the send limit', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    const preview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const body = (await preview.json()) as { confirmation: string; recipients: string[] };
    const ok = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: body.confirmation, recipients: body.recipients },
    });
    expect(ok.status).toBe(200);
    for (let n = 0; n < 9; n += 1) {
      const refused = await call(app, 'POST', `/api/bids/${id}/send`, {
        cookie: admin.cookie,
        json: { confirmation: body.confirmation, recipients: body.recipients },
      });
      expect(refused.status).toBe(409);
    }
    const again = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const next = (await again.json()) as { confirmation: string; recipients: string[] };
    const second = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: next.confirmation, recipients: next.recipients },
    });
    expect(second.status).toBe(200);
    expect(sent).toHaveLength(2);
  });

  it('pins the confirmation window at exactly 15 minutes', () => {
    expect(BID_SEND_CONFIRM_TTL_MS).toBe(15 * 60 * 1000);
  });

  it('refuses a confirmation at the exact expiry instant', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    let now = 1_700_000_000_000;
    const deps = testDeps({ clock: { now: () => now }, mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { id } = await readyBid(app, admin.cookie);
    const preview = await call(app, 'POST', `/api/bids/${id}/send/preview`, {
      cookie: admin.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const body = (await preview.json()) as { confirmation: string; recipients: string[] };
    now += 15 * 60 * 1000;
    const expired = await call(app, 'POST', `/api/bids/${id}/send`, {
      cookie: admin.cookie,
      json: { confirmation: body.confirmation, recipients: body.recipients },
    });
    expect(expired.status).toBe(409);
    expect(sent).toHaveLength(0);
  });

  it('refuses a reviewer without the owner sections when the confirmation is for another bid', async () => {
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const deps = testDeps({ mailer: mailer(sent) });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const first = await readyBid(app, admin.cookie);
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: knowledgeForm(new TextEncoder().encode(RFP), 'rfp.txt', {
        title: 'TEST send bid',
        company: 'mantu',
        context: CONTEXT,
      }),
    });
    expect(created.status).toBe(201);
    const other = (await created.json()) as {
      bid: { id: string };
      fields: { id: string; status: string }[];
    };
    const start = CONTEXT.indexOf('TEST value');
    for (const field of other.fields) {
      if (field.status === 'filled') continue;
      const validated = await call(
        app,
        'POST',
        `/api/bids/${other.bid.id}/fields/${field.id}/validate`,
        {
          cookie: admin.cookie,
          json: {
            value: 'TEST value',
            citation: { type: 'context', start, end: start + 'TEST value'.length },
          },
        },
      );
      expect(validated.status, field.id).toBe(200);
    }
    const reviewer = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(reviewer.user.id).run();
    await env.DB.prepare(
      'INSERT INTO user_roles (user_id, role_id, granted_by, granted_at) VALUES (?, ?, NULL, ?)',
    )
      .bind(reviewer.user.id, ROLE_IDS.reviewer, 1)
      .run();
    const preview = await call(app, 'POST', `/api/bids/${first.id}/send/preview`, {
      cookie: reviewer.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    expect(preview.status).toBe(200);
    const body = (await preview.json()) as {
      confirmation: string;
      recipients: string[];
      documentHash: string;
    };
    const otherPreview = await call(app, 'POST', `/api/bids/${other.bid.id}/send/preview`, {
      cookie: reviewer.cookie,
      json: { recipients: ['buyer@test.invalid'] },
    });
    const otherBody = (await otherPreview.json()) as { documentHash: string };
    expect(otherBody.documentHash).toBe(body.documentHash);
    const crossed = await call(app, 'POST', `/api/bids/${other.bid.id}/send`, {
      cookie: reviewer.cookie,
      json: { confirmation: body.confirmation, recipients: body.recipients },
    });
    expect(crossed.status).toBe(409);
    expect(sent).toHaveLength(0);
  });
});
