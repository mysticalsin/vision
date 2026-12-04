import { allowTransition, rejectTransition, type TransitionResult } from './state-machine.js';

/** Not persisted. */
export const PLAYER_ENGINE_VERSION = 1;

export const PLAYER_ERROR_KINDS = [
  'network',
  'grant',
  'unavailable',
  'blocked',
  'media',
  'unsupported',
] as const;
export type PlayerErrorKind = (typeof PLAYER_ERROR_KINDS)[number];

export interface PlayerLevel {
  index: number;
  height: number;
  bitrate: number;
}

interface PlayerEngineData {
  levels: readonly PlayerLevel[];
  chosen: number;
  active: number;
}

export type PlayerEngineState = { version: typeof PLAYER_ENGINE_VERSION } & PlayerEngineData &
  ({ status: 'loading' } | { status: 'ready' } | { status: 'error'; error: PlayerErrorKind });

export type PlayerEngineEvent =
  | { type: 'reset' }
  | { type: 'manifest'; levels: readonly PlayerLevel[] }
  | { type: 'level'; active: number }
  | { type: 'choose'; chosen: number }
  | { type: 'fail'; error: PlayerErrorKind }
  | { type: 'unsupported' };

export const PLAYER_ENGINE_STATUSES = ['loading', 'ready', 'error'] as const;
export type PlayerEngineStatus = (typeof PLAYER_ENGINE_STATUSES)[number];

const MACHINE = 'player-engine';

const EMPTY: PlayerEngineData = { levels: [], chosen: -1, active: -1 };

export function initialPlayerEngine(): PlayerEngineState {
  return { version: PLAYER_ENGINE_VERSION, status: 'loading', ...EMPTY };
}

function dataOf(state: PlayerEngineState): PlayerEngineData {
  return { levels: state.levels, chosen: state.chosen, active: state.active };
}

function chooseAllowed(state: PlayerEngineState, chosen: number): boolean {
  if (chosen === -1) return true;
  return state.levels.some((level) => level.index === chosen);
}

/**
 * Loading, ready, or a failure. A manifest after a failure is rejected: the overlay stays until
 * `reset` (retry or a new source). `unsupported` is only legal before the stream is ready.
 */
export function transitionPlayerEngine(
  state: PlayerEngineState,
  event: PlayerEngineEvent,
): TransitionResult<PlayerEngineState> {
  if (event.type === 'reset') return allowTransition(initialPlayerEngine());

  if (event.type === 'manifest') {
    if (state.status === 'error') {
      return rejectTransition(
        MACHINE,
        'error',
        'manifest',
        'a failure stays on screen until retry',
      );
    }
    return allowTransition({
      version: PLAYER_ENGINE_VERSION,
      status: 'ready',
      ...dataOf(state),
      levels: event.levels,
    });
  }

  if (event.type === 'level') {
    return allowTransition({ ...state, active: event.active });
  }

  if (event.type === 'choose') {
    if (!chooseAllowed(state, event.chosen)) {
      return rejectTransition(MACHINE, state.status, 'choose', 'that rendition is not in the list');
    }
    return allowTransition({ ...state, chosen: event.chosen });
  }

  if (event.type === 'fail') {
    return allowTransition({
      ...dataOf(state),
      version: PLAYER_ENGINE_VERSION,
      status: 'error',
      error: event.error,
    });
  }

  if (state.status !== 'loading') {
    return rejectTransition(
      MACHINE,
      state.status,
      'unsupported',
      'support is decided before the stream is ready',
    );
  }
  return allowTransition({
    version: PLAYER_ENGINE_VERSION,
    status: 'error',
    error: 'unsupported',
    ...EMPTY,
  });
}
