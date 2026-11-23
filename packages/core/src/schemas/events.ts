import '../zod-jitless.js';
import { z } from 'zod';
import { IdSchema } from './common.js';

export const ViewerEventType = z.enum(['open', 'play', 'progress', 'complete']);
export type ViewerEventType = z.infer<typeof ViewerEventType>;

export const ViewerEventBody = z.object({
  videoId: IdSchema,
  type: ViewerEventType,
  positionMs: z.number().int().min(0),
  watchedDeltaMs: z.number().int().min(0).max(15_000),
});
export type ViewerEventBody = z.infer<typeof ViewerEventBody>;
