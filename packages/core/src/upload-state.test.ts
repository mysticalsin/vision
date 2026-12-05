import { describe, expect, it, vi } from 'vitest';
import { applyTransition, type TransitionLog } from './state-machine.js';
import {
  UPLOAD_STATUSES,
  loadUploadResume,
  transitionUpload,
  type UploadEvent,
  type UploadPhase,
  type UploadStatus,
} from './upload-state.js';

const EVENTS: readonly UploadEvent[] = [
  { type: 'queue' },
  { type: 'reject', reason: 'too big' },
  { type: 'start', slotFree: true },
  { type: 'start', slotFree: false },
  { type: 'partsSending' },
  { type: 'pause' },
  { type: 'resume' },
  { type: 'complete' },
  { type: 'succeed' },
  { type: 'fail', message: 'network' },
  { type: 'cancel' },
  { type: 'retry' },
];

function at(status: UploadStatus): UploadPhase {
  if (status === 'rejected') return { version: 1, status, reason: 'no' };
  if (status === 'error') return { version: 1, status, message: 'x' };
  return { version: 1, status };
}

function label(event: UploadEvent): string {
  if (event.type === 'start') return `start:${event.slotFree}`;
  return event.type;
}

type UploadOutcome = {
  status: UploadStatus;
  effects: readonly string[];
};

/**
 * Every legal row, including where it lands and what it asks the caller to do.
 * A missing row is illegal.
 */
function outcome(status: UploadStatus, event: UploadEvent): UploadOutcome | null {
  if (event.type === 'queue') return status === 'idle' ? { status: 'queued', effects: [] } : null;
  if (event.type === 'reject')
    return status === 'idle' ? { status: 'rejected', effects: [] } : null;
  if (event.type === 'start') {
    return event.slotFree && (status === 'idle' || status === 'queued')
      ? { status: 'starting', effects: [] }
      : null;
  }
  if (event.type === 'partsSending') {
    if (status === 'uploading') return { status: 'uploading', effects: [] };
    return status === 'starting' || status === 'paused' || status === 'completing'
      ? { status: 'uploading', effects: [] }
      : null;
  }
  if (event.type === 'pause') {
    return status === 'uploading' ? { status: 'paused', effects: ['abortPause'] } : null;
  }
  if (event.type === 'resume') {
    return status === 'paused' ? { status: 'uploading', effects: ['releasePause'] } : null;
  }
  if (event.type === 'complete') {
    return status === 'uploading' ? { status: 'completing', effects: [] } : null;
  }
  if (event.type === 'succeed') {
    return status === 'completing' ? { status: 'done', effects: ['forgetResume'] } : null;
  }
  if (event.type === 'fail') {
    return status === 'starting' ||
      status === 'uploading' ||
      status === 'paused' ||
      status === 'completing'
      ? { status: 'error', effects: [] }
      : null;
  }
  if (event.type === 'cancel') {
    if (status === 'done' || status === 'rejected') return null;
    if (status === 'cancelled') return { status: 'cancelled', effects: [] };
    return {
      status: 'cancelled',
      effects: ['abortCancel', 'forgetResume', 'deleteRemote'],
    };
  }
  return status === 'error' ? { status: 'queued', effects: [] } : null;
}

describe('upload phase', () => {
  it('accepts every legal pair and rejects the rest of the cross product', () => {
    let checked = 0;
    for (const status of UPLOAD_STATUSES) {
      for (const event of EVENTS) {
        checked += 1;
        const result = transitionUpload(at(status), event);
        const expected = outcome(status, event);
        expect(result.ok, `${status} + ${label(event)}`).toBe(expected !== null);
        if (result.ok && expected) {
          expect(result.state.status, `${status} + ${label(event)}`).toBe(expected.status);
          expect(result.effects, `${status} + ${label(event)}`).toEqual(expected.effects);
        } else if (!result.ok) {
          expect(result.machine).toBe('upload');
          expect(result.from).toBe(status);
        }
      }
    }
    expect(checked).toBe(UPLOAD_STATUSES.length * EVENTS.length);
  });

  it('rejects an unknown event instead of retrying it', () => {
    const result = transitionUpload(at('error'), {
      type: 'not-an-event',
    } as unknown as UploadEvent);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.event).toBe('unknown');
  });

  it('allows a start only when the queue has a free slot', () => {
    expect(transitionUpload(at('queued'), { type: 'start', slotFree: true }).ok).toBe(true);
    const denied = transitionUpload(at('queued'), { type: 'start', slotFree: false });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.reason).toMatch(/no free slot/);
    expect(transitionUpload(at('idle'), { type: 'start', slotFree: false }).ok).toBe(false);
  });

  it('pauses only while parts are sending, and logs the refusal', () => {
    const allowed = transitionUpload(at('uploading'), { type: 'pause' });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.effects).toEqual(['abortPause']);

    const starting = at('starting');
    const denied = transitionUpload(starting, { type: 'pause' });
    expect(denied.ok).toBe(false);
    const log = vi.fn<TransitionLog>();
    const applied = applyTransition(starting, denied, log);
    expect(applied.state).toEqual(starting);
    expect(applied.effects).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      'state.illegal',
      expect.objectContaining({ machine: 'upload', from: 'starting', event: 'pause' }),
    );
  });

  it('resumes only from paused, once, and does not release the pause twice', () => {
    const allowed = transitionUpload(at('paused'), { type: 'resume' });
    expect(allowed.ok).toBe(true);
    if (!allowed.ok) return;
    expect(allowed.state.status).toBe('uploading');
    expect(allowed.effects).toEqual(['releasePause']);
    expect(transitionUpload(allowed.state, { type: 'resume' }).ok).toBe(false);
    const again = transitionUpload(allowed.state, { type: 'partsSending' });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.effects).toEqual([]);
  });

  it('does not cancel a second time with another delete', () => {
    const again = transitionUpload(at('cancelled'), { type: 'cancel' });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.effects).toEqual([]);
  });
});

describe('upload resume record', () => {
  const legacy = { uploadId: 'U1', kind: 'final' as const, partSize: 8, videoId: 'V1' };

  it('loads a legacy record and a version-1 record, and leaves an unknown version stored', () => {
    expect(loadUploadResume(legacy)).toEqual({ version: 1, ...legacy });
    const current = { version: 1 as const, uploadId: 'U2', kind: 'source' as const, partSize: 4 };
    expect(loadUploadResume(current)).toEqual(current);
    const future = { version: 2, uploadId: 'U3', kind: 'final', partSize: 4 };
    expect(loadUploadResume(future)).toBeNull();
    expect(future).toEqual({ version: 2, uploadId: 'U3', kind: 'final', partSize: 4 });
    expect(loadUploadResume({ uploadId: '', kind: 'final', partSize: 4 })).toBeNull();
    expect(loadUploadResume(null)).toBeNull();
  });

  it('loads direct-to-R2 flags and part ETags, and rejects a malformed etag map', () => {
    const direct = {
      version: 1 as const,
      uploadId: 'U4',
      kind: 'final' as const,
      partSize: 8_388_608,
      directUpload: true,
      etags: { '1': '"abc"', '2': '"def"' },
    };
    expect(loadUploadResume(direct)).toEqual(direct);
    expect(
      loadUploadResume({
        uploadId: 'U5',
        kind: 'source',
        partSize: 4,
        directUpload: false,
      }),
    ).toEqual({
      version: 1,
      uploadId: 'U5',
      kind: 'source',
      partSize: 4,
      directUpload: false,
    });

    expect(loadUploadResume({ ...direct, etags: { '1': '"abc"', part: '"def"' } })).toBeNull();
    expect(loadUploadResume({ ...direct, etags: { '1': '' } })).toBeNull();
    expect(loadUploadResume({ ...direct, etags: ['"abc"'] })).toBeNull();
    expect(loadUploadResume({ ...direct, etags: null })).toBeNull();
    expect(loadUploadResume({ ...direct, directUpload: 'true' })).toBeNull();
  });
});
