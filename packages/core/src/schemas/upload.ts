import '../zod-jitless.js';
import { z } from 'zod';
import { IdSchema } from './common.js';

/** Multipart part size: every part but the last is exactly this long (50 MiB). */
export const UPLOAD_PART_SIZE = 52_428_800;
/** Largest accepted file (10 GiB). */
export const MAX_UPLOAD_BYTES = 10 * 1024 ** 3;
/** Content types accepted for a final cut. Source files may be any type. */
export const FINAL_CUT_CONTENT_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
] as const;

const FINAL_TYPES: ReadonlySet<string> = new Set(FINAL_CUT_CONTENT_TYPES);
const MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

/** `Video/MP4; codecs=avc1` becomes `video/mp4`. */
const mediaType = (raw: string) => (raw.split(';')[0] ?? '').trim().toLowerCase();

export const CreateUploadBody = z
  .object({
    kind: z.enum(['final', 'source']),
    filename: z.string().trim().min(1).max(255),
    size: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
    contentType: z.string().max(255).transform(mediaType),
    /** Final: replace this video (new version). Source: the video the file belongs to (required). */
    videoId: IdSchema.optional(),
    /** Origin flag for a story this upload creates. Omitted means not synthetic. */
    synthetic: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'final' && !FINAL_TYPES.has(v.contentType)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contentType'],
        message: `Final cuts must be one of: ${FINAL_CUT_CONTENT_TYPES.join(', ')}`,
      });
    }
    if (v.contentType !== '' && !MEDIA_TYPE.test(v.contentType)) {
      ctx.addIssue({ code: 'custom', path: ['contentType'], message: 'Invalid content type' });
    }
    if (v.kind === 'source' && v.videoId === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['videoId'],
        message: 'A source file belongs to an existing video',
      });
    }
  })
  .transform((v) => ({
    ...v,
    contentType:
      v.kind === 'source' && v.contentType === '' ? 'application/octet-stream' : v.contentType,
    synthetic: v.synthetic ?? false,
  }));
export type CreateUploadBody = z.infer<typeof CreateUploadBody>;
