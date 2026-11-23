import '../zod-jitless.js';
import { z } from 'zod';
import { CursorSchema } from './admin.js';
import { IdSchema } from './common.js';
import { VideoSectionSchema } from './video.js';

/** Filters of the member library. `cursor` is `publishedAt:id` of the last card of the previous page. */
export const LibraryQuery = z.object({
  section: VideoSectionSchema.optional(),
  serviceLine: IdSchema.optional(),
  offer: IdSchema.optional(),
  useCase: IdSchema.optional(),
  customer: IdSchema.optional(),
  owner: IdSchema.optional(),
  language: z.string().trim().min(1).max(10).optional(),
  cursor: CursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});
export type LibraryQuery = z.infer<typeof LibraryQuery>;

export const SearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

/** `native`: the player is the browser's own HLS stack, which cannot refresh a grant mid-playback. */
export const PlaybackGrantBody = z.object({ native: z.boolean().optional() });
export type PlaybackGrantBody = z.infer<typeof PlaybackGrantBody>;
