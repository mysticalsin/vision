import { allowTransition, rejectTransition, type TransitionResult } from '../state-machine.js';

/** Stored connection status. The card shows `CONNECTION_STATUS_LABELS`. */
export const CONNECTION_STATUSES = [
  'not_connected',
  'connected',
  'connection_error',
  'expired_credentials',
  'disabled',
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const CONNECTION_STATUS_LABELS: Readonly<Record<ConnectionStatus, string>> = {
  not_connected: 'Not connected',
  connected: 'Connected',
  connection_error: 'Connection error',
  expired_credentials: 'Expired credentials',
  disabled: 'Disabled',
};

export type ConnectionEvent =
  | { type: 'create'; active: boolean }
  | { type: 'disable' }
  | { type: 'enable' }
  | { type: 'replace_credential' }
  | { type: 'test_succeeded' }
  | { type: 'test_unauthenticated' }
  | { type: 'test_failed' }
  | { type: 'server_url_changed' }
  | { type: 'origin_disallowed' };

const MACHINE = 'connection';

/** States a test may run from. Connected is included so a second test is the same three outcomes. */
const TESTABLE: ReadonlySet<ConnectionStatus> = new Set([
  'not_connected',
  'connected',
  'connection_error',
  'expired_credentials',
]);

/**
 * Connection status. `from` is null only for `create`. Illegal moves are rejected and do not change
 * the stored status. A repeat test from Connected uses the same three outcomes as the first test.
 */
export function transitionConnection(
  from: ConnectionStatus | null,
  event: ConnectionEvent,
): TransitionResult<ConnectionStatus> {
  if (event.type === 'create') {
    if (from !== null) {
      return rejectTransition(MACHINE, from, event.type, 'a connection is created once');
    }
    return allowTransition(event.active ? 'not_connected' : 'disabled');
  }
  if (from === null) {
    return rejectTransition(MACHINE, 'absent', event.type, 'there is no connection to change');
  }
  switch (event.type) {
    case 'disable':
      if (from === 'disabled') {
        return rejectTransition(MACHINE, from, event.type, 'the connection is already disabled');
      }
      return allowTransition('disabled');
    case 'enable':
      if (from !== 'disabled') {
        return rejectTransition(
          MACHINE,
          from,
          event.type,
          'only a disabled connection can be enabled',
        );
      }
      return allowTransition('not_connected');
    case 'replace_credential':
      return allowTransition(from === 'disabled' ? 'disabled' : 'not_connected');
    case 'server_url_changed':
      return allowTransition(from === 'disabled' ? 'disabled' : 'not_connected');
    case 'origin_disallowed':
      return allowTransition(from === 'disabled' ? 'disabled' : 'connection_error');
    case 'test_succeeded':
    case 'test_unauthenticated':
    case 'test_failed':
      if (from === 'disabled') {
        return rejectTransition(
          MACHINE,
          from,
          event.type,
          'enable the connection before testing it',
        );
      }
      if (!TESTABLE.has(from)) {
        return rejectTransition(
          MACHINE,
          from,
          event.type,
          'the connection cannot be tested from here',
        );
      }
      if (event.type === 'test_succeeded') return allowTransition('connected');
      if (event.type === 'test_unauthenticated') return allowTransition('expired_credentials');
      return allowTransition('connection_error');
    default: {
      const neverEvent: never = event;
      return rejectTransition(MACHINE, from, String(neverEvent), 'unknown event');
    }
  }
}
