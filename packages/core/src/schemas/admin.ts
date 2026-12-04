import '../zod-jitless.js';
import { z } from 'zod';
import { ANALYSIS_CHAPTER_MAX, CHAPTER_TITLE_MAX } from '../ai/analysis-schema.js';
import { MAX_RETENTION_MONTHS, MIN_RETENTION_MONTHS } from '../audit.js';
import { foldIdentity } from '../ids.js';
import { IdSchema } from './common.js';

export const MAX_ALIASES = 20;

/** Drop control and format characters so a stored name cannot reverse the label. */
const customerName = z
  .string()
  .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
  .pipe(z.string().trim().min(1).max(120));

const aliases = z
  .array(customerName)
  .max(MAX_ALIASES)
  .transform((list) => {
    const seen = new Set<string>();
    return list.filter((a) => {
      const key = a.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

export const CreateCustomerBody = z.object({ name: customerName, aliases: aliases.optional() });
export type CreateCustomerBody = z.infer<typeof CreateCustomerBody>;

export const PatchCustomerBody = z.object({
  name: customerName.optional(),
  aliases: aliases.optional(),
});
export type PatchCustomerBody = z.infer<typeof PatchCustomerBody>;

export const CreateIgnoredOrgBody = z.object({
  name: customerName,
  reason: z.string().trim().min(1).max(500).optional(),
});
export type CreateIgnoredOrgBody = z.infer<typeof CreateIgnoredOrgBody>;

const DOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const CreateAllowedDomainBody = z.object({
  domain: z.string().trim().toLowerCase().max(253).regex(DOMAIN, 'Invalid domain'),
});
export type CreateAllowedDomainBody = z.infer<typeof CreateAllowedDomainBody>;

export const PatchUserBody = z
  .object({ role: z.enum(['admin', 'member']).optional(), disabled: z.boolean().optional() })
  .refine((v) => v.role !== undefined || v.disabled !== undefined, 'Nothing to change');
export type PatchUserBody = z.infer<typeof PatchUserBody>;

export const PutSettingsBody = z.object({
  retentionMonths: z.number().int().min(MIN_RETENTION_MONTHS).max(MAX_RETENTION_MONTHS),
});
export type PutSettingsBody = z.infer<typeof PutSettingsBody>;

/** `createdAt:id` (epoch ms, ULID): position after the last row of the previous page. */
export const CursorSchema = z.string().regex(/^\d{1,16}:[0-9A-HJKMNP-TV-Z]{26}$/, 'Invalid cursor');

export const PageQuery = z.object({
  cursor: CursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const AdminVideoListQuery = PageQuery.extend({
  status: z.enum(['processing', 'needs_review', 'published', 'archived', 'deleted']).optional(),
  /** The state of the video's latest version: how the admin list tells processing, review and failed apart. */
  versionStatus: z.enum(['processing', 'needs_review', 'failed']).optional(),
  section: z.enum(['customers', 'anonymised']).optional(),
  q: z.string().trim().max(100).optional(),
});
export type AdminVideoListQuery = z.infer<typeof AdminVideoListQuery>;

export const AuditListQuery = PageQuery.extend({
  action: z.string().max(64).optional(),
  /** A group of actions: `share.` matches `share.create`, `share.revoke`, and so on. */
  prefix: z
    .string()
    .max(32)
    .regex(/^[a-z_]+\.?$/, 'Invalid prefix')
    .optional(),
  actorId: IdSchema.optional(),
  /** Inclusive lower and upper bound on the entry time, epoch ms. */
  from: z.coerce.number().int().min(0).optional(),
  to: z.coerce.number().int().min(0).optional(),
  targetType: z.string().max(64).optional(),
  targetId: z.string().max(64).optional(),
});
export type AuditListQuery = z.infer<typeof AuditListQuery>;

export const ReviewQuery = z.object({ versionId: IdSchema.optional() });

/**
 * An identity Cloudflare Access can store. The entered string is at most 1024 characters.
 * The privacy fold (trim, NFC, full case fold) runs after that limit and can grow: U+00DF
 * becomes `ss`. The folded result only has to be non-empty. Sign-in still uses the email schema.
 */
export const PrivacyIdentitySchema = z
  .string()
  .max(1024)
  .transform((value) => foldIdentity(value))
  .pipe(z.string().min(1));

export const PrivacyExportBody = z.object({ email: PrivacyIdentitySchema });

/** `confirm` must repeat the identity, so an erase cannot be sent by accident. */
export const PrivacyEraseBody = z
  .object({ email: PrivacyIdentitySchema, confirm: PrivacyIdentitySchema })
  .refine((b) => b.email === b.confirm, { message: 'confirm must match email', path: ['confirm'] });
export type PrivacyEraseBody = z.infer<typeof PrivacyEraseBody>;

/** An admin's edit of what the AI wrote: the summary and/or the chapter list (at least one). */
export const PatchAnalysisBody = z
  .object({
    summary: z
      .string()
      .transform((value) =>
        value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
          char === '\t' || char === '\n' || char === '\r' ? char : '',
        ),
      )
      .pipe(z.string().max(5000))
      .nullable()
      .optional(),
    chapters: z
      .array(
        z.object({
          startMs: z.number().int().min(0).max(86_400_000),
          title: z
            .string()
            .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
            .pipe(z.string().trim().min(1).max(CHAPTER_TITLE_MAX)),
        }),
      )
      .max(ANALYSIS_CHAPTER_MAX)
      .optional(),
  })
  .refine((b) => b.summary !== undefined || b.chapters !== undefined, {
    message: 'Nothing to change',
  });
export type PatchAnalysisBody = z.infer<typeof PatchAnalysisBody>;

/** The period of the global analytics screen, in days. */
export const AnalyticsQuery = z.object({
  days: z.enum(['30', '90', '365']).default('30').transform(Number),
});
export type AnalyticsQuery = z.infer<typeof AnalyticsQuery>;
