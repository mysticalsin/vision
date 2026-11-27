import '../zod-jitless.js';
import { z } from 'zod';
import { EmailSchema, IdSchema } from './common.js';
import { LANDING_CONSENT_POLICY_VERSION } from '../landing-pack.js';

/** Plain text only: a block is data, not markup, and not a place for a model to put HTML. */
function isPlainText(value: string): boolean {
  if (value.includes('<') || value.includes('>')) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

const plainText = (max: number) =>
  z.string().trim().min(1).max(max).refine(isPlainText, 'Use plain text');

const httpsUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Use an https link');

/** Lowercase address, 3–63 characters, no leading or trailing hyphen. */
export const LandingSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/, 'Use a short lowercase address');
export type LandingSlug = z.infer<typeof LandingSlugSchema>;

export const LandingHeroBlock = z
  .object({
    type: z.literal('hero'),
    headline: plainText(120),
    subhead: plainText(280).optional(),
  })
  .strict();
export type LandingHeroBlock = z.infer<typeof LandingHeroBlock>;

export const LandingVideoBlock = z
  .object({
    type: z.literal('video'),
    videoId: IdSchema,
  })
  .strict();
export type LandingVideoBlock = z.infer<typeof LandingVideoBlock>;

export const LandingCtaBlock = z
  .object({
    type: z.literal('cta'),
    label: plainText(40),
    href: httpsUrl,
  })
  .strict();
export type LandingCtaBlock = z.infer<typeof LandingCtaBlock>;

/**
 * One page, three blocks, in this order. There is no HTML block and no extra block.
 * The shape is Vision's; it borrows the idea of typed blocks and nothing else.
 */
export const LandingPackDocument = z
  .object({
    version: z.literal(1),
    blocks: z.tuple([LandingHeroBlock, LandingVideoBlock, LandingCtaBlock]),
  })
  .strict();
export type LandingPackDocument = z.infer<typeof LandingPackDocument>;

export const CreateLandingPackBody = z
  .object({
    videoId: IdSchema,
    slug: LandingSlugSchema,
    anonymize: z.boolean(),
    document: LandingPackDocument,
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.document.blocks[1].videoId !== body.videoId) {
      ctx.addIssue({
        code: 'custom',
        path: ['document', 'blocks', 1, 'videoId'],
        message: 'The video block must use the bound video',
      });
    }
  });
export type CreateLandingPackBody = z.infer<typeof CreateLandingPackBody>;

export const LandingConsentBody = z
  .object({
    email: EmailSchema,
    analytics: z.boolean(),
    policyVersion: z.literal(LANDING_CONSENT_POLICY_VERSION),
  })
  .strict();
export type LandingConsentBody = z.infer<typeof LandingConsentBody>;

/** The only client event. Watch time, plays and scores are not accepted. */
export const LandingViewEventBody = z
  .object({
    type: z.literal('view'),
  })
  .strict();
export type LandingViewEventBody = z.infer<typeof LandingViewEventBody>;

/** One stored visit: who (visitor id), when, which pack. No derived metric. */
export const LandingViewEventRecord = z
  .object({
    id: IdSchema,
    packId: IdSchema,
    visitorId: IdSchema,
    occurredAt: z.number().int().nonnegative(),
  })
  .strict();
export type LandingViewEventRecord = z.infer<typeof LandingViewEventRecord>;

export const LandingViewEventStaff = LandingViewEventRecord.extend({
  email: z.email(),
}).strict();
export type LandingViewEventStaff = z.infer<typeof LandingViewEventStaff>;
