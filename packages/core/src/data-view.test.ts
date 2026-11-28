import { describe, expect, it, vi } from 'vitest';
import {
  DATA_VIEW_STATUSES,
  analyticsViewEvent,
  initialDataView,
  transitionDataView,
  type DataViewEvent,
  type DataViewState,
  type DataViewStatus,
} from './data-view.js';
import { applyTransition, type TransitionLog } from './state-machine.js';

function at(status: DataViewStatus): DataViewState {
  if (status === 'error') return { version: 1, status: 'error', message: 'earlier' };
  return { version: 1, status };
}

const events: readonly DataViewEvent[] = [
  { type: 'settleLoading' },
  { type: 'settleError', message: 'down' },
  { type: 'settleEmpty' },
  { type: 'settleSuccess' },
  { type: 'settleStale' },
];

function legal(status: DataViewStatus, event: DataViewEvent): boolean {
  if (event.type !== 'settleStale') return true;
  return status === 'success' || status === 'empty';
}

describe('data-view phase', () => {
  it('accepts every legal pair and rejects the rest of the cross product', () => {
    let checked = 0;
    for (const status of DATA_VIEW_STATUSES) {
      for (const event of events) {
        checked += 1;
        const result = transitionDataView(at(status), event);
        expect(result.ok, `${status} + ${event.type}`).toBe(legal(status, event));
        if (result.ok && event.type === 'settleError') {
          expect(result.state).toEqual({ version: 1, status: 'error', message: 'down' });
        }
        if (result.ok && event.type === 'settleStale') {
          expect(result.state.status).toBe(status);
        }
        if (!result.ok) {
          expect(result.event).toBe('settleStale');
          expect(result.reason).toBe('nothing is on screen to keep');
        }
      }
    }
    expect(checked).toBe(DATA_VIEW_STATUSES.length * events.length);
  });

  it('guard retainPayload: stale is allowed on success and empty, denied on loading and error', () => {
    expect(transitionDataView(at('success'), { type: 'settleStale' }).ok).toBe(true);
    expect(transitionDataView(at('empty'), { type: 'settleStale' }).ok).toBe(true);
    expect(transitionDataView(at('loading'), { type: 'settleStale' }).ok).toBe(false);
    expect(transitionDataView(at('error'), { type: 'settleStale' }).ok).toBe(false);
  });

  it('a failed request with no payload replaces success, so the error is not hidden', () => {
    const result = transitionDataView(at('success'), { type: 'settleError', message: 'down' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.state).toEqual({ version: 1, status: 'error', message: 'down' });
  });

  it('logs a stale settle when nothing is showing and keeps loading', () => {
    const log = vi.fn<TransitionLog>();
    const previous = at('loading');
    const applied = applyTransition(
      previous,
      transitionDataView(previous, { type: 'settleStale' }),
      log,
    );
    expect(applied.state).toEqual(previous);
    expect(log).toHaveBeenCalledWith(
      'state.illegal',
      expect.objectContaining({ machine: 'data-view', event: 'settleStale' }),
    );
  });

  it('regression: an analytics window of zeros is success, and a failure with no payload is an error', () => {
    const zeros = analyticsViewEvent(
      { hasData: true, isError: false, message: '', placeholder: false },
      initialDataView(),
    );
    expect(zeros).toEqual({ type: 'settleSuccess' });
    const failed = analyticsViewEvent(
      { hasData: false, isError: true, message: 'Analytics is unavailable.', placeholder: false },
      at('success'),
    );
    expect(failed).toEqual({ type: 'settleError', message: 'Analytics is unavailable.' });
    const failedWithLeftover = analyticsViewEvent(
      { hasData: true, isError: true, message: 'Analytics is unavailable.', placeholder: false },
      at('success'),
    );
    expect(failedWithLeftover).toEqual({
      type: 'settleError',
      message: 'Analytics is unavailable.',
    });
    const failedSwitch = analyticsViewEvent(
      { hasData: true, isError: true, message: 'Analytics is unavailable.', placeholder: true },
      at('success'),
    );
    expect(failedSwitch).toEqual({ type: 'settleError', message: 'Analytics is unavailable.' });
    const inFlight = analyticsViewEvent(
      { hasData: true, isError: false, message: '', placeholder: true },
      at('success'),
    );
    expect(inFlight).toEqual({ type: 'settleStale' });
    const phase = transitionDataView(at('success'), inFlight);
    expect(phase.ok).toBe(true);
    if (phase.ok) expect(phase.state.status).toBe('success');
  });
});
