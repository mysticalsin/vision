/** What the player can see when deciding whether to move the playhead to a start time. */
export interface ResumeSeek {
  /** Seconds. Zero means play from the beginning. */
  startSeconds: number;
  /** `HTMLMediaElement.readyState`. */
  readyState: number;
  seeking: boolean;
  /** Segment requests that have started and not yet finished. */
  inflight: number;
  /** Buffered ranges, in seconds. */
  buffered: ReadonlyArray<readonly [number, number]>;
  currentTime: number;
  /** Playlist length, when known. A start past it is clamped to this. Zero means unknown. */
  durationSeconds?: number;
}

const HAVE_METADATA = 1;
/** A playhead this close to the start time is already there. */
const AT_START_SECONDS = 0.25;

export type ResumeStep = 'wait' | 'seek' | 'direct' | 'done';

/** The hls.js buffer settings that decide how far a paused playhead is filled. */
export interface ForwardBufferConfig {
  maxBufferLength?: number;
  maxMaxBufferLength?: number;
  maxBufferSize?: number;
}

/**
 * How far hls.js fills ahead of a paused playhead.
 * `min(maxMaxBufferLength, max(8 * maxBufferSize / bitrate, maxBufferLength))`.
 * The defaults are hls.js's own (30s, 600s, 60MB). A 5 Mbps level stops at 96s.
 * Pass the live `hls.config` so a changed buffer setting is what the resume uses.
 */
export function forwardBufferSeconds(
  bitrateBitsPerSecond: number,
  config?: ForwardBufferConfig,
): number {
  const maxBufferSize = config?.maxBufferSize ?? 60 * 1000 * 1000;
  const maxBufferLength = config?.maxBufferLength ?? 30;
  const maxMaxBufferLength = config?.maxMaxBufferLength ?? 600;
  if (!(bitrateBitsPerSecond > 0)) return maxBufferLength;
  return Math.min(
    maxMaxBufferLength,
    Math.max((8 * maxBufferSize) / bitrateBitsPerSecond, maxBufferLength),
  );
}

/** The playhead position a start time should land on. Past a known duration, that is the end. */
export function resumeTargetSeconds(
  input: Pick<ResumeSeek, 'startSeconds' | 'durationSeconds'>,
): number {
  const duration = input.durationSeconds ?? 0;
  if (duration > 0 && input.startSeconds > duration) return duration;
  return input.startSeconds;
}

/**
 * What to do about a start time that is not playing yet.
 *
 * `seek` moves the playhead onto media that is already buffered, and only when no segment
 * request is in flight (a seek in that turn leaves the request unfinished on WebKit).
 * `direct` runs once, and only when the start is past the forward buffer. hls.js will not
 * fetch past that horizon while the playhead stays at 0, so the playhead has to be moved
 * while idle. That seek is what makes the loader ask for the later segment. A start the
 * forward buffer will reach on its own waits, then `seek`s once that segment is buffered
 * and nothing is in flight. A start past a known duration is clamped to the end, which a
 * buffer that finishes just short of the duration still covers. A viewer seek sets
 * `cancelled` and the original start is never applied.
 */
export function resumeStep(
  input: ResumeSeek & { cancelled: boolean; directed: boolean; forwardSeconds: number },
): ResumeStep {
  const target = resumeTargetSeconds(input);
  // A real buffer ends a little before the playlist duration. Only a clamped target gets that slack.
  const endSlack = target < input.startSeconds ? 0.5 : 0;
  if (input.cancelled || !(target > 0)) return 'done';
  if (input.inflight > 0 || input.seeking) return 'wait';
  if (input.readyState >= HAVE_METADATA && Math.abs(input.currentTime - target) < AT_START_SECONDS)
    return 'done';
  if (resumeSeekReady({ ...input, startSeconds: target }, endSlack)) return 'seek';
  const hasMedia = input.buffered.some(([, end]) => end > input.currentTime);
  const beyondForwardBuffer = target > input.currentTime + input.forwardSeconds;
  if (!input.directed && input.readyState >= HAVE_METADATA && hasMedia && beyondForwardBuffer)
    return 'direct';
  return 'wait';
}

/**
 * True when the playhead should be moved to `startSeconds` now.
 *
 * hls.js's `startPosition` assigns `currentTime` inside the first fragment's buffered
 * callback, in the same turn it requests the next segment. On WebKit that seek can
 * leave the next request unfinished, so the playhead stays at 0 and the duration never
 * arrives. Wait until nothing is downloading, the element is not already seeking, and a
 * buffered range actually covers the start time. Then the seek does not depend on a
 * segment that is still on the wire.
 */
export function resumeSeekReady(input: ResumeSeek, endSlack = 0): boolean {
  if (!(input.startSeconds > 0) || input.inflight > 0 || input.seeking) return false;
  if (input.readyState < HAVE_METADATA) return false;
  if (Math.abs(input.currentTime - input.startSeconds) < AT_START_SECONDS) return false;
  return input.buffered.some(
    ([start, end]) => start <= input.startSeconds + 0.05 && end + endSlack >= input.startSeconds,
  );
}
