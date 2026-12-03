import '../zod-jitless.js';
import { z } from 'zod';
import { IdSchema } from './common.js';

/** Shown when a use-case save lost the compare-and-swap. */
export const USE_CASE_SAVE_CONFLICT = 'Someone else changed this, reload';

export const PatchVideoBody = z
  .object({
    /** A library heading. Drop control and format characters, including bidi marks. */
    title: z
      .string()
      .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
      .pipe(z.string().trim().min(1).max(200))
      .optional(),
    /** Shown under the title. Keep tab and line breaks. Drop other control and format characters. */
    description: z
      .string()
      .transform((value) =>
        value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
          char === '\t' || char === '\n' || char === '\r' ? char : '',
        ),
      )
      .pipe(z.string().max(5000))
      .nullable()
      .optional(),
    serviceLineId: IdSchema.nullable().optional(),
    offerId: IdSchema.nullable().optional(),
    useCaseIds: z.array(IdSchema).max(20).optional(),
    language: z.string().trim().min(1).max(10).nullable().optional(),
    ownerUserId: IdSchema.nullable().optional(),
    /** `videos.updated_at` from the read. Required when `useCaseIds` is sent. */
    expectedUpdatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.useCaseIds !== undefined && body.expectedUpdatedAt === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['expectedUpdatedAt'],
        message: 'Send the updatedAt you read with the use cases',
      });
    }
  });
export type PatchVideoBody = z.infer<typeof PatchVideoBody>;

export const VideoSectionSchema = z.enum(['customers', 'anonymised']);

/** `versionId` defaults to the video's current version. */
export const PublishVideoBody = z.object({
  versionId: IdSchema.optional(),
  section: VideoSectionSchema,
  noCustomerConfirmed: z.boolean().optional(),
});
export type PublishVideoBody = z.infer<typeof PublishVideoBody>;

/** Deleting is irreversible: the admin must type the exact title. */
export const DeleteVideoBody = z.object({ confirm: z.string().max(200) });
export type DeleteVideoBody = z.infer<typeof DeleteVideoBody>;

/** Drop control and format characters so a stored name cannot reverse the label. */
const customerName = z
  .string()
  .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
  .pipe(z.string().trim().min(1).max(120));

/** One of: link an existing customer, create a customer, or dismiss. Strict, so an ambiguous body is rejected. */
export const ResolveDetectionBody = z.union([
  z.strictObject({
    action: z.literal('confirm'),
    customerId: IdSchema,
    addAlias: customerName.optional(),
  }),
  z.strictObject({
    action: z.literal('confirm'),
    newCustomerName: customerName,
    addAlias: customerName.optional(),
  }),
  z.strictObject({
    action: z.literal('dismiss'),
    reason: z.string().trim().min(1).max(500),
    ignoreForever: z.boolean().optional(),
  }),
]);
export type ResolveDetectionBody = z.infer<typeof ResolveDetectionBody>;
