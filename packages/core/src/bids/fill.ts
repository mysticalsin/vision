/**
 * Deterministic proposal fill. Labels and the facts register only.
 * No model, and no instruction in an uploaded file is followed.
 */

import type { Section } from '../access/roles.js';
import { registerFillBlock, type FactCompany, type FactKind } from '../facts/register.js';
import { passageSpan } from '../knowledge/passage.js';
import { tokenizeQuery } from '../search.js';

export const PROPOSAL_TEMPLATE_ID = 'proposal-v1';
export const PROPOSAL_TEMPLATE_VERSION = 1;
export const CITATION_SPAN_MAX = 500;
export const CONTEXT_MAX = 8000;
export const RFP_TEXT_MAX = 100_000;
export const BID_TITLE_MAX = 200;

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this']);

export type FieldRule = 'register' | 'document' | 'context' | 'knowledge' | 'always_validate';

export interface TemplateField {
  id: string;
  label: string;
  ownerSection: Section;
  rule: FieldRule;
  subject?: string;
  labelLine?: string;
  emptyReason: string;
}

export const PROPOSAL_FIELDS: readonly TemplateField[] = [
  {
    id: 'legal_name',
    label: 'Legal name',
    ownerSection: 'bid.qualify',
    rule: 'register',
    subject: 'legal_name',
    emptyReason: 'No company fact',
  },
  {
    id: 'overview',
    label: 'Overview',
    ownerSection: 'bid.solution',
    rule: 'register',
    subject: 'overview',
    emptyReason: 'No company fact',
  },
  {
    id: 'certification',
    label: 'Certifications',
    ownerSection: 'bid.qualify',
    rule: 'register',
    subject: 'certification',
    emptyReason: 'No company fact',
  },
  {
    id: 'buyer',
    label: 'Buyer',
    ownerSection: 'bid.qualify',
    rule: 'document',
    labelLine: 'Buyer',
    emptyReason: 'No buyer line',
  },
  {
    id: 'need',
    label: 'Need',
    ownerSection: 'bid.solution',
    rule: 'document',
    labelLine: 'Need',
    emptyReason: 'No need line',
  },
  {
    id: 'scope',
    label: 'Scope',
    ownerSection: 'bid.solution',
    rule: 'document',
    labelLine: 'Scope',
    emptyReason: 'No scope line',
  },
  {
    id: 'context_note',
    label: 'Context',
    ownerSection: 'bid.drafting',
    rule: 'context',
    labelLine: 'Context',
    emptyReason: 'No context line',
  },
  {
    id: 'relevant_work',
    label: 'Relevant work',
    ownerSection: 'bid.solution',
    rule: 'knowledge',
    emptyReason: 'No passage',
  },
  {
    id: 'price',
    label: 'Pricing',
    ownerSection: 'bid.pricing',
    rule: 'always_validate',
    emptyReason: 'Pricing stays empty until Pricing validates it',
  },
  {
    id: 'legal_terms',
    label: 'Legal and contract terms',
    ownerSection: 'bid.approve',
    rule: 'always_validate',
    emptyReason: 'Legal and contract terms stay empty until Approve bid validates it',
  },
  {
    id: 'staffing',
    label: 'Staffing commitments',
    ownerSection: 'bid.solution',
    rule: 'always_validate',
    emptyReason: 'Staffing commitments stay empty until Solution validates it',
  },
  {
    id: 'dates',
    label: 'Dates',
    ownerSection: 'bid.drafting',
    rule: 'always_validate',
    emptyReason: 'Dates stay empty until Drafting validates it',
  },
  {
    id: 'client_claim',
    label: 'Client-specific claims',
    ownerSection: 'bid.qualify',
    rule: 'always_validate',
    emptyReason: 'Client-specific claims stay empty until Qualify validates it',
  },
];

const COMPANY_CLAIM = 'Company claims come from the facts register';

export interface Citation {
  type: 'fact' | 'knowledge' | 'context' | 'rfp';
  factId?: string;
  itemId?: string;
  chunkId?: string;
  start: number;
  end: number;
  span: string;
}

export interface FilledField {
  id: string;
  label: string;
  ownerSection: Section;
  rule: FieldRule;
  status: 'filled' | 'empty';
  value: string;
  reason: string | null;
  citation: Citation | null;
}

export interface FillFact {
  id: string;
  company: FactCompany;
  kind: FactKind;
  subject: string;
  value: string;
  source: string;
  verifiedAt: number | null;
  reviewDueAt: number;
  ownerSection: Section;
}

export interface FillPassage {
  itemId: string;
  chunkId: string;
  text: string;
}

export interface FillInput {
  company: FactCompany;
  now: number;
  facts: readonly FillFact[];
  rfpText: string;
  context: string;
  passages: readonly FillPassage[];
  knowledgeAllowed: boolean;
}

export type ClaimResult = { ok: true } | { ok: false; reason: string };

export function mentionsCompany(value: string): boolean {
  return /\b(mantu|amaris)\b/i.test(value);
}

export function templateField(id: string): TemplateField | null {
  return PROPOSAL_FIELDS.find((field) => field.id === id) ?? null;
}

/** Tokens from a Need line: length at least 4, at most six, without the short stop list. */
export function needTokens(need: string): string[] {
  return tokenizeQuery(need)
    .filter((token) => token.length >= 4 && !STOP.has(token))
    .slice(0, 6);
}

export function labeledLine(
  text: string,
  label: string,
): { value: string; start: number; end: number } | null {
  const pattern = new RegExp(`^${label}:[ \\t]*([^\\n\\r]*)$`, 'gm');
  for (const match of text.matchAll(pattern)) {
    const value = (match[1] ?? '').trim();
    if (value === '') continue;
    const start = match.index;
    if (start === undefined) continue;
    const end = start + match[0].length;
    if (end - start > CITATION_SPAN_MAX || end <= start) continue;
    return { value, start, end };
  }
  return null;
}

export function sliceSpan(text: string, start: number, end: number): string | null {
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (start < 0 || end <= start || end > text.length) return null;
  if (end - start > CITATION_SPAN_MAX) return null;
  return text.slice(start, end);
}

const ALNUM = /[\p{L}\p{N}]/u;

function isAlnum(char: string | undefined): boolean {
  return char !== undefined && ALNUM.test(char);
}

function glued(left: string | undefined, right: string | undefined): boolean {
  return isAlnum(left) && isAlnum(right);
}

/** First index where `value` stands alone, not inside a longer word or number. */
function boundedIndex(source: string, value: string): number {
  if (value === '') return -1;
  let from = 0;
  while (from <= source.length - value.length) {
    const at = source.indexOf(value, from);
    if (at === -1) return -1;
    const before = at === 0 ? undefined : source[at - 1];
    const after = source[at + value.length];
    if (!glued(before, value[0]) && !glued(value[value.length - 1], after)) return at;
    from = at + 1;
  }
  return -1;
}

/**
 * The first place `value` appears in `text`, as indexes the claim checker can cite.
 * The span is the value itself, so it cannot be longer than 500 characters.
 * A value that is only part of a longer word or number does not match.
 */
export function quoteSpan(text: string, value: string): { start: number; end: number } | null {
  const needle = value.trim();
  if (needle === '' || needle.length > CITATION_SPAN_MAX) return null;
  const start = boundedIndex(text, needle);
  if (start < 0) return null;
  return { start, end: start + needle.length };
}

/** A window of at most 500 characters that contains the value. */
export function factWindow(
  source: string,
  value: string,
): { start: number; end: number; span: string } | null {
  const at = boundedIndex(source, value);
  if (at < 0 || value === '') return null;
  if (source.length <= CITATION_SPAN_MAX) {
    return { start: 0, end: source.length, span: source };
  }
  const rough = Math.max(0, at - Math.floor((CITATION_SPAN_MAX - value.length) / 2));
  const end = Math.min(source.length, rough + CITATION_SPAN_MAX);
  const start = Math.max(0, end - CITATION_SPAN_MAX);
  const span = source.slice(start, end);
  if (!span.includes(value)) return null;
  return { start, end, span };
}

export function checkClaim(input: {
  value: string;
  citation: Citation | null;
  rule: FieldRule;
}): ClaimResult {
  const value = input.value.trim();
  if (value === '') return { ok: false, reason: 'A value is required' };
  const citation = input.citation;
  if (!citation || citation.span === '') return { ok: false, reason: 'A citation is required' };
  if (citation.span.length > CITATION_SPAN_MAX)
    return { ok: false, reason: 'The citation is too long' };
  if (boundedIndex(citation.span, value) < 0)
    return { ok: false, reason: 'The value is not in the cited span' };
  if (input.rule === 'register' && citation.type !== 'fact') {
    return { ok: false, reason: COMPANY_CLAIM };
  }
  if (mentionsCompany(value) && citation.type !== 'fact')
    return { ok: false, reason: COMPANY_CLAIM };
  return { ok: true };
}

export function coverage(fields: readonly { status: 'filled' | 'empty' }[]): {
  filled: number;
  total: number;
} {
  return {
    filled: fields.filter((field) => field.status === 'filled').length,
    total: fields.length,
  };
}

function blank(field: TemplateField, reason: string): FilledField {
  return {
    id: field.id,
    label: field.label,
    ownerSection: field.ownerSection,
    rule: field.rule,
    status: 'empty',
    value: '',
    reason,
    citation: null,
  };
}

function filled(field: TemplateField, value: string, citation: Citation): FilledField {
  return {
    id: field.id,
    label: field.label,
    ownerSection: field.ownerSection,
    rule: field.rule,
    status: 'filled',
    value,
    reason: null,
    citation,
  };
}

function fromLine(field: TemplateField, text: string, type: 'rfp' | 'context'): FilledField {
  const line = labeledLine(text, field.labelLine ?? '');
  if (!line) return blank(field, field.emptyReason);
  if (mentionsCompany(line.value)) return blank(field, COMPANY_CLAIM);
  const citation: Citation = {
    type,
    start: line.start,
    end: line.end,
    span: text.slice(line.start, line.end),
  };
  const claim = checkClaim({ value: line.value, citation, rule: field.rule });
  if (!claim.ok) return blank(field, claim.reason);
  return filled(field, line.value, citation);
}

function fromRegister(field: TemplateField, input: FillInput): FilledField {
  const fact = input.facts.find(
    (item) =>
      item.company === input.company && item.kind === 'fact' && item.subject === field.subject,
  );
  const block = registerFillBlock(
    fact ? { verifiedAt: fact.verifiedAt, reviewDueAt: fact.reviewDueAt } : null,
    input.now,
  );
  if (!fact || block === 'missing') return blank(field, field.emptyReason);
  if (block === 'unverified') return blank(field, 'Fact not verified');
  if (block === 'overdue') return blank(field, 'Fact review overdue');
  const window = factWindow(fact.source, fact.value);
  if (!window) return blank(field, field.emptyReason);
  const citation: Citation = {
    type: 'fact',
    factId: fact.id,
    start: window.start,
    end: window.end,
    span: window.span,
  };
  const claim = checkClaim({ value: fact.value, citation, rule: 'register' });
  if (!claim.ok) return blank(field, claim.reason);
  return { ...filled(field, fact.value, citation), ownerSection: fact.ownerSection };
}

/**
 * A chunk that fits in a citation is cited whole. The search window
 * would otherwise cut a word at either edge ("Northwind" becomes "Nor" or "hwind").
 */
function knowledgeSpan(text: string, tokens: readonly string[]): { start: number; end: number } {
  if (text.length <= CITATION_SPAN_MAX) return { start: 0, end: text.length };
  const span = passageSpan(text, tokens);
  let start = span.start;
  let end = span.end;
  if (start > 0 && isInsideWord(text, start)) {
    let wordStart = start;
    while (wordStart > 0 && !/\s/.test(text[wordStart - 1] ?? '')) wordStart -= 1;
    if (end - wordStart <= CITATION_SPAN_MAX) start = wordStart;
  }
  if (end < text.length && end > start && isInsideWord(text, end)) {
    let wordEnd = end;
    while (wordEnd < text.length && !/\s/.test(text[wordEnd] ?? '')) wordEnd += 1;
    if (wordEnd - start <= CITATION_SPAN_MAX) end = wordEnd;
  }
  return { start, end };
}

function isInsideWord(text: string, index: number): boolean {
  const before = text[index - 1] ?? '';
  const after = text[index] ?? '';
  return before !== '' && after !== '' && !/\s/.test(before) && !/\s/.test(after);
}

function fromKnowledge(field: TemplateField, input: FillInput): FilledField {
  if (!input.knowledgeAllowed) return blank(field, field.emptyReason);
  const need = labeledLine(input.rfpText, 'Need');
  const tokens = needTokens(need?.value ?? '');
  if (tokens.length === 0) return blank(field, field.emptyReason);
  const passages = [...input.passages].sort((a, b) => a.chunkId.localeCompare(b.chunkId));
  const passage = passages.find((item) =>
    tokens.every((token) => item.text.toLowerCase().includes(token)),
  );
  if (!passage) return blank(field, field.emptyReason);
  const span = knowledgeSpan(passage.text, tokens);
  const excerpt = passage.text.slice(span.start, span.end);
  if (excerpt === '' || excerpt.length > CITATION_SPAN_MAX) return blank(field, field.emptyReason);
  const citation: Citation = {
    type: 'knowledge',
    itemId: passage.itemId,
    chunkId: passage.chunkId,
    start: span.start,
    end: span.end,
    span: excerpt,
  };
  const claim = checkClaim({ value: excerpt, citation, rule: 'knowledge' });
  if (!claim.ok) return blank(field, claim.reason);
  return filled(field, excerpt, citation);
}

export function fillProposal(input: FillInput): FilledField[] {
  return PROPOSAL_FIELDS.map((field) => {
    if (field.rule === 'always_validate') return blank(field, field.emptyReason);
    if (field.rule === 'register') return fromRegister(field, input);
    if (field.rule === 'document') return fromLine(field, input.rfpText, 'rfp');
    if (field.rule === 'context') return fromLine(field, input.context, 'context');
    return fromKnowledge(field, input);
  });
}
