import '../zod-jitless.js';
import { z } from 'zod';
import { IdSchema } from './common.js';

export const PatchVideoBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).nullable().optional(),
  serviceLineId: IdSchema.nullable().optional(),
  offerId: IdSchema.nullable().optional(),
  useCaseIds: z.array(IdSchema).max(20).optional(),
  language: z.string().trim().min(1).max(10).nullable().optional(),
  ownerUserId: IdSchema.nullable().optional(),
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

const customerName = z.string().trim().min(1).max(120);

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
