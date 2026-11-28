import { allowTransition, rejectTransition, type TransitionResult } from './state-machine.js';

/** Not persisted. */
export const DATA_VIEW_VERSION = 1;

export type DataViewState =
  | { version: typeof DATA_VIEW_VERSION; status: 'loading' }
  | { version: typeof DATA_VIEW_VERSION; status: 'error'; message: string }
  | { version: typeof DATA_VIEW_VERSION; status: 'empty' }
  | { version: typeof DATA_VIEW_VERSION; status: 'success' };

export type DataViewEvent =
  | { type: 'settleLoading' }
  | { type: 'settleError'; message: string }
  | { type: 'settleEmpty' }
  | { type: 'settleSuccess' }
  | { type: 'settleStale' };

export const DATA_VIEW_STATUSES = ['loading', 'error', 'empty', 'success'] as const;
export type DataViewStatus = (typeof DATA_VIEW_STATUSES)[number];

const MACHINE = 'data-view';

export function initialDataView(): DataViewState {
  return { version: DATA_VIEW_VERSION, status: 'loading' };
}

function named(status: DataViewStatus): string {
  return status;
}

/**
 * One phase for a data screen. `settleStale` is legal only while a payload is already on screen
 * (`success` or `empty`): a later request in flight must not blank it, and must not invent figures.
 */
export function transitionDataView(
  state: DataViewState,
  event: DataViewEvent,
): TransitionResult<DataViewState> {
  switch (event.type) {
    case 'settleLoading':
      return allowTransition({ version: DATA_VIEW_VERSION, status: 'loading' });
    case 'settleError':
      return allowTransition({
        version: DATA_VIEW_VERSION,
        status: 'error',
        message: event.message,
      });
    case 'settleEmpty':
      return allowTransition({ version: DATA_VIEW_VERSION, status: 'empty' });
    case 'settleSuccess':
      return allowTransition({ version: DATA_VIEW_VERSION, status: 'success' });
    case 'settleStale':
      if (state.status === 'success' || state.status === 'empty') return allowTransition(state);
      return rejectTransition(
        MACHINE,
        named(state.status),
        'settleStale',
        'nothing is on screen to keep',
      );
    default:
      return rejectTransition(MACHINE, named(state.status), 'unknown', 'unknown data-view event');
  }
}

export interface AnalyticsViewInput {
  hasData: boolean;
  isError: boolean;
  message: string;
  /** The selected window is still in flight and the previous payload is what is drawn. */
  placeholder: boolean;
}

/**
 * Analytics event for one query snapshot.
 * A loaded window is `settleSuccess` even when every total is zero: the empty copy lives in the
 * lists, and a zero window is not a load failure. `settleEmpty` is not used for this page.
 * `settleStale` is used only when a payload phase is already showing and a later window is in flight.
 */
export function analyticsViewEvent(
  input: AnalyticsViewInput,
  previous: DataViewState,
): DataViewEvent {
  // A failed request is an error even when an older payload is still in memory.
  // Otherwise the page keeps showing those figures as if the refresh had succeeded.
  if (input.isError) return { type: 'settleError', message: input.message };
  if (!input.hasData) return { type: 'settleLoading' };
  if (input.placeholder && (previous.status === 'success' || previous.status === 'empty')) {
    return { type: 'settleStale' };
  }
  return { type: 'settleSuccess' };
}
