import { describe, expect, it } from 'vitest';
import {
  CreateShareBody,
  PatchAnalysisBody,
  RequestOtpBody,
  VerifyOtpBody,
  ViewerEventBody,
  CreateTaxonomyTermBody,
  PatchVideoBody,
  ViewerQuestionBody,
  AnswerQuestionBody,
  createShareBodySchema,
} from './index.js';
import { normalizeEmail } from './ids.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ID = '01ARYZ6S41TSV4RRFFQ69G5FAV';

const share = (over: Record<string, unknown> = {}) => ({
  videoIds: [ID],
  recipients: ['jane@client.com'],
  expiry: { kind: 'never' },
  ...over,
});

const schema = createShareBodySchema(NOW);
const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `01ARYZ6S41TSV4RRFFQ69G5F${String(i).padStart(2, '0')}`);
const emails = (n: number) => Array.from({ length: n }, (_, i) => `user${i}@client.com`);

describe('normalizeEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeEmail('  Jane@Client.COM ')).toBe('jane@client.com');
  });
});

describe('CreateShareBody', () => {
  it('accepts expiry never and applies defaults', () => {
    const r = schema.parse(share());
    expect(r.expiry).toEqual({ kind: 'never' });
    expect(r.watermark).toBe(true);
    expect(r.recipients).toEqual(['jane@client.com']);
  });

  it('rejects 0 videos', () => {
    expect(schema.safeParse(share({ videoIds: [] })).success).toBe(false);
  });

  it('accepts 20 videos and rejects 21', () => {
    expect(schema.safeParse(share({ videoIds: ids(20) })).success).toBe(true);
    expect(schema.safeParse(share({ videoIds: ids(21) })).success).toBe(false);
  });

  it('accepts 0 and 50 recipients, rejects 51', () => {
    expect(schema.safeParse(share({ recipients: [] })).success).toBe(true);
    expect(schema.safeParse(share({ recipients: emails(50) })).success).toBe(true);
    expect(schema.safeParse(share({ recipients: emails(51) })).success).toBe(false);
  });

  it('rejects an invalid email', () => {
    expect(schema.safeParse(share({ recipients: ['not-an-email'] })).success).toBe(false);
  });

  it('normalizes recipient emails', () => {
    const r = schema.parse(share({ recipients: ['  Jane@Client.COM '] }));
    expect(r.recipients).toEqual(['jane@client.com']);
  });

  it('rejects a video id that is not a ULID', () => {
    expect(schema.safeParse(share({ videoIds: ['abc'] })).success).toBe(false);
  });

  it.each([7, 15, 30])('accepts expiry of %i days', (days) => {
    expect(schema.safeParse(share({ expiry: { kind: 'days', days } })).success).toBe(true);
  });

  it('rejects other day counts', () => {
    expect(schema.safeParse(share({ expiry: { kind: 'days', days: 10 } })).success).toBe(false);
  });

  it('accepts a future expiry date', () => {
    expect(schema.safeParse(share({ expiry: { kind: 'date', at: NOW + DAY } })).success).toBe(true);
  });

  it('rejects an expiry date in the past or equal to now', () => {
    expect(schema.safeParse(share({ expiry: { kind: 'date', at: NOW - 1 } })).success).toBe(false);
    expect(schema.safeParse(share({ expiry: { kind: 'date', at: NOW } })).success).toBe(false);
  });

  it('judges "past" against the supplied clock', () => {
    const later = createShareBodySchema(NOW + 2 * DAY);
    const body = share({ expiry: { kind: 'date', at: NOW + DAY } });
    expect(schema.safeParse(body).success).toBe(true);
    expect(later.safeParse(body).success).toBe(false);
  });

  it('reports the past-date issue on expiry.at', () => {
    const r = schema.safeParse(share({ expiry: { kind: 'date', at: NOW - 1 } }));
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['expiry', 'at']);
  });

  it('drops bidi marks from a screening message and keeps line breaks', () => {
    const parsed = schema.parse(share({ message: 'Hello\u202e there\nSoon' }));
    expect(parsed.message).toBe('Hello there\nSoon');
  });

  it('enforces message (2000) and title (200) limits', () => {
    expect(schema.safeParse(share({ message: 'x'.repeat(2000) })).success).toBe(true);
    expect(schema.safeParse(share({ message: 'x'.repeat(2001) })).success).toBe(false);
    expect(schema.safeParse(share({ title: 'x'.repeat(200) })).success).toBe(true);
    expect(schema.safeParse(share({ title: 'x'.repeat(201) })).success).toBe(false);
  });

  it('accepts watermark false and acknowledgeNamedCustomers', () => {
    const r = schema.parse(share({ watermark: false, acknowledgeNamedCustomers: true }));
    expect(r.watermark).toBe(false);
    expect(r.acknowledgeNamedCustomers).toBe(true);
  });

  it('exposes a clock-free structural schema for the web client', () => {
    expect(CreateShareBody.safeParse(share({ expiry: { kind: 'date', at: 1 } })).success).toBe(
      true,
    );
    expect(CreateShareBody.safeParse(share({ videoIds: [] })).success).toBe(false);
  });
});

describe('auth bodies', () => {
  it('RequestOtpBody normalizes the email', () => {
    expect(RequestOtpBody.parse({ email: ' Jane@Mantu.COM ' }).email).toBe('jane@mantu.com');
    expect(RequestOtpBody.safeParse({ email: 'nope' }).success).toBe(false);
  });

  it('VerifyOtpBody needs a 6-digit code', () => {
    expect(VerifyOtpBody.parse({ email: 'a@mantu.com', code: '012345' }).code).toBe('012345');
    for (const code of ['12345', '1234567', 'abcdef', '12 456']) {
      expect(VerifyOtpBody.safeParse({ email: 'a@mantu.com', code }).success).toBe(false);
    }
  });
});

describe('PatchVideoBody', () => {
  it('accepts a partial patch with nullable fields', () => {
    const r = PatchVideoBody.parse({
      title: 'T',
      serviceLineId: null,
      offerId: ID,
      useCaseIds: [ID],
      expectedUpdatedAt: 1_700_000_000_000,
      ownerUserId: null,
      language: 'en',
    });
    expect(r.serviceLineId).toBeNull();
    expect(r.expectedUpdatedAt).toBe(1_700_000_000_000);
  });

  it('asks for the updatedAt the client read when the patch replaces use cases', () => {
    expect(PatchVideoBody.safeParse({ useCaseIds: [ID] }).success).toBe(false);
    expect(PatchVideoBody.safeParse({ useCaseIds: [ID], expectedUpdatedAt: 1.5 }).success).toBe(
      false,
    );
    expect(
      PatchVideoBody.safeParse({ useCaseIds: [ID], expectedUpdatedAt: 1_700_000_000_000 }).success,
    ).toBe(true);
    expect(PatchVideoBody.safeParse({ title: 'T' }).success).toBe(true);
  });

  it('drops bidi marks from a video title', () => {
    expect(PatchVideoBody.parse({ title: 'Invoice\u202e matching' }).title).toBe(
      'Invoice matching',
    );
  });

  it('enforces length limits', () => {
    expect(PatchVideoBody.safeParse({ title: 'x'.repeat(201) }).success).toBe(false);
    expect(PatchVideoBody.safeParse({ description: 'x'.repeat(5001) }).success).toBe(false);
    expect(PatchVideoBody.safeParse({ language: 'x'.repeat(11) }).success).toBe(false);
    expect(PatchVideoBody.safeParse({ description: 'x'.repeat(5000) }).success).toBe(true);
  });
});

describe('CreateTaxonomyTermBody', () => {
  it('accepts the three kinds and bounds the name 1..80', () => {
    for (const kind of ['service_line', 'offer', 'use_case']) {
      expect(CreateTaxonomyTermBody.safeParse({ kind, name: 'Cloud' }).success).toBe(true);
    }
    expect(CreateTaxonomyTermBody.safeParse({ kind: 'team', name: 'x' }).success).toBe(false);
    expect(CreateTaxonomyTermBody.safeParse({ kind: 'offer', name: '' }).success).toBe(false);
    expect(CreateTaxonomyTermBody.safeParse({ kind: 'offer', name: 'x'.repeat(81) }).success).toBe(
      false,
    );
  });
});

describe('PatchAnalysisBody', () => {
  it('drops bidi marks from an edited summary and keeps line breaks', () => {
    expect(PatchAnalysisBody.parse({ summary: 'See\u202e the point\nNext' }).summary).toBe(
      'See the point\nNext',
    );
    expect(PatchAnalysisBody.parse({ summary: null }).summary).toBeNull();
  });
});

describe('ViewerEventBody', () => {
  const ev = (over: Record<string, unknown> = {}) => ({
    videoId: ID,
    type: 'progress',
    positionMs: 1000,
    watchedDeltaMs: 5000,
    ...over,
  });

  it('accepts a valid event', () => {
    expect(ViewerEventBody.safeParse(ev()).success).toBe(true);
  });

  it('bounds watchedDeltaMs to 0..15000 and positionMs to >= 0 integers', () => {
    expect(ViewerEventBody.safeParse(ev({ watchedDeltaMs: 15000 })).success).toBe(true);
    expect(ViewerEventBody.safeParse(ev({ watchedDeltaMs: 15001 })).success).toBe(false);
    expect(ViewerEventBody.safeParse(ev({ watchedDeltaMs: -1 })).success).toBe(false);
    expect(ViewerEventBody.safeParse(ev({ positionMs: -1 })).success).toBe(false);
    expect(ViewerEventBody.safeParse(ev({ positionMs: 1.5 })).success).toBe(false);
  });

  it('rejects unknown event types', () => {
    expect(ViewerEventBody.safeParse(ev({ type: 'seek' })).success).toBe(false);
  });
});

describe('question text', () => {
  it('drops a bidi mark from a question and an answer', () => {
    expect(ViewerQuestionBody.parse({ body: `Where${'\u202E'} is it` }).body).toBe('Where is it');
    expect(AnswerQuestionBody.parse({ answer: `Here${'\u202E'}` }).answer).toBe('Here');
  });

  it('rejects a question that is only a bidi mark', () => {
    expect(ViewerQuestionBody.safeParse({ body: '\u202E' }).success).toBe(false);
  });
});
