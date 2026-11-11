import { describe, expect, it, vi } from 'vitest';
import { applyTransition, type TransitionLog } from './state-machine.js';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  SESSION_TOUCH_INTERVAL_MS,
  STAFF_SESSION_EVENTS,
  STAFF_SESSION_STATUSES,
  loadStaffSession,
  transitionStaffSession,
  type StaffSessionEvent,
  type StaffSessionState,
} from './staff-session.js';

const AT = 1_700_000_000_000;

function live(
  over: Partial<
    Pick<Extract<StaffSessionState, { status: 'live' }>, 'expiresAt' | 'lastSeenAt' | 'disabled'>
  > = {},
): Extract<StaffSessionState, { status: 'live' }> {
  return {
    version: 1,
    status: 'live',
    expiresAt: AT + SESSION_ABSOLUTE_MS,
    lastSeenAt: AT,
    disabled: false,
    ...over,
  };
}

function event(type: (typeof STAFF_SESSION_EVENTS)[number], now = AT): StaffSessionEvent {
  return type === 'resolve' ? { type, now } : { type };
}

describe('staff session', () => {
  it('accepts every pair except an unrecognised session', () => {
    let checked = 0;
    for (const status of STAFF_SESSION_STATUSES) {
      for (const type of STAFF_SESSION_EVENTS) {
        checked += 1;
        const state: StaffSessionState = status === 'live' ? live() : { version: 1, status };
        expect(transitionStaffSession(state, event(type)).ok, `${status} + ${type}`).toBe(
          status !== 'unrecognized',
        );
      }
    }
    expect(checked).toBe(STAFF_SESSION_STATUSES.length * STAFF_SESSION_EVENTS.length);
  });

  it('guard absolute: the session dies at expiresAt and lives one millisecond before', () => {
    // Last seen is recent, so this is the absolute bound and not the idle bound.
    const state = live({ lastSeenAt: AT + SESSION_ABSOLUTE_MS - 1000 });
    const before = transitionStaffSession(state, { type: 'resolve', now: state.expiresAt - 1 });
    const at = transitionStaffSession(state, { type: 'resolve', now: state.expiresAt });
    expect(before.ok && before.state.status).toBe('live');
    expect(at.ok && at.effects).toEqual(['delete']);
    if (at.ok) expect(at.state.status).toBe('closed');
  });

  it('guard idle: eight hours since last seen deletes, one millisecond earlier stays', () => {
    const state = live();
    const before = transitionStaffSession(state, {
      type: 'resolve',
      now: state.lastSeenAt + SESSION_IDLE_MS - 1,
    });
    const at = transitionStaffSession(state, {
      type: 'resolve',
      now: state.lastSeenAt + SESSION_IDLE_MS,
    });
    expect(before.ok && before.state.status).toBe('live');
    expect(at.ok && at.effects).toEqual(['delete']);
  });

  it('guard disabled: a disabled account is deleted even when the session is fresh', () => {
    const fresh = transitionStaffSession(live({ disabled: true }), { type: 'resolve', now: AT });
    const active = transitionStaffSession(live(), { type: 'resolve', now: AT });
    expect(fresh.ok && fresh.effects).toEqual(['delete']);
    expect(active.ok && active.effects).toEqual([]);
  });

  it('guard touch: last_seen moves at five minutes and not one millisecond earlier', () => {
    const state = live();
    const before = transitionStaffSession(state, {
      type: 'resolve',
      now: state.lastSeenAt + SESSION_TOUCH_INTERVAL_MS - 1,
    });
    const at = transitionStaffSession(state, {
      type: 'resolve',
      now: state.lastSeenAt + SESSION_TOUCH_INTERVAL_MS,
    });
    expect(before.ok && before.effects).toEqual([]);
    expect(at.ok && at.effects).toEqual(['touch']);
    if (at.ok && at.state.status === 'live') {
      expect(at.state.lastSeenAt).toBe(state.lastSeenAt + SESSION_TOUCH_INTERVAL_MS);
    }
  });

  it('a dead read asks for one delete, not a touch as well', () => {
    const state = live({ disabled: true, expiresAt: AT });
    const result = transitionStaffSession(state, { type: 'resolve', now: AT + SESSION_IDLE_MS });
    expect(result.ok && result.effects).toEqual(['delete']);
  });

  it('revoke closes a live session and a closed one', () => {
    expect(transitionStaffSession(live(), event('revoke')).ok).toBe(true);
    const again = transitionStaffSession({ version: 1, status: 'closed' }, event('revoke'));
    expect(again.ok && again.effects).toEqual(['delete']);
  });

  it('logs an unrecognised session and leaves it', () => {
    const state = loadStaffSession({ version: 2, status: 'live' });
    const log = vi.fn<TransitionLog>();
    const applied = applyTransition(state, transitionStaffSession(state, event('resolve')), log);
    expect(applied.state).toEqual(state);
    expect(applied.effects).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      'state.illegal',
      expect.objectContaining({ machine: 'staff-session', from: 'unrecognized', event: 'resolve' }),
    );
  });

  it('loads a legacy row, a versioned state, and rejects a bad one', () => {
    expect(loadStaffSession({ expiresAt: AT + 5, lastSeenAt: AT, disabledAt: null })).toEqual(
      live({ expiresAt: AT + 5 }),
    );
    const disabled = loadStaffSession({ expiresAt: AT + 5, lastSeenAt: AT, disabledAt: AT });
    expect(disabled.status === 'live' && disabled.disabled).toBe(true);
    expect(loadStaffSession(live())).toEqual(live());
    expect(loadStaffSession({ version: 1, status: 'closed' }).status).toBe('closed');
    expect(loadStaffSession({ version: 2, status: 'closed' }).status).toBe('unrecognized');
    expect(loadStaffSession(null).status).toBe('unrecognized');
    expect(loadStaffSession({ expiresAt: AT, lastSeenAt: AT }).status).toBe('unrecognized');
  });
});
