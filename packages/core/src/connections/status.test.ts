import { describe, expect, it } from 'vitest';
import { applyTransition } from '../state-machine.js';
import {
  CONNECTION_STATUS_LABELS,
  transitionConnection,
  type ConnectionEvent,
  type ConnectionStatus,
} from './status.js';

const STATUSES: readonly ConnectionStatus[] = [
  'not_connected',
  'connected',
  'connection_error',
  'expired_credentials',
  'disabled',
];

const TESTABLE: readonly ConnectionStatus[] = [
  'not_connected',
  'connected',
  'connection_error',
  'expired_credentials',
];

function accept(from: ConnectionStatus | null, event: ConnectionEvent, to: ConnectionStatus) {
  const result = transitionConnection(from, event);
  expect(result.ok, `${String(from)} + ${event.type}`).toBe(true);
  if (result.ok) expect(result.state).toBe(to);
}

function reject(from: ConnectionStatus | null, event: ConnectionEvent) {
  const result = transitionConnection(from, event);
  expect(result.ok, `${String(from)} + ${event.type}`).toBe(false);
  const kept = applyTransition(from, result);
  expect(kept.state).toBe(from);
  expect(kept.effects).toEqual([]);
}

describe('connection status', () => {
  it('labels the five states with the words on the card', () => {
    expect(CONNECTION_STATUS_LABELS).toEqual({
      not_connected: 'Not connected',
      connected: 'Connected',
      connection_error: 'Connection error',
      expired_credentials: 'Expired credentials',
      disabled: 'Disabled',
    });
  });

  it('create with active is Not connected, and inactive is Disabled', () => {
    accept(null, { type: 'create', active: true }, 'not_connected');
    accept(null, { type: 'create', active: false }, 'disabled');
    for (const status of STATUSES) reject(status, { type: 'create', active: true });
  });

  it('disable and enable follow the table, and a second move of the same kind is rejected', () => {
    for (const status of STATUSES) {
      if (status === 'disabled') reject(status, { type: 'disable' });
      else accept(status, { type: 'disable' }, 'disabled');
    }
    accept('disabled', { type: 'enable' }, 'not_connected');
    for (const status of STATUSES) {
      if (status !== 'disabled') reject(status, { type: 'enable' });
    }
  });

  it('replacing the credential returns to Not connected, and leaves Disabled disabled', () => {
    for (const status of STATUSES) {
      accept(
        status,
        { type: 'replace_credential' },
        status === 'disabled' ? 'disabled' : 'not_connected',
      );
    }
    reject(null, { type: 'replace_credential' });
  });

  it('a test moves the three working states, and a repeat test from Connected', () => {
    for (const status of TESTABLE) {
      accept(status, { type: 'test_succeeded' }, 'connected');
      accept(status, { type: 'test_unauthenticated' }, 'expired_credentials');
      accept(status, { type: 'test_failed' }, 'connection_error');
    }
  });

  it('changing the server URL returns a live connection to Not connected and leaves Disabled', () => {
    for (const status of STATUSES) {
      accept(
        status,
        { type: 'server_url_changed' },
        status === 'disabled' ? 'disabled' : 'not_connected',
      );
    }
  });

  it('losing the allowlist origin is a connection error, and Disabled stays disabled', () => {
    for (const status of STATUSES) {
      accept(
        status,
        { type: 'origin_disallowed' },
        status === 'disabled' ? 'disabled' : 'connection_error',
      );
    }
  });

  it('rejects every test while disabled and does not change the state', () => {
    reject('disabled', { type: 'test_succeeded' });
    reject('disabled', { type: 'test_unauthenticated' });
    reject('disabled', { type: 'test_failed' });
    reject(null, { type: 'test_succeeded' });
    reject(null, { type: 'disable' });
    reject(null, { type: 'enable' });
  });
});
