import { describe, expect, it, vi } from 'vitest';
import { applyTransition, type TransitionLog } from './state-machine.js';
import {
  STAFF_ACCOUNT_STATUSES,
  loadStaffAccount,
  planStaffAccountChange,
  transitionStaffAccount,
  type StaffAccountEvent,
  type StaffAccountState,
  type StaffAccountStatus,
} from './staff-account.js';

const ROLES = [undefined, 'admin', 'member'] as const;
const DISABLED = [undefined, true, false] as const;
const GUARDS = [true, false] as const;

type Known = Exclude<StaffAccountStatus, 'unrecognized'>;

function at(status: StaffAccountStatus): StaffAccountState {
  return { version: 1, status };
}

function roleOf(status: Known): 'admin' | 'member' {
  return status === 'active_admin' || status === 'disabled_admin' ? 'admin' : 'member';
}

function disabledOf(status: Known): boolean {
  return status === 'disabled_admin' || status === 'disabled_member';
}

function statusOf(role: 'admin' | 'member', disabled: boolean): Known {
  if (role === 'admin') return disabled ? 'disabled_admin' : 'active_admin';
  return disabled ? 'disabled_member' : 'active_member';
}

/** The spec the reducer is checked against. Null means the move is illegal. */
function expectStatus(
  status: StaffAccountStatus,
  event: StaffAccountEvent,
): StaffAccountStatus | null {
  if (status === 'unrecognized') return null;
  const role = event.role ?? roleOf(status);
  const disabled = event.disabled === undefined ? disabledOf(status) : event.disabled;
  const leaves = status === 'active_admin' && !(role === 'admin' && !disabled);
  if (leaves && !event.anotherActiveAdmin) return null;
  return statusOf(role, disabled);
}

describe('staff account', () => {
  it('accepts every legal change and rejects the rest of the cross product', () => {
    let checked = 0;
    for (const status of STAFF_ACCOUNT_STATUSES) {
      for (const role of ROLES) {
        for (const disabled of DISABLED) {
          for (const anotherActiveAdmin of GUARDS) {
            checked += 1;
            const event: StaffAccountEvent = {
              type: 'change',
              ...(role === undefined ? {} : { role }),
              ...(disabled === undefined ? {} : { disabled }),
              anotherActiveAdmin,
            };
            const result = transitionStaffAccount(at(status), event);
            const next = expectStatus(status, event);
            expect(result.ok, `${status} ${role} ${String(disabled)} ${anotherActiveAdmin}`).toBe(
              next !== null,
            );
            if (result.ok && next !== null) {
              expect(result.state.status).toBe(next);
              expect(result.effects).toEqual(
                disabled === true ? ['deleteSessions', 'revokeShares'] : [],
              );
            }
          }
        }
      }
    }
    expect(checked).toBe(
      STAFF_ACCOUNT_STATUSES.length * ROLES.length * DISABLED.length * GUARDS.length,
    );
  });

  it('guard last admin: demoting or disabling the last active admin is refused, and allowed when another exists', () => {
    const demote: StaffAccountEvent = { type: 'change', role: 'member', anotherActiveAdmin: false };
    const disable: StaffAccountEvent = {
      type: 'change',
      disabled: true,
      anotherActiveAdmin: false,
    };
    expect(transitionStaffAccount(at('active_admin'), demote).ok).toBe(false);
    expect(transitionStaffAccount(at('active_admin'), disable).ok).toBe(false);
    expect(
      transitionStaffAccount(at('active_admin'), { ...demote, anotherActiveAdmin: true }).ok,
    ).toBe(true);
    const allowed = transitionStaffAccount(at('active_admin'), {
      ...disable,
      anotherActiveAdmin: true,
    });
    expect(allowed.ok && allowed.effects).toEqual(['deleteSessions', 'revokeShares']);
    expect(transitionStaffAccount(at('active_member'), disable).ok).toBe(true);
    expect(transitionStaffAccount(at('disabled_admin'), demote).ok).toBe(true);
  });

  it('disabling revokes and deletes; enabling does not restore either', () => {
    const disable = transitionStaffAccount(at('active_member'), {
      type: 'change',
      disabled: true,
      anotherActiveAdmin: true,
    });
    const enable = transitionStaffAccount(at('disabled_member'), {
      type: 'change',
      disabled: false,
      anotherActiveAdmin: true,
    });
    expect(disable.ok && disable.state.status).toBe('disabled_member');
    expect(disable.ok && disable.effects).toEqual(['deleteSessions', 'revokeShares']);
    expect(enable.ok && enable.state.status).toBe('active_member');
    expect(enable.ok && enable.effects).toEqual([]);
  });

  it('logs a refused last-admin change and leaves the account', () => {
    const state = at('active_admin');
    const log = vi.fn<TransitionLog>();
    const applied = applyTransition(
      state,
      transitionStaffAccount(state, { type: 'change', role: 'member', anotherActiveAdmin: false }),
      log,
    );
    expect(applied.state).toEqual(state);
    expect(applied.effects).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      'state.illegal',
      expect.objectContaining({ machine: 'staff-account', from: 'active_admin', event: 'change' }),
    );
  });

  it('loads a legacy user and a versioned state, and rejects a bad role', () => {
    expect(loadStaffAccount({ role: 'admin', disabledAt: null })).toEqual(at('active_admin'));
    expect(loadStaffAccount({ role: 'member', disabledAt: 5 })).toEqual(at('disabled_member'));
    expect(loadStaffAccount(at('disabled_admin'))).toEqual(at('disabled_admin'));
    expect(loadStaffAccount({ version: 2, status: 'active_admin' }).status).toBe('unrecognized');
    expect(loadStaffAccount({ role: 'owner', disabledAt: null }).status).toBe('unrecognized');
    expect(loadStaffAccount(null).status).toBe('unrecognized');
  });

  it('asks the writer for another admin only when the closed guard rejects', () => {
    const demote = planStaffAccountChange({ role: 'admin', disabledAt: null }, { role: 'member' });
    const disable = planStaffAccountChange(
      { role: 'member', disabledAt: null },
      { disabled: true },
    );
    const enable = planStaffAccountChange({ role: 'member', disabledAt: 5 }, { disabled: false });
    expect(demote.ok && demote.requiresAnotherAdmin).toBe(true);
    expect(disable.ok && disable.requiresAnotherAdmin).toBe(false);
    expect(enable.ok && enable.effects).toEqual([]);
    expect(enable.ok && enable.requiresAnotherAdmin).toBe(false);
  });
});
