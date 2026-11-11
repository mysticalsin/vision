import {
  allowTransition,
  rejectTransition,
  type IllegalTransition,
  type TransitionResult,
} from './state-machine.js';

/**
 * In-memory version. The database columns are the legacy shape (`role`, `disabled_at`).
 * There is no version column.
 */
export const STAFF_ACCOUNT_STATE_VERSION = 1;

export const STAFF_ACCOUNT_STATUSES = [
  'active_admin',
  'active_member',
  'disabled_admin',
  'disabled_member',
  'unrecognized',
] as const;
export type StaffAccountStatus = (typeof STAFF_ACCOUNT_STATUSES)[number];

export type StaffAccountState = {
  version: typeof STAFF_ACCOUNT_STATE_VERSION;
  status: StaffAccountStatus;
};

export type StaffAccountEvent = {
  type: 'change';
  role?: 'admin' | 'member';
  disabled?: boolean;
  /**
   * Whether some other active admin exists. The writer evaluates this inside the same
   * UPDATE as the change. Passing false is the deny. Passing true is not a promise
   * that the row still has company when the statement runs.
   */
  anotherActiveAdmin: boolean;
};

export type StaffAccountEffect = 'deleteSessions' | 'revokeShares';

const MACHINE = 'staff-account';

type KnownStatus = Exclude<StaffAccountStatus, 'unrecognized'>;

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRole(value: unknown): value is 'admin' | 'member' {
  return value === 'admin' || value === 'member';
}

function at(status: StaffAccountStatus): StaffAccountState {
  return { version: STAFF_ACCOUNT_STATE_VERSION, status };
}

function roleOf(status: KnownStatus): 'admin' | 'member' {
  return status === 'active_admin' || status === 'disabled_admin' ? 'admin' : 'member';
}

function disabledOf(status: KnownStatus): boolean {
  return status === 'disabled_admin' || status === 'disabled_member';
}

function statusOf(role: 'admin' | 'member', disabled: boolean): KnownStatus {
  if (role === 'admin') return disabled ? 'disabled_admin' : 'active_admin';
  return disabled ? 'disabled_member' : 'active_member';
}

/**
 * A versioned state, or the legacy user columns. An unknown role is `unrecognized`
 * and is not written back.
 */
export function loadStaffAccount(stored: unknown): StaffAccountState {
  if (!stored || typeof stored !== 'object') return at('unrecognized');
  const record = stored as Record<string, unknown>;
  if (record.version !== undefined) {
    if (record.version !== STAFF_ACCOUNT_STATE_VERSION) return at('unrecognized');
    if (
      record.status === 'active_admin' ||
      record.status === 'active_member' ||
      record.status === 'disabled_admin' ||
      record.status === 'disabled_member' ||
      record.status === 'unrecognized'
    ) {
      return at(record.status);
    }
    return at('unrecognized');
  }
  if (isRole(record.role) && (record.disabledAt === null || finite(record.disabledAt))) {
    return at(statusOf(record.role, record.disabledAt !== null));
  }
  return at('unrecognized');
}

/**
 * One role and/or enabled change. Disabling asks for the session delete and the share revoke.
 * Enabling does not ask for those shares back. Leaving the last active admin is rejected
 * when `anotherActiveAdmin` is false. The caller still puts that predicate in the UPDATE.
 */
export function transitionStaffAccount(
  state: StaffAccountState,
  event: StaffAccountEvent,
): TransitionResult<StaffAccountState, StaffAccountEffect> {
  if (event.type !== 'change') {
    return rejectTransition(MACHINE, state.status, 'unknown', 'unknown account event');
  }
  if (state.status === 'unrecognized') {
    return rejectTransition(
      MACHINE,
      state.status,
      event.type,
      'unrecognised account is left as stored',
    );
  }
  const role = event.role ?? roleOf(state.status);
  const disabled = event.disabled === undefined ? disabledOf(state.status) : event.disabled;
  const leavesActiveAdmin = state.status === 'active_admin' && !(role === 'admin' && !disabled);
  if (leavesActiveAdmin && !event.anotherActiveAdmin) {
    return rejectTransition(
      MACHINE,
      state.status,
      event.type,
      'the last active admin stays an active admin',
    );
  }
  const effects: StaffAccountEffect[] =
    event.disabled === true ? ['deleteSessions', 'revokeShares'] : [];
  return allowTransition(at(statusOf(role, disabled)), effects);
}

export type StaffAccountPlan =
  | { ok: true; requiresAnotherAdmin: boolean; effects: readonly StaffAccountEffect[] }
  | { ok: false; rejected: IllegalTransition };

/**
 * What `changeUser` should do. The last-admin fact is not read here: the plan says whether
 * the UPDATE must require another active admin, and the statement evaluates that itself.
 */
export function planStaffAccountChange(
  stored: unknown,
  change: { role?: 'admin' | 'member'; disabled?: boolean },
): StaffAccountPlan {
  const state = loadStaffAccount(stored);
  const open = transitionStaffAccount(state, {
    type: 'change',
    ...change,
    anotherActiveAdmin: true,
  });
  const closed = transitionStaffAccount(state, {
    type: 'change',
    ...change,
    anotherActiveAdmin: false,
  });
  if (!open.ok) return { ok: false, rejected: open };
  return { ok: true, requiresAnotherAdmin: !closed.ok, effects: open.effects };
}
