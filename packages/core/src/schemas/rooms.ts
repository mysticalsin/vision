import '../zod-jitless.js';
import { z } from 'zod';
import {
  ASSUMPTION_ID_MAX,
  ASSUMPTION_NAME_MAX,
  ASSUMPTION_UNIT_MAX,
  TEMPLATE_ASSUMPTIONS_MAX,
  TEMPLATE_NAME_MAX,
  TEMPLATE_STATEMENT_MAX,
} from '../problem-room.js';
import {
  ANSWER_MAX,
  CONSENT_POLICY_VERSION,
  DOMAIN_LOCK_MAX,
  normalizeRightsGate,
  QUESTION_MAX,
  QUESTION_STATUSES,
  RIGHTS_AUDIENCES,
  RIGHTS_CHANNELS,
  RIGHTS_GATES,
  RIGHTS_STATUSES,
  utcEndOfCalendarDay,
} from '../rooms.js';
import { IdSchema } from './common.js';

const DOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

const domainItem = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(DOMAIN, 'Use exact domains like client.com');

/**
 * Exact domains only: `*.client.com`, `@client.com` or a URL are rejected rather than guessed at.
 * Repeats are one domain, so the cap counts names, not copies.
 */
export const DomainLockSchema = z.preprocess((value) => {
  if (!Array.isArray(value)) return value;
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      out.push(item);
      continue;
    }
    const key = item.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}, z.array(domainItem).max(DOMAIN_LOCK_MAX));

/** A calendar date the owner picked. Stored as 23:59:59 UTC that day; a clock instant is not accepted. */
const calendarDate = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    if (utcEndOfCalendarDay(value) === null) {
      ctx.addIssue({ code: 'custom', message: 'Use a calendar date (YYYY-MM-DD)' });
    }
  })
  .transform((value) => utcEndOfCalendarDay(value) as number);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable();

/** The rights record an owner keeps for one story. Every field is set explicitly; nothing is inferred. */
export const PutVideoRightsBody = z
  .object({
    status: z.enum(RIGHTS_STATUSES),
    audience: z.enum(RIGHTS_AUDIENCES).nullable(),
    channels: z
      .array(z.enum(RIGHTS_CHANNELS))
      .max(RIGHTS_CHANNELS.length)
      .transform((c) => [...new Set(c)]),
    /** The permission source shown on the rights form. Drop control and format characters. */
    evidenceSource: z
      .string()
      .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
      .pipe(
        z
          .string()
          .trim()
          .max(500)
          .transform((value) => (value === '' ? null : value)),
      )
      .nullable(),
    evidenceDate: calendarDate.nullable(),
    /** Shown when a story is picked for a screening. Keep tab and line breaks. */
    caveats: z
      .string()
      .transform((value) =>
        value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
          char === '\t' || char === '\n' || char === '\r' ? char : '',
        ),
      )
      .pipe(
        z
          .string()
          .trim()
          .max(2000)
          .transform((value) => (value === '' ? null : value)),
      )
      .nullable(),
    approvedVersionId: IdSchema.nullable(),
    reviewDueAt: calendarDate.nullable(),
    expiresAt: calendarDate.nullable(),
    ownerRole: optionalText(100),
  })
  .superRefine((body, ctx) => {
    if (body.status === 'cleared' && (body.evidenceSource === null || body.audience === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['evidenceSource'],
        message: 'A cleared story needs the permission source and its audience',
      });
    }
  });
export type PutVideoRightsBody = z.infer<typeof PutVideoRightsBody>;

export const PutRoomSettingsBody = z.object({
  rightsGate: z.preprocess(normalizeRightsGate, z.enum(RIGHTS_GATES)),
});
export type PutRoomSettingsBody = z.infer<typeof PutRoomSettingsBody>;

/** Control and bidi characters are not part of what someone wrote. Line breaks stay. */
function withoutFormat(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += char;
      continue;
    }
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || /\p{Cf}/u.test(char)) {
      continue;
    }
    out += char;
  }
  return out.trim();
}

const written = (max: number, empty: string) =>
  z.string().trim().max(max).transform(withoutFormat).pipe(z.string().min(1, empty));

export const ViewerQuestionBody = z.object({
  body: written(QUESTION_MAX, 'Write your question'),
  videoId: IdSchema.optional(),
});
export type ViewerQuestionBody = z.infer<typeof ViewerQuestionBody>;

export const AnswerQuestionBody = z.object({
  answer: written(ANSWER_MAX, 'Write an answer'),
  /** Status the caller loaded. Omitted, the write reads the row and matches that. */
  status: z.enum(QUESTION_STATUSES).optional(),
});
export type AnswerQuestionBody = z.infer<typeof AnswerQuestionBody>;

const TemplateAssumption = z
  .object({
    id: z.string().trim().min(1).max(ASSUMPTION_ID_MAX),
    /** Shown next to the viewer's number. Drop control and format characters, including bidi marks. */
    name: z
      .string()
      .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
      .pipe(z.string().trim().min(1).max(ASSUMPTION_NAME_MAX)),
    /** Shown after the viewer's number. Drop control and format characters, including bidi marks. */
    unit: z
      .string()
      .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
      .pipe(z.string().trim().min(1).max(ASSUMPTION_UNIT_MAX)),
    min: z.number().finite(),
    max: z.number().finite(),
  })
  .refine((item) => item.min <= item.max, {
    message: 'The minimum must not be above the maximum',
    path: ['max'],
  });

/** One screening's problem. The list and each text field are capped. */
export const ProblemTemplateBody = z.object({
  name: z.string().trim().min(1).max(TEMPLATE_NAME_MAX),
  /** Shown to the viewer. Drop control and format characters, including bidi marks. */
  statement: z
    .string()
    .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
    .pipe(z.string().trim().min(1).max(TEMPLATE_STATEMENT_MAX)),
  assumptions: z.array(TemplateAssumption).min(1).max(TEMPLATE_ASSUMPTIONS_MAX),
});
export type ProblemTemplateBody = z.infer<typeof ProblemTemplateBody>;

/** The viewer's choice about optional analytics, for the policy version they were shown. */
export const ViewerConsentBody = z.object({
  analytics: z.boolean(),
  policyVersion: z.literal(CONSENT_POLICY_VERSION),
});
export type ViewerConsentBody = z.infer<typeof ViewerConsentBody>;
