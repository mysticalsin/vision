import type { TranscriptSegment } from './ai/types.js';
import type { NewChunk, OcrLine } from './ports.js';

/** A transcript line shown beside the player. Drop control and format characters, including bidi marks. */
export function visibleLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, '');
}

/** On-screen text shown in search and as a detection. Drop control and format characters, including bidi marks. */
export function visibleScreenText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
}

/** Target span of one transcript chunk. A window closes at the first segment boundary at or past it. */
export const TRANSCRIPT_WINDOW_MS = 60_000;
/** Texts sent to the embedding model per call. */
export const EMBED_BATCH = 50;

/** Groups consecutive segments into windows of about `TRANSCRIPT_WINDOW_MS`; blank segments are skipped. */
export function transcriptWindows(
  segments: readonly TranscriptSegment[],
): { startMs: number; endMs: number; text: string }[] {
  const windows: { startMs: number; endMs: number; text: string }[] = [];
  let current: { startMs: number; endMs: number; parts: string[] } | null = null;
  const flush = () => {
    if (current) {
      windows.push({
        startMs: current.startMs,
        endMs: current.endMs,
        text: current.parts.join(' '),
      });
    }
    current = null;
  };
  for (const seg of [...segments].sort((a, b) => a.startMs - b.startMs)) {
    const text = seg.text.trim();
    if (text === '') continue;
    if (current && seg.startMs - current.startMs >= TRANSCRIPT_WINDOW_MS) flush();
    current ??= { startMs: seg.startMs, endMs: seg.endMs, parts: [] };
    current.parts.push(text);
    current.endMs = Math.max(current.endMs, seg.endMs);
  }
  flush();
  return windows;
}

/**
 * The searchable chunks of one version: transcript windows, one chunk per keyframe's on-screen text, and the
 * summary. Ids are `{versionId}:t{n}`, `:o{n}` and `:s`, so re-indexing a version overwrites its own chunks and
 * never touches another version's.
 */
export function buildChunks(
  versionId: string,
  input: {
    transcript: readonly TranscriptSegment[];
    ocr: readonly OcrLine[];
    summary: string | null;
  },
): NewChunk[] {
  const chunks: NewChunk[] = transcriptWindows(input.transcript).map((w, n) => ({
    id: `${versionId}:t${n}`,
    kind: 'transcript',
    startMs: w.startMs,
    endMs: w.endMs,
    text: w.text,
  }));

  const frames = new Map<string, { atMs: number; lines: string[] }>();
  for (const line of input.ocr) {
    const text = line.text.trim();
    if (text === '') continue;
    const frame = frames.get(line.frameKey) ?? { atMs: line.atMs, lines: [] };
    frame.lines.push(text);
    frames.set(line.frameKey, frame);
  }
  [...frames.values()]
    .sort((a, b) => a.atMs - b.atMs)
    .forEach((frame, n) => {
      chunks.push({
        id: `${versionId}:o${n}`,
        kind: 'ocr',
        startMs: frame.atMs,
        endMs: frame.atMs,
        text: frame.lines.join('\n'),
      });
    });

  const summary = input.summary?.trim() ?? '';
  if (summary !== '') {
    chunks.push({
      id: `${versionId}:s`,
      kind: 'summary',
      startMs: null,
      endMs: null,
      text: summary,
    });
  }
  return chunks;
}
