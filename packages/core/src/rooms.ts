import { AppError } from './errors.js';
import { emailDomain } from './ids.js';
import type { RateLimiter } from './ports.js';

/**
 * Screening rooms: what a story may be shared under (rights and freshness), who may open a link (domain lock),
 * what a viewer agreed to (consent) and what is still open with a buyer (questions, meeting brief).
 * Pure rules; storage and routes live in @vision/db and the API.
 */

/** `settings` keys of the room policy (admin-editable). */
export const ROOM_SETTING_KEYS = {
  rightsGate: 'rightsGate',
} as const;

// ---------------------------------------------------------------- rights and freshness

/**
 * `unreviewed`: nobody has recorded a rights decision (the state of every story until an owner does).
 * `cleared`: the owner recorded client permission for the audience and channels below.
 * `illustrative`: shareable only as an explicitly labelled, non-confidential illustration.
 * `revoked`: must not be shared again.
 */
export const RIGHTS_STATUSES = ['unreviewed', 'cleared', 'illustrative', 'revoked'] as const;
export type RightsStatus = (typeof RIGHTS_STATUSES)[number];

/** Who the recorded permission covers. `internal` and `named_client` stories never go out on a screening link. */
export const RIGHTS_AUDIENCES = ['internal', 'named_client', 'external'] as const;
export type RightsAudience = (typeof RIGHTS_AUDIENCES)[number];

export const RIGHTS_CHANNELS = ['link', 'email', 'meeting'] as const;
export type RightsChannel = (typeof RIGHTS_CHANNELS)[number];

/** `off`: only explicit negative facts block a share. `enforce`: a story also needs a cleared or illustrative record. */
export const RIGHTS_GATES = ['off', 'enforce'] as const;
export type RightsGate = (typeof RIGHTS_GATES)[number];

export interface RightsFacts {
  status: RightsStatus;
  audience: RightsAudience | null;
  /** Empty means the owner did not restrict channels. */
  channels: readonly RightsChannel[];
  /** UTC end of the calendar day after which the permission no longer holds. */
  expiresAt: number | null;
  /** UTC end of the calendar day by which the evidence must be reviewed again; past it the story is stale. */
  reviewDueAt: number | null;
}

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 23:59:59.000 UTC on the calendar date `YYYY-MM-DD`, or null when that is not a real date.
 * The form sends the date the owner picked; the server is the only place that turns it into an instant.
 */
export function utcEndOfCalendarDay(value: string): number | null {
  const match = CALENDAR_DATE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const at = Date.UTC(year, month - 1, day, 23, 59, 59);
  const back = new Date(at);
  if (
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day
  ) {
    return null;
  }
  return at;
}

/** The UTC calendar date of an instant, `YYYY-MM-DD`. Display uses this so a saved date does not shift a day. */
export function calendarDateText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export type RightsBlock =
  | 'revoked'
  | 'expired'
  | 'stale'
  | 'internal_only'
  | 'named_client_only'
  | 'channel_not_permitted'
  | 'unreviewed';

export interface RightsVerdict {
  status: RightsStatus;
  /** Null when the story may go on a new screening link. */
  block: RightsBlock | null;
  /** Shown to viewers as an illustration, never as client evidence. */
  illustrative: boolean;
}

/**
 * Whether a buyer share may show a story with this audience.
 *
 * Tony, 19 Nov 2026, 22:24 BRT: "Yes, existing share links should stop showing a video once it's internal-only".
 * This is the one check. It is used when a link is created and again every time a buyer views it. `internal` is
 * not shown. `named_client`, `external`, and a missing audience are checked by `rightsVerdict`. The share's rows
 * are not deleted, so setting the audience back shows the same link. Library access for a signed-in member is a
 * different rule.
 */
export function buyerShareVisible(audience: RightsAudience | null | undefined): boolean {
  return audience !== 'internal';
}

/**
 * Whether a story may be put on a screening link at `now`. A missing record is `unreviewed`. Revoked, expired,
 * stale, internal-only, named-client-only and link-excluded stories are blocked whatever the gate: those are facts
 * an owner recorded. `unreviewed` is blocked only when the gate is `enforce`.
 * Revoked, expired, stale, internal-only, named-client-only, and link-excluded stories are applied again when a
 * buyer opens a link that already exists. `buyerShareStillOpen` uses this same verdict and the same stored gate,
 * so a missing or unreviewed record is hidden when the gate is `enforce` and stays visible when it is `off`.
 */
export function rightsVerdict(
  facts: RightsFacts | null,
  gate: RightsGate,
  now: number,
): RightsVerdict {
  const status = facts?.status ?? 'unreviewed';
  const verdict = (block: RightsBlock | null): RightsVerdict => ({
    status,
    block,
    illustrative: status === 'illustrative',
  });
  if (status === 'revoked') return verdict('revoked');
  if (facts) {
    if (facts.expiresAt !== null && facts.expiresAt <= now) return verdict('expired');
    if (facts.reviewDueAt !== null && facts.reviewDueAt <= now) return verdict('stale');
    if (facts.audience === 'internal' || !buyerShareVisible(facts.audience))
      return verdict('internal_only');
    if (facts.audience === 'named_client') return verdict('named_client_only');
    if (facts.channels.length > 0 && !facts.channels.includes('link')) {
      return verdict('channel_not_permitted');
    }
  }
  if (status === 'unreviewed' && gate === 'enforce') return verdict('unreviewed');
  return verdict(null);
}

/**
 * Whether a story may still be shown on a screening link that already exists, at `now`.
 * This is `rightsVerdict` with the same gate used when the link was created. A missing
 * record, an unreviewed status, and a null audience on an unreviewed record are hidden
 * when the gate is `enforce`, and stay visible when it is `off`. The share rows stay, so
 * clearing the block shows the same link.
 */
export function buyerShareStillOpen(
  facts: RightsFacts | null,
  gate: RightsGate,
  now: number,
): boolean {
  return rightsVerdict(facts, gate, now).block === null;
}

/** A gate as typed or stored: case and surrounding space do not matter. Anything that is not text stays as it is. */
export function normalizeRightsGate(value: unknown): unknown {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

/**
 * The gate in force. Never set: `off`, the default. A known value in any case: that value. Anything else (a
 * hand-edited or corrupted setting) fails closed to `enforce`, so a bad value can only make sharing stricter.
 */
export function resolveRightsGate(stored: unknown): RightsGate {
  if (stored === undefined) return 'off';
  const value = normalizeRightsGate(stored);
  return value === 'off' ? 'off' : 'enforce';
}

// ---------------------------------------------------------------- domain lock

export const DOMAIN_LOCK_MAX = 20;

/** `details.reason` on the 403 for an address the lock keeps out, so it is never confused with other refusals. */
export const ACCESS_LIMITED = 'access_limited';

/** The one answer to a viewer code request, for an allowed address and a refused one alike. */
export const VIEWER_CODE_REQUESTED =
  'If this address can view this link, a code is on its way. Otherwise ask the person who shared it.';

/**
 * Whether `email` may verify on a link with `lock`. No lock: anyone with the link. With a lock: an exact domain
 * match (no wildcards, no subdomains), or an address the creator invited by name (an individual exception).
 */
export function domainLockAllows(
  lock: readonly string[] | null,
  email: string,
  invited: boolean,
): boolean {
  if (lock === null || lock.length === 0) return true;
  if (invited) return true;
  const domain = emailDomain(email);
  return domain !== '' && lock.includes(domain);
}

// ---------------------------------------------------------------- consent

/** Bumped whenever the optional-analytics wording changes; an older receipt then counts as no choice. */
export const CONSENT_POLICY_VERSION = 'viewer-analytics-v1';

export interface ConsentReceipt {
  analytics: boolean;
  policyVersion: string;
}

/**
 * Optional watch analytics (which videos a viewer opened, played and how far) are recorded only after the viewer
 * allowed them under the current policy. No receipt, a refusal or a receipt for an older policy all mean "do not
 * record". Access records (who verified, when, from which link) are essential and do not depend on it.
 */
export function analyticsAllowed(receipt: ConsentReceipt | null): boolean {
  return receipt?.analytics === true && receipt.policyVersion === CONSENT_POLICY_VERSION;
}

/**
 * Whether "No, thanks" deletes watch events already stored. A denial does: the consent module
 * writes the receipt, erases that viewer's watch rows, and the privacy copy says so.
 */
export function refusalErasesStoredEvents(): boolean {
  return true;
}

/** What the viewer's choice is under the current policy: null until they chose (unknown is not "no"). */
export function currentConsent(receipt: ConsentReceipt | null): boolean | null {
  return receipt && receipt.policyVersion === CONSENT_POLICY_VERSION ? receipt.analytics : null;
}

// ---------------------------------------------------------------- questions and meeting memory

export const QUESTION_MAX = 2000;
export const ANSWER_MAX = 4000;
/** Open questions one viewer may have on one link at a time. */
export const OPEN_QUESTIONS_PER_VIEWER = 20;

/** Questions (and resolutions) one viewer session may post per hour. */
export const QUESTIONS_PER_HOUR = 30;

/** Counts one question post against the viewer's hourly limit; throws `rate_limited` (429) beyond it. */
export async function enforceQuestionLimit(limiter: RateLimiter, viewerId: string): Promise<void> {
  const r = await limiter.hit(`viewer:questions:${viewerId}`, QUESTIONS_PER_HOUR, 60 * 60 * 1000);
  if (!r.allowed) {
    throw new AppError('rate_limited', 'Too many requests', { retryAfterMs: r.retryAfterMs });
  }
}

/** Allow posts one viewer may make per hour. A withdrawal is not counted. */
export const CONSENT_POSTS_PER_HOUR = 30;

/** Counts one allow against the viewer's hourly limit; throws `rate_limited` (429) beyond it. */
export async function enforceConsentLimit(limiter: RateLimiter, viewerId: string): Promise<void> {
  const r = await limiter.hit(`viewer:consent:${viewerId}`, CONSENT_POSTS_PER_HOUR, 60 * 60 * 1000);
  if (!r.allowed) {
    throw new AppError('rate_limited', 'Too many requests', { retryAfterMs: r.retryAfterMs });
  }
}

export const QUESTION_STATUSES = ['open', 'answered', 'resolved'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export interface BriefQuestion {
  id: string;
  askedBy: string;
  videoTitle: string | null;
  body: string;
  status: QuestionStatus;
  answer: string | null;
  createdAt: number;
}

export interface MeetingBrief {
  /** Nobody answered yet. */
  open: BriefQuestion[];
  /** Answered, the buyer has not confirmed it resolved. */
  awaitingConfirmation: BriefQuestion[];
  resolved: BriefQuestion[];
}

/** Questions grouped for the next meeting, oldest first within each group. */
export function meetingBrief(questions: readonly BriefQuestion[]): MeetingBrief {
  const sorted = [...questions].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
  return {
    open: sorted.filter((q) => q.status === 'open'),
    awaitingConfirmation: sorted.filter((q) => q.status === 'answered'),
    resolved: sorted.filter((q) => q.status === 'resolved'),
  };
}

/** One field, one line. A line break in a title must not look like another heading in the paste. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Plain text for pasting into meeting notes. Lists what is still unresolved; resolved items are only counted. */
export function meetingBriefText(title: string, brief: MeetingBrief): string {
  const line = (q: BriefQuestion) => {
    const who = oneLine(q.askedBy);
    const film = oneLine(q.videoTitle ?? '');
    const body = oneLine(q.body);
    const speaker = film === '' ? who : who === '' ? film : `${who} (${film})`;
    return speaker === '' ? `- ${body}` : `- ${speaker}: ${body}`;
  };
  const lines = [`Meeting brief: ${oneLine(title)}`, ''];
  lines.push(`Open questions (${brief.open.length})`);
  lines.push(...(brief.open.length > 0 ? brief.open.map(line) : ['- None']));
  lines.push('');
  lines.push(`Answered, awaiting buyer confirmation (${brief.awaitingConfirmation.length})`);
  lines.push(
    ...(brief.awaitingConfirmation.length > 0
      ? brief.awaitingConfirmation.flatMap((q) => [line(q), `  Answer: ${oneLine(q.answer ?? '')}`])
      : ['- None']),
  );
  lines.push('');
  lines.push(`Resolved: ${brief.resolved.length}`);
  return lines.join('\n');
}
