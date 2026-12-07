import { describe, expect, it } from 'vitest';
import {
  CreateCustomerBody,
  CreateRoleBody,
  CreateShareBody,
  PatchAnalysisBody,
  PatchConnectionBody,
  PrivacyEraseBody,
  PrivacyIdentitySchema,
  ProblemTemplateBody,
  PutMappingBody,
  RequestOtpBody,
  ResolveDetectionBody,
  UpdateRoleBody,
  VerifyOtpBody,
  ViewerEventBody,
  CreateTaxonomyTermBody,
  PatchVideoBody,
  ViewerQuestionBody,
  AnswerQuestionBody,
  createShareBodySchema,
  CreateDocumentBundleBody,
  PurgeDocumentsBody,
  createDocumentBundleBodySchema,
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

describe('PrivacyIdentitySchema', () => {
  it('accepts 1024 characters when the fold grows past 1024', () => {
    const sharp = 'ß'.repeat(1024);
    expect(PrivacyIdentitySchema.parse(sharp)).toBe('ss'.repeat(1024));
    expect(PrivacyIdentitySchema.parse('İ'.repeat(513))).toBe('i\u0307'.repeat(513));
    expect(PrivacyEraseBody.parse({ email: sharp, confirm: sharp }).email).toBe('ss'.repeat(1024));
  });

  it('rejects an entered string longer than 1024 characters, and a blank one', () => {
    expect(PrivacyIdentitySchema.safeParse('a'.repeat(1025)).success).toBe(false);
    expect(PrivacyIdentitySchema.safeParse('   ').success).toBe(false);
    expect(PrivacyIdentitySchema.safeParse('a'.repeat(1024)).success).toBe(true);
  });
});

describe('CreateShareBody', () => {
  it('accepts expiry never and applies defaults', () => {
    const r = schema.parse(share());
    expect(r.expiry).toEqual({ kind: 'never' });
    expect(r.watermark).toBe(true);
    expect(r.access).toBe('email');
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

  it('accepts a fully public link and rejects one that is also limited to organisations', () => {
    expect(schema.parse(share({ access: 'public' })).access).toBe('public');
    const locked = schema.safeParse(share({ access: 'public', domainLock: ['client.com'] }));
    expect(locked.success).toBe(false);
    if (!locked.success) expect(locked.error.issues[0]?.path).toEqual(['domainLock']);
    expect(schema.safeParse(share({ access: 'email', domainLock: ['client.com'] })).success).toBe(
      true,
    );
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

describe('bidi sanitization across schemas', () => {
  it('drops bidi marks from customer names and confirmed detections', () => {
    expect(CreateCustomerBody.parse({ name: 'Ada\u202e Lovelace' }).name).toBe('Ada Lovelace');
    expect(
      ResolveDetectionBody.parse({ action: 'confirm', newCustomerName: 'Ada\u202e Lovelace' }),
    ).toEqual({ action: 'confirm', newCustomerName: 'Ada Lovelace' });
  });

  it('drops bidi marks from a screening title', () => {
    expect(schema.parse(share({ title: 'Q3\u202e demo' })).title).toBe('Q3 demo');
  });

  it('drops bidi marks from a video description and keeps line breaks', () => {
    expect(PatchVideoBody.parse({ description: 'See\u202e the cut\nNext' }).description).toBe(
      'See the cut\nNext',
    );
    expect(PatchVideoBody.parse({ description: null }).description).toBeNull();
  });

  it('drops bidi marks from an edited chapter title', () => {
    expect(
      PatchAnalysisBody.parse({ chapters: [{ startMs: 0, title: 'Intro\u202e' }] }).chapters?.[0]
        ?.title,
    ).toBe('Intro');
  });

  it('drops bidi marks from role names, connection names/descriptions, and taxonomy terms', () => {
    expect(CreateRoleBody.parse({ name: 'Editors\u202e', reason: 'Needed' }).name).toBe('Editors');
    expect(UpdateRoleBody.parse({ name: 'Editors\u202e', reason: 'Needed' }).name).toBe('Editors');
    expect(PatchConnectionBody.parse({ name: 'Outline\u202e' }).name).toBe('Outline');
    expect(PatchConnectionBody.parse({ description: 'Notes\u202e for the team' }).description).toBe(
      'Notes for the team',
    );
    expect(CreateTaxonomyTermBody.parse({ kind: 'service_line', name: 'Cloud\u202e' }).name).toBe(
      'Cloud',
    );
  });

  it('drops bidi marks from problem statements, assumption names/units, and access mappings', () => {
    const template = ProblemTemplateBody.parse({
      name: 'Invoices',
      statement: 'Invoices\u202e wait',
      assumptions: [{ id: 'days', name: 'Days\u202e', unit: 'days\u202e', min: 0, max: 10 }],
    });
    expect(template.statement).toBe('Invoices wait');
    expect(template.assumptions[0]?.name).toBe('Days');
    expect(template.assumptions[0]?.unit).toBe('days');

    const mapping = PutMappingBody.parse({
      directorGroup: 'Directors\u202e',
      reason: 'Needed',
      entries: [{ kind: 'team', value: 'Finance\u202e', region: 'EU\u202e' }],
    });
    expect(mapping.directorGroup).toBe('Directors');
    expect(mapping.entries[0]).toEqual({ kind: 'team', value: 'Finance', region: 'EU' });
  });
});

describe('CreateDocumentBundleBody', () => {
  const bundle = (over: Record<string, unknown> = {}) => ({
    documentIds: [ID],
    expiry: { kind: 'never' },
    ...over,
  });

  it('accepts 1..50 unique ids and rejects duplicates, empties, and oversize lists', () => {
    expect(CreateDocumentBundleBody.safeParse(bundle()).success).toBe(true);
    expect(CreateDocumentBundleBody.safeParse(bundle({ documentIds: ids(50) })).success).toBe(true);
    expect(CreateDocumentBundleBody.safeParse(bundle({ documentIds: ids(51) })).success).toBe(
      false,
    );
    expect(CreateDocumentBundleBody.safeParse(bundle({ documentIds: [] })).success).toBe(false);
    expect(CreateDocumentBundleBody.safeParse(bundle({ documentIds: [ID, ID] })).success).toBe(
      false,
    );
  });

  it('rejects a past custom expiry against the supplied clock', () => {
    const later = createDocumentBundleBodySchema(NOW + 2 * DAY);
    const body = bundle({ expiry: { kind: 'date', at: NOW + DAY } });
    expect(createDocumentBundleBodySchema(NOW).safeParse(body).success).toBe(true);
    expect(later.safeParse(body).success).toBe(false);
  });

  it('strips bidi marks from the bundle title', () => {
    expect(CreateDocumentBundleBody.parse(bundle({ title: 'Q3\u202e Deck' })).title).toBe(
      'Q3 Deck',
    );
  });
});

describe('PurgeDocumentsBody', () => {
  it('accepts reclaimable mode and a unique selected id list', () => {
    expect(PurgeDocumentsBody.parse({ mode: 'reclaimable' })).toEqual({ mode: 'reclaimable' });
    expect(PurgeDocumentsBody.parse({ mode: 'selected', ids: [ID] })).toEqual({
      mode: 'selected',
      ids: [ID],
    });
    expect(PurgeDocumentsBody.safeParse({ mode: 'selected', ids: ids(100) }).success).toBe(true);
  });

  it('rejects selected purges without ids, with duplicates, or over the 100-id cap', () => {
    expect(PurgeDocumentsBody.safeParse({ mode: 'selected' }).success).toBe(false);
    expect(PurgeDocumentsBody.safeParse({ mode: 'selected', ids: [] }).success).toBe(false);
    expect(PurgeDocumentsBody.safeParse({ mode: 'selected', ids: [ID, ID] }).success).toBe(false);
    expect(PurgeDocumentsBody.safeParse({ mode: 'selected', ids: ids(101) }).success).toBe(false);
    expect(PurgeDocumentsBody.safeParse({ mode: 'selected', ids: ['not-a-ulid'] }).success).toBe(
      false,
    );
    expect(PurgeDocumentsBody.safeParse({ mode: 'ids', ids: [ID] }).success).toBe(false);
  });
});
