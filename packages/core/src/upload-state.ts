import { allowTransition, rejectTransition, type TransitionResult } from './state-machine.js';

/** In-memory version of an upload's phase. A bare status string is the legacy value. */
export const UPLOAD_PHASE_VERSION = 1;

/** Version written onto a new resume record. A record with no version is the legacy shape. */
export const UPLOAD_RESUME_VERSION = 1;

export const UPLOAD_STATUSES = [
  'idle',
  'queued',
  'rejected',
  'starting',
  'uploading',
  'paused',
  'completing',
  'done',
  'error',
  'cancelled',
] as const;
export type UploadStatus = (typeof UPLOAD_STATUSES)[number];

export type UploadPhase =
  | {
      version: typeof UPLOAD_PHASE_VERSION;
      status: Exclude<UploadStatus, 'rejected' | 'error'>;
    }
  | { version: typeof UPLOAD_PHASE_VERSION; status: 'rejected'; reason: string }
  | { version: typeof UPLOAD_PHASE_VERSION; status: 'error'; message: string };

export type UploadEvent =
  | { type: 'queue' }
  | { type: 'reject'; reason: string }
  | { type: 'start'; slotFree: boolean }
  | { type: 'partsSending' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'complete' }
  | { type: 'succeed' }
  | { type: 'fail'; message: string }
  | { type: 'cancel' }
  | { type: 'retry' };

export const UPLOAD_EVENTS = [
  'queue',
  'reject',
  'start',
  'partsSending',
  'pause',
  'resume',
  'complete',
  'succeed',
  'fail',
  'cancel',
  'retry',
] as const;

/** What the caller does after a legal move. The reducer does not touch the network or the clock. */
export type UploadEffect =
  'abortPause' | 'releasePause' | 'abortCancel' | 'forgetResume' | 'deleteRemote';

const MACHINE = 'upload';

const PLAIN: readonly UploadStatus[] = [
  'idle',
  'queued',
  'starting',
  'uploading',
  'paused',
  'completing',
  'done',
  'cancelled',
];

export function initialUploadPhase(): UploadPhase {
  return { version: UPLOAD_PHASE_VERSION, status: 'idle' };
}

function plain(status: Exclude<UploadStatus, 'rejected' | 'error'>): UploadPhase {
  return { version: UPLOAD_PHASE_VERSION, status };
}

function isPlain(value: unknown): value is Exclude<UploadStatus, 'rejected' | 'error'> {
  return typeof value === 'string' && (PLAIN as readonly string[]).includes(value);
}

/** A status string the queue already holds, with the reason or message it stored beside it. */
export function uploadPhaseFromStatus(status: string, detail = ''): UploadPhase {
  return phaseFromStatus(status, detail);
}

function phaseFromStatus(status: string, detail: string): UploadPhase {
  if (status === 'rejected')
    return { version: UPLOAD_PHASE_VERSION, status: 'rejected', reason: detail };
  if (status === 'error')
    return { version: UPLOAD_PHASE_VERSION, status: 'error', message: detail };
  if (isPlain(status)) return plain(status);
  return initialUploadPhase();
}

export interface StoredUploadResume {
  version: typeof UPLOAD_RESUME_VERSION;
  uploadId: string;
  kind: 'final' | 'source';
  partSize: number;
  videoId?: string;
  directUpload?: boolean;
  /** Part number -> ETag recorded by the client for direct-to-R2 uploads. */
  etags?: Record<string, string>;
}

/**
 * A version-1 resume record, or a legacy record that has the same fields and no version.
 * Any other version or shape is not a resume. This does not delete or rewrite the stored value.
 */
export function loadUploadResume(stored: unknown): StoredUploadResume | null {
  if (!stored || typeof stored !== 'object') return null;
  const record = stored as {
    version?: unknown;
    uploadId?: unknown;
    kind?: unknown;
    partSize?: unknown;
    videoId?: unknown;
    directUpload?: unknown;
    etags?: unknown;
  };
  if (record.version !== undefined && record.version !== UPLOAD_RESUME_VERSION) return null;
  if (typeof record.uploadId !== 'string' || record.uploadId.length === 0) return null;
  if (record.kind !== 'final' && record.kind !== 'source') return null;
  if (
    typeof record.partSize !== 'number' ||
    !Number.isInteger(record.partSize) ||
    record.partSize <= 0
  ) {
    return null;
  }
  if (record.videoId !== undefined && typeof record.videoId !== 'string') return null;
  if (record.directUpload !== undefined && typeof record.directUpload !== 'boolean') return null;
  let etags: Record<string, string> | undefined;
  if (record.etags !== undefined) {
    if (typeof record.etags !== 'object' || record.etags === null || Array.isArray(record.etags)) {
      return null;
    }
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(record.etags as Record<string, unknown>)) {
      if (!/^\d+$/.test(k) || typeof v !== 'string' || v.length === 0) return null;
      clean[k] = v;
    }
    etags = clean;
  }
  return {
    version: UPLOAD_RESUME_VERSION,
    uploadId: record.uploadId,
    kind: record.kind,
    partSize: record.partSize,
    ...(typeof record.videoId === 'string' ? { videoId: record.videoId } : {}),
    ...(typeof record.directUpload === 'boolean' ? { directUpload: record.directUpload } : {}),
    ...(etags !== undefined ? { etags } : {}),
  };
}

const CANCEL_FROM: readonly UploadStatus[] = [
  'idle',
  'queued',
  'starting',
  'uploading',
  'paused',
  'completing',
  'error',
];

const FAIL_FROM: readonly UploadStatus[] = ['starting', 'uploading', 'paused', 'completing'];

/**
 * One file's phase. The queue admits a file before `start`, so this transition sees
 * `slotFree: true` for a file that is already in. Pause only while parts are in flight:
 * pausing during setup used to abort the create call and surface as an error.
 */
export function transitionUpload(
  state: UploadPhase,
  event: UploadEvent,
): TransitionResult<UploadPhase, UploadEffect> {
  const from = state.status;

  if (event.type === 'queue') {
    if (from === 'idle') return allowTransition(plain('queued'));
    return rejectTransition(MACHINE, from, event.type, 'only a new file can join the queue');
  }

  if (event.type === 'reject') {
    if (from === 'idle') {
      return allowTransition({
        version: UPLOAD_PHASE_VERSION,
        status: 'rejected',
        reason: event.reason,
      });
    }
    return rejectTransition(MACHINE, from, event.type, 'only a new file can be refused');
  }

  if (event.type === 'start') {
    if (!event.slotFree) {
      return rejectTransition(MACHINE, from, event.type, 'the queue has no free slot');
    }
    if (from === 'idle' || from === 'queued') return allowTransition(plain('starting'));
    return rejectTransition(MACHINE, from, event.type, 'only a queued or idle upload can start');
  }

  if (event.type === 'partsSending') {
    // The send loop asks again after resume, which has already moved paused to uploading.
    if (from === 'uploading') return allowTransition(state);
    if (from === 'starting' || from === 'paused' || from === 'completing') {
      return allowTransition(plain('uploading'));
    }
    return rejectTransition(
      MACHINE,
      from,
      event.type,
      'parts are only sent from setup, pause or a retry of completion',
    );
  }

  if (event.type === 'pause') {
    if (from !== 'uploading') {
      return rejectTransition(
        MACHINE,
        from,
        event.type,
        'only an upload that is sending parts can be paused',
      );
    }
    return allowTransition(plain('paused'), ['abortPause']);
  }

  if (event.type === 'resume') {
    if (from !== 'paused') {
      return rejectTransition(MACHINE, from, event.type, 'only a paused upload can resume');
    }
    return allowTransition(plain('uploading'), ['releasePause']);
  }

  if (event.type === 'complete') {
    if (from === 'uploading') return allowTransition(plain('completing'));
    return rejectTransition(
      MACHINE,
      from,
      event.type,
      'only an upload that has sent its parts can complete',
    );
  }

  if (event.type === 'succeed') {
    if (from === 'completing') return allowTransition(plain('done'), ['forgetResume']);
    return rejectTransition(MACHINE, from, event.type, 'only a completing upload can succeed');
  }

  if (event.type === 'fail') {
    if ((FAIL_FROM as readonly string[]).includes(from)) {
      return allowTransition({
        version: UPLOAD_PHASE_VERSION,
        status: 'error',
        message: event.message,
      });
    }
    return rejectTransition(MACHINE, from, event.type, 'only an upload in progress can fail');
  }

  if (event.type === 'cancel') {
    if (from === 'cancelled') return allowTransition(state);
    if ((CANCEL_FROM as readonly string[]).includes(from)) {
      return allowTransition(plain('cancelled'), ['abortCancel', 'forgetResume', 'deleteRemote']);
    }
    return rejectTransition(
      MACHINE,
      from,
      event.type,
      'a finished or refused upload is dismissed, not cancelled',
    );
  }

  if (event.type === 'retry') {
    if (from !== 'error') {
      return rejectTransition(MACHINE, from, event.type, 'only a failed upload can be retried');
    }
    return allowTransition(plain('queued'));
  }

  const _exhaustive: never = event;
  return rejectTransition(MACHINE, from, 'unknown', `unknown upload event (${_exhaustive})`);
}
