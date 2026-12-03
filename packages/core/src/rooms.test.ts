import { describe, expect, it } from 'vitest';
import {
  analyticsAllowed,
  CONSENT_POLICY_VERSION,
  refusalErasesStoredEvents,
  currentConsent,
  domainLockAllows,
  meetingBrief,
  meetingBriefText,
  calendarDateText,
  resolveRightsGate,
  rightsVerdict,
  type BriefQuestion,
  type RightsFacts,
} from './rooms.js';
import {
  DomainLockSchema,
  PutRoomSettingsBody,
  PutVideoRightsBody,
  ViewerConsentBody,
} from './schemas/rooms.js';

const NOW = 1_700_000_000_000;
const facts = (f: Partial<RightsFacts> = {}): RightsFacts => ({
  status: 'cleared',
  audience: 'external',
  channels: [],
  expiresAt: null,
  reviewDueAt: null,
  ...f,
});

describe('rightsVerdict', () => {
  it('treats a missing record as unreviewed: allowed with the gate off, blocked when enforced', () => {
    expect(rightsVerdict(null, 'off', NOW)).toEqual({
      status: 'unreviewed',
      block: null,
      illustrative: false,
    });
    expect(rightsVerdict(null, 'enforce', NOW).block).toBe('unreviewed');
  });

  it('blocks explicit negative facts whatever the gate', () => {
    for (const gate of ['off', 'enforce'] as const) {
      expect(rightsVerdict(facts({ status: 'revoked' }), gate, NOW).block).toBe('revoked');
      expect(rightsVerdict(facts({ expiresAt: NOW }), gate, NOW).block).toBe('expired');
      expect(rightsVerdict(facts({ reviewDueAt: NOW - 1 }), gate, NOW).block).toBe('stale');
      expect(rightsVerdict(facts({ audience: 'internal' }), gate, NOW).block).toBe('internal_only');
      expect(
        rightsVerdict(facts({ audience: 'named_client', channels: ['link'] }), gate, NOW).block,
      ).toBe('named_client_only');
      expect(rightsVerdict(facts({ channels: ['meeting'] }), gate, NOW).block).toBe(
        'channel_not_permitted',
      );
    }
  });

  it('lets cleared and illustrative stories through, labelling the illustration', () => {
    expect(
      rightsVerdict(facts({ expiresAt: NOW + 1, channels: ['link'] }), 'enforce', NOW),
    ).toEqual({ status: 'cleared', block: null, illustrative: false });
    expect(
      rightsVerdict(facts({ status: 'illustrative', audience: null }), 'enforce', NOW),
    ).toEqual({ status: 'illustrative', block: null, illustrative: true });
  });

  it('reads a stored gate in any case, defaults to off when never set, and fails closed on anything else', () => {
    expect(resolveRightsGate(undefined)).toBe('off');
    for (const v of ['enforce', 'ENFORCE', ' Enforce\n'])
      expect(resolveRightsGate(v)).toBe('enforce');
    for (const v of ['off', 'OFF', ' Off ']) expect(resolveRightsGate(v)).toBe('off');
    for (const v of [
      '',
      'strict',
      'disabled',
      'of f',
      null,
      0,
      1,
      true,
      false,
      ['off'],
      { gate: 'off' },
    ])
      expect(resolveRightsGate(v), JSON.stringify(v)).toBe('enforce');
  });
});

describe('PutRoomSettingsBody', () => {
  const body = (rightsGate: unknown) => ({ rightsGate });

  it('accepts a gate in any case and stores it normalized', () => {
    expect(PutRoomSettingsBody.parse(body(' ENFORCE ')).rightsGate).toBe('enforce');
    expect(PutRoomSettingsBody.parse(body('Off')).rightsGate).toBe('off');
  });

  it('rejects an unknown gate instead of guessing', () => {
    for (const v of ['', 'strict', 'of f', null, 1, true, undefined])
      expect(PutRoomSettingsBody.safeParse(body(v)).success, JSON.stringify(v)).toBe(false);
  });

  it('has no consent mode: a legacy field is dropped, never stored', () => {
    expect(
      PutRoomSettingsBody.parse({ rightsGate: 'off', viewerAnalyticsConsent: 'not_required' }),
    ).toEqual({ rightsGate: 'off' });
  });
});

describe('domainLockAllows', () => {
  it('lets anyone in without a lock', () => {
    expect(domainLockAllows(null, 'a@anywhere.test', false)).toBe(true);
    expect(domainLockAllows([], 'a@anywhere.test', false)).toBe(true);
  });

  it('matches exact domains only, with invited addresses as individual exceptions', () => {
    const lock = ['buyer.example'];
    expect(domainLockAllows(lock, 'Ana@Buyer.Example', false)).toBe(true);
    expect(domainLockAllows(lock, 'ana@eu.buyer.example', false)).toBe(false);
    expect(domainLockAllows(lock, 'ana@buyer.example.evil.test', false)).toBe(false);
    expect(domainLockAllows(lock, 'advisor@partner.example', false)).toBe(false);
    expect(domainLockAllows(lock, 'advisor@partner.example', true)).toBe(true);
  });

  it('rejects wildcards, addresses and URLs instead of guessing a domain', () => {
    expect(DomainLockSchema.parse([' Buyer.Example ', 'buyer.example'])).toEqual(['buyer.example']);
    for (const bad of ['*.buyer.example', '@buyer.example', 'https://buyer.example', 'buyer']) {
      expect(DomainLockSchema.safeParse([bad]).success).toBe(false);
    }
  });

  it('counts a repeated domain once against the cap', () => {
    const repeated = Array.from({ length: 21 }, () => ' Buyer.Example ');
    expect(DomainLockSchema.parse(repeated)).toEqual(['buyer.example']);
    const many = Array.from({ length: 21 }, (_, index) => `c${index}.example`);
    expect(DomainLockSchema.safeParse(many).success).toBe(false);
  });
});

describe('consent', () => {
  const accepted = { analytics: true, policyVersion: CONSENT_POLICY_VERSION };
  it('records optional analytics only after Allow under the current policy', () => {
    expect(analyticsAllowed(accepted)).toBe(true);
  });

  it('erases stored watch events when the viewer refuses', () => {
    expect(refusalErasesStoredEvents()).toBe(true);
  });

  it('records nothing optional without a choice, after Decline, or on an older policy', () => {
    expect(analyticsAllowed(null)).toBe(false);
    expect(analyticsAllowed({ ...accepted, analytics: false })).toBe(false);
    expect(analyticsAllowed({ ...accepted, policyVersion: 'older' })).toBe(false);
  });

  it('reports unknown as null, not as a refusal', () => {
    expect(currentConsent(null)).toBeNull();
    expect(currentConsent({ ...accepted, policyVersion: 'older' })).toBeNull();
    expect(currentConsent({ ...accepted, analytics: false })).toBe(false);
  });

  it('only accepts a choice for the current policy version', () => {
    expect(ViewerConsentBody.safeParse({ analytics: true, policyVersion: 'older' }).success).toBe(
      false,
    );
  });
});

describe('PutVideoRightsBody', () => {
  const base = {
    status: 'cleared',
    audience: 'external',
    channels: ['link', 'link'],
    evidenceSource: 'Signed client release (synthetic)',
    evidenceDate: '2023-11-14',
    caveats: '',
    approvedVersionId: null,
    reviewDueAt: null,
    expiresAt: null,
    ownerRole: 'Proof librarian',
  };
  it('normalises channels and blank text', () => {
    const parsed = PutVideoRightsBody.parse(base);
    expect(parsed.channels).toEqual(['link']);
    expect(parsed.caveats).toBeNull();
  });

  it('drops bidi marks from caveats shown on a screening', () => {
    const parsed = PutVideoRightsBody.parse({
      ...base,
      caveats: 'Figures\u202e are illustrative',
    });
    expect(parsed.caveats).toBe('Figures are illustrative');
    expect(PutVideoRightsBody.parse({ ...base, caveats: null }).caveats).toBeNull();
  });

  it('drops bidi marks from the permission source', () => {
    const parsed = PutVideoRightsBody.parse({
      ...base,
      evidenceSource: 'Signed\u202e release',
    });
    expect(parsed.evidenceSource).toBe('Signed release');
  });

  it('refuses a cleared story without its permission source or audience', () => {
    expect(PutVideoRightsBody.safeParse({ ...base, evidenceSource: ' ' }).success).toBe(false);
    expect(PutVideoRightsBody.safeParse({ ...base, audience: null }).success).toBe(false);
    expect(
      PutVideoRightsBody.safeParse({ ...base, status: 'unreviewed', evidenceSource: null }).success,
    ).toBe(true);
  });

  it('stores a calendar date as the end of that UTC day', () => {
    const parsed = PutVideoRightsBody.parse({
      ...base,
      evidenceDate: '2026-11-12',
      reviewDueAt: '2026-11-13',
      expiresAt: '2026-11-12',
    });
    expect(parsed.evidenceDate).toBe(Date.parse('2026-11-12T23:59:59.000Z'));
    expect(parsed.reviewDueAt).toBe(Date.parse('2026-11-13T23:59:59.000Z'));
    expect(parsed.expiresAt).toBe(Date.parse('2026-11-12T23:59:59.000Z'));
    expect(calendarDateText(parsed.evidenceDate!)).toBe('2026-11-12');
    expect(calendarDateText(Date.parse('2026-11-12T22:59:59.000Z'))).toBe('2026-11-12');
    expect(PutVideoRightsBody.safeParse({ ...base, evidenceDate: '2026-02-31' }).success).toBe(
      false,
    );
    expect(PutVideoRightsBody.safeParse({ ...base, expiresAt: '12/11/2026' }).success).toBe(false);
  });
});

describe('meetingBrief', () => {
  const q = (id: string, status: BriefQuestion['status'], createdAt: number): BriefQuestion => ({
    id,
    askedBy: `${id}@buyer.example`,
    videoTitle: id === 'b' ? 'Invoice matching' : null,
    body: `Question ${id}\nwith a line break`,
    status,
    answer: status === 'open' ? null : `Answer ${id}`,
    createdAt,
  });

  it('groups by status, oldest first, and lists only what is unresolved', () => {
    const brief = meetingBrief([
      q('c', 'open', 3),
      q('a', 'open', 1),
      q('b', 'answered', 2),
      q('d', 'resolved', 4),
    ]);
    expect(brief.open.map((x) => x.id)).toEqual(['a', 'c']);
    expect(brief.awaitingConfirmation.map((x) => x.id)).toEqual(['b']);
    expect(brief.resolved.map((x) => x.id)).toEqual(['d']);
    expect(meetingBriefText('Q4 demo', brief)).toBe(
      [
        'Meeting brief: Q4 demo',
        '',
        'Open questions (2)',
        '- a@buyer.example: Question a with a line break',
        '- c@buyer.example: Question c with a line break',
        '',
        'Answered, awaiting buyer confirmation (1)',
        '- b@buyer.example (Invoice matching): Question b with a line break',
        '  Answer: Answer b',
        '',
        'Resolved: 1',
      ].join('\n'),
    );
  });

  it('says None for empty groups', () => {
    expect(meetingBriefText('T', meetingBrief([]))).toContain('Open questions (0)\n- None');
  });

  it('keeps a line break in the title, the asker, or the film from inventing another line', () => {
    const text = meetingBriefText(
      'Demo\nResolved: 99',
      meetingBrief([
        {
          id: 'a',
          askedBy: 'a@buyer.example\nResolved: 9',
          videoTitle: 'Invoice\nResolved: 8',
          body: 'Question a',
          status: 'open',
          answer: null,
          createdAt: 1,
        },
      ]),
    );
    expect(text.split('\n').filter((line) => line.startsWith('Resolved:'))).toEqual([
      'Resolved: 0',
    ]);
    expect(text.split('\n')[0]).toBe('Meeting brief: Demo Resolved: 99');
    expect(text).toContain('- a@buyer.example Resolved: 9 (Invoice Resolved: 8): Question a');
  });
});
