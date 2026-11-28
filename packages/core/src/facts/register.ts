/**
 * Company facts. The value has to occur in the source. A later draft may use a fact
 * only when someone has verified it and the review date has not passed.
 */

import { AppError } from '../errors.js';
import { hasSection, SECTIONS, type Section } from '../access/roles.js';

export const FACT_COMPANIES = ['mantu', 'amaris'] as const;
export type FactCompany = (typeof FACT_COMPANIES)[number];

export const FACT_COMPANY_LABEL: Record<FactCompany, string> = {
  mantu: 'Mantu',
  amaris: 'Amaris',
};

export const FACT_KINDS = ['fact', 'rate_card', 'skill'] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export const FACT_KIND_LABEL: Record<FactKind, string> = {
  fact: 'Fact',
  rate_card: 'Rate card',
  skill: 'Skill',
};

export const FACT_SUBJECT_MAX = 200;
/** Short enough to sit inside a 500-character citation window. */
export const FACT_VALUE_MAX = 500;
export const FACT_SOURCE_MAX = 8000;
/**
 * 1970-01-01 00:00:00.000 UTC. That instant is 0, and the column check is
 * `review_due_at > 0`, so the validator refuses it.
 */
export const FACT_REVIEW_MIN = Date.UTC(1970, 0, 1);
export const FACT_REVIEW_MAX = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

export interface FactDraft {
  company: FactCompany;
  kind: FactKind;
  subject: string;
  value: string;
  source: string;
  ownerSection: Section;
  reviewDueAt: number;
}

export interface FactPatch {
  value?: string;
  source?: string;
  reviewDueAt?: number;
}

export type RegisterFillBlock = 'missing' | 'unverified' | 'overdue';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown, max: number, name: string): string {
  if (typeof value !== 'string') throw new AppError('validation', `A ${name} is required`);
  const text = value.trim();
  if (text.length === 0) throw new AppError('validation', `A ${name} is required`);
  if (text.length > max) {
    throw new AppError('validation', `A ${name} must be at most ${max} characters`, {
      field: name,
      max,
    });
  }
  return text;
}

function reviewDue(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new AppError('validation', 'A review date is required', { field: 'reviewDueAt' });
  }
  if (value <= 0 || value > FACT_REVIEW_MAX) {
    throw new AppError(
      'validation',
      'A review date must be after 1970-01-01T00:00:00.000Z and no later than 9999-12-31',
      { field: 'reviewDueAt' },
    );
  }
  return value;
}

const ALNUM = /[\p{L}\p{N}]/u;

function isAlnum(char: string | undefined): boolean {
  return char !== undefined && ALNUM.test(char);
}

/** The value is glued to a neighbouring letter or digit, so it is only part of a longer word or number. */
function glued(left: string | undefined, right: string | undefined): boolean {
  return isAlnum(left) && isAlnum(right);
}

/** True when `value` appears in `source` on its own, not as a slice of a longer word or number. */
function valueAppears(value: string, source: string): boolean {
  let from = 0;
  while (from <= source.length - value.length) {
    const at = source.indexOf(value, from);
    if (at === -1) return false;
    const before = at === 0 ? undefined : source[at - 1];
    const after = source[at + value.length];
    if (!glued(before, value[0]) && !glued(value[value.length - 1], after)) return true;
    from = at + 1;
  }
  return false;
}

export function assertValueInSource(value: string, source: string): void {
  if (!valueAppears(value, source))
    throw new AppError('validation', 'The value is not in the source');
}

export function parseFactDraft(input: unknown): FactDraft {
  if (!isRecord(input)) throw new AppError('validation', 'Request body must be valid JSON');
  if (input.company !== 'mantu' && input.company !== 'amaris') {
    throw new AppError('validation', 'That company is not available');
  }
  if (input.kind !== 'fact' && input.kind !== 'rate_card' && input.kind !== 'skill') {
    throw new AppError('validation', 'That kind is not available');
  }
  const subject = readText(input.subject, FACT_SUBJECT_MAX, 'subject');
  const value = readText(input.value, FACT_VALUE_MAX, 'value');
  const source = readText(input.source, FACT_SOURCE_MAX, 'source');
  assertValueInSource(value, source);
  if (typeof input.ownerSection !== 'string' || !hasSection(SECTIONS, input.ownerSection)) {
    throw new AppError('validation', 'That section is not available');
  }
  const ownerSection = input.ownerSection as Section;
  const reviewDueAt = reviewDue(input.reviewDueAt);
  return {
    company: input.company,
    kind: input.kind,
    subject,
    value,
    source,
    ownerSection,
    reviewDueAt,
  };
}

export function parseFactPatch(input: unknown): FactPatch {
  if (!isRecord(input)) throw new AppError('validation', 'Request body must be valid JSON');
  const patch: FactPatch = {};
  if ('value' in input) patch.value = readText(input.value, FACT_VALUE_MAX, 'value');
  if ('source' in input) patch.source = readText(input.source, FACT_SOURCE_MAX, 'source');
  if ('reviewDueAt' in input) patch.reviewDueAt = reviewDue(input.reviewDueAt);
  if (patch.value === undefined && patch.source === undefined && patch.reviewDueAt === undefined) {
    throw new AppError('validation', 'Nothing to change');
  }
  return patch;
}

/** True when the review instant is strictly before now. The same instant is not overdue. */
export function isOverdue(reviewDueAt: number, now: number): boolean {
  return reviewDueAt < now;
}

/**
 * Why a company fact cannot fill a draft. Null means it can.
 * A missing fact, a fact nobody has verified, and a fact whose review date has passed all refuse.
 */
export function registerFillBlock(
  fact: { verifiedAt: number | null; reviewDueAt: number } | null,
  now: number,
): RegisterFillBlock | null {
  if (!fact) return 'missing';
  if (fact.verifiedAt === null) return 'unverified';
  if (isOverdue(fact.reviewDueAt, now)) return 'overdue';
  return null;
}
