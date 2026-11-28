import { describe, expect, it } from 'vitest';
import { ProblemTemplateBody } from './schemas/rooms.js';
import { rightsVerdict, type RightsFacts } from './rooms.js';
import { assembleRoom, type RoomProof, type RoomTemplate } from './problem-room.js';

const NOW = 1_800_000_000_000;

const cleared: RightsFacts = {
  status: 'cleared',
  audience: 'external',
  channels: ['link'],
  expiresAt: null,
  reviewDueAt: null,
};

function proof(status: RightsFacts['status'], extra: Partial<RightsFacts> = {}): RoomProof {
  const facts: RightsFacts = { ...cleared, status, ...extra };
  return {
    videoId: 'story-1',
    synthetic: true,
    caveats: 'Figures are illustrative',
    verdict: rightsVerdict(facts, 'enforce', NOW),
  };
}

const template: RoomTemplate = {
  name: 'Invoice delay',
  statement: 'Invoices wait on a missing match.',
  synthetic: true,
  status: 'approved',
  assumptions: [{ id: 'a1', name: 'Days', unit: 'days', min: 0, max: 90 }],
};

describe('assembleRoom', () => {
  it('is unavailable without a template', () => {
    expect(assembleRoom(null, null).available).toBe(false);
  });

  it('refuses a proof that is not cleared for a link', () => {
    for (const status of ['illustrative', 'unreviewed', 'revoked'] as const) {
      expect(assembleRoom(template, proof(status)).available).toBe(false);
    }
    expect(assembleRoom(template, proof('cleared', { expiresAt: NOW })).available).toBe(false);
    expect(assembleRoom(template, proof('cleared', { reviewDueAt: NOW })).available).toBe(false);
    expect(assembleRoom(template, proof('cleared', { audience: 'internal' })).available).toBe(
      false,
    );
    expect(assembleRoom(template, proof('cleared', { channels: ['email'] })).available).toBe(false);
  });

  it('shows a cleared synthetic proof and its caveats, and hides it when rights later block', () => {
    const open = assembleRoom(template, proof('cleared'));
    expect(open.available).toBe(true);
    if (open.available) {
      expect(open.statement).toBe(template.statement);
      expect(open.caveats).toBe('Figures are illustrative');
    }
    const later = assembleRoom(template, proof('revoked'));
    expect(later.available).toBe(false);
    expect(later.evidence).toBe(false);
  });
});

describe('problem template range', () => {
  const body = {
    name: 'Review',
    statement: 'How many days the review takes.',
    assumptions: [{ id: 'days', name: 'Days', unit: 'days', min: 0, max: 90 }],
  };

  it('rejects a minimum that sits above the maximum', () => {
    expect(
      ProblemTemplateBody.safeParse({
        ...body,
        assumptions: [{ id: 'days', name: 'Days', unit: 'days', min: 90, max: 0 }],
      }).success,
    ).toBe(false);
    expect(ProblemTemplateBody.safeParse(body).success).toBe(true);
  });
});
