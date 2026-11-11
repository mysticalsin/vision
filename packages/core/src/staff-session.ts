import { allowTransition, rejectTransition, type TransitionResult } from './state-machine.js';

/** Signed out after this long without a request. */
export const SESSION_IDLE_MS = 8 * 60 * 60 * 1000;
/** Signed out this long after sign-in, however active. */
export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
/** `last_seen_at` is written at most this often, so reads do not become writes. */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * In-memory version. The database row is the legacy shape (`expiresAt`, `lastSeenAt`, `disabledAt`).
 * There is no version column.
 */
export const STAFF_SESSION_STATE_VERSION = 1;

export const STAFF_SESSION_STATUSES = ['live', 'closed', 'unrecognized'] as const;
export type StaffSessionStatus = (typeof STAFF_SESSION_STATUSES)[number];

export type StaffSessionState =
  | {
      version: typeof STAFF_SESSION_STATE_VERSION;
      status: 'live';
      expiresAt: number;
      lastSeenAt: number;
      disabled: boolean;
    }
  | { version: typeof STAFF_SESSION_STATE_VERSION; status: 'closed' }
  | { version: typeof STAFF_SESSION_STATE_VERSION; status: 'unrecognized' };

export type StaffSessionEvent = { type: 'resolve'; now: number } | { type: 'revoke' };

export const STAFF_SESSION_EVENTS = ['resolve', 'revoke'] as const;

export type StaffSessionEffect = 'delete' | 'touch';

const MACHINE = 'staff-session';

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function live(expiresAt: number, lastSeenAt: number, disabled: boolean): StaffSessionState {
  return {
    version: STAFF_SESSION_STATE_VERSION,
    status: 'live',
    expiresAt,
    lastSeenAt,
    disabled,
  };
}

const closed = (): StaffSessionState => ({
  version: STAFF_SESSION_STATE_VERSION,
  status: 'closed',
});

const unrecognized = (): StaffSessionState => ({
  version: STAFF_SESSION_STATE_VERSION,
  status: 'unrecognized',
});

/**
 * A versioned state, or the legacy session row plus the user's `disabledAt`.
 * A malformed row is `unrecognized` and is not written back.
 */
export function loadStaffSession(stored: unknown): StaffSessionState {
  if (!stored || typeof stored !== 'object') return unrecognized();
  const record = stored as Record<string, unknown>;
  if (record.version !== undefined) {
    if (record.version !== STAFF_SESSION_STATE_VERSION) return unrecognized();
    if (record.status === 'closed') return closed();
    if (
      record.status === 'live' &&
      finite(record.expiresAt) &&
      finite(record.lastSeenAt) &&
      typeof record.disabled === 'boolean'
    ) {
      return live(record.expiresAt, record.lastSeenAt, record.disabled);
    }
    return unrecognized();
  }
  if (
    finite(record.expiresAt) &&
    finite(record.lastSeenAt) &&
    (record.disabledAt === null || finite(record.disabledAt))
  ) {
    return live(record.expiresAt, record.lastSeenAt, record.disabledAt !== null);
  }
  return unrecognized();
}

/**
 * One read or one revoke of a loaded session.
 * A dead read (absolute expiry, idle timeout, or a disabled account) asks for a delete.
 * A live read past the touch interval asks for one touch. Sign-out is a revoke.
 * The cookie shape and an unknown hash never reach here: there is no row to load.
 */
export function transitionStaffSession(
  state: StaffSessionState,
  event: StaffSessionEvent,
): TransitionResult<StaffSessionState, StaffSessionEffect> {
  if (state.status === 'unrecognized') {
    return rejectTransition(
      MACHINE,
      state.status,
      event.type,
      'unrecognised session is left as stored',
    );
  }
  if (event.type === 'revoke') return allowTransition(closed(), ['delete']);
  if (event.type !== 'resolve') {
    return rejectTransition(MACHINE, state.status, 'unknown', 'unknown session event');
  }
  if (state.status === 'closed') return allowTransition(state);

  const idle = event.now - state.lastSeenAt >= SESSION_IDLE_MS;
  const absolute = event.now >= state.expiresAt;
  if (idle || absolute || state.disabled) return allowTransition(closed(), ['delete']);
  if (event.now - state.lastSeenAt >= SESSION_TOUCH_INTERVAL_MS) {
    return allowTransition({ ...state, lastSeenAt: event.now }, ['touch']);
  }
  return allowTransition(state);
}
