import { allowTransition, rejectTransition, type TransitionResult } from './state-machine.js';

/** Not a separate column. The stored status string is the legacy form; version 1 is the in-memory shape. */
export const BRIEF_STATE_VERSION = 1;

export const BRIEF_STATUSES = ['draft', 'released'] as const;
export type BriefStatus = (typeof BRIEF_STATUSES)[number];

export interface BriefState {
  version: typeof BRIEF_STATE_VERSION;
  status: BriefStatus;
}

export type BriefEvent =
  { type: 'edit'; actor: 'buyer' } | { type: 'release'; actor: 'staff' | 'buyer' };

const MACHINE = 'brief';

function isStatus(value: unknown): value is BriefStatus {
  return typeof value === 'string' && (BRIEF_STATUSES as readonly string[]).includes(value);
}

/**
 * A known status loads as itself. Anything else loads as `draft`, so a corrupt row cannot look released.
 * Nothing is written back here.
 */
export function loadBriefStatus(stored: unknown): BriefState {
  if (isStatus(stored)) return { version: BRIEF_STATE_VERSION, status: stored };
  if (stored && typeof stored === 'object') {
    const record = stored as { version?: unknown; status?: unknown };
    if (record.version === BRIEF_STATE_VERSION && isStatus(record.status)) {
      return { version: BRIEF_STATE_VERSION, status: record.status };
    }
  }
  return { version: BRIEF_STATE_VERSION, status: 'draft' };
}

/** The buyer edits while the brief is a draft. Staff are the only writer of `released`, and only once. */
export function transitionBrief(
  state: BriefState,
  event: BriefEvent,
): TransitionResult<BriefState> {
  if (event.type === 'edit') {
    if (state.status !== 'draft') {
      return rejectTransition(MACHINE, state.status, 'edit', 'a released brief is not edited here');
    }
    if (event.actor !== 'buyer') {
      return rejectTransition(MACHINE, state.status, 'edit', 'only the buyer edits the draft');
    }
    return allowTransition({ version: BRIEF_STATE_VERSION, status: 'draft' });
  }
  if (event.actor !== 'staff') {
    return rejectTransition(MACHINE, state.status, 'release', 'a buyer cannot release');
  }
  if (state.status !== 'draft') {
    return rejectTransition(MACHINE, state.status, 'release', 'a brief is released once');
  }
  return allowTransition({ version: BRIEF_STATE_VERSION, status: 'released' });
}
