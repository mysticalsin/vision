import './zod-jitless.js';
import { z } from 'zod';

const ms = z.number().int().nonnegative();

/**
 * `analysis/media.json`, written last by the media container. Keys are full storage keys. Only what the
 * pipeline reads is validated; extra fields (renditions, ...) pass through unchecked.
 */
export const mediaManifestSchema = z.object({
  durationMs: ms,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  hasAudio: z.boolean(),
  posterKey: z.string().min(1).nullable().optional(),
  audioChunks: z.array(z.object({ key: z.string().min(1), startMs: ms, endMs: ms })),
  frames: z.array(
    z.object({
      key: z.string().min(1),
      ms,
      ocr: z.array(z.object({ text: z.string(), conf: z.number().optional() })),
    }),
  ),
});

export type MediaManifest = z.infer<typeof mediaManifestSchema>;
