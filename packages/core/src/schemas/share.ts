import '../zod-jitless.js';
import { z } from 'zod';
import { CursorSchema } from './admin.js';
import { EmailSchema, IdSchema } from './common.js';
import { DomainLockSchema } from './rooms.js';

export const ShareExpiry = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('days'),
    days: z.union([z.literal(7), z.literal(15), z.literal(30)]),
  }),
  /** `at` is epoch milliseconds. */
  z.object({ kind: z.literal('date'), at: z.number().int() }),
  z.object({ kind: z.literal('never') }),
]);
export type ShareExpiry = z.infer<typeof ShareExpiry>;

/** Keep tab and line breaks. Drop other control and format characters, including bidi marks. */
function plainShareMessage(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
    char === '\t' || char === '\n' || char === '\r' ? char : '',
  );
}

const shareMessage = z.string().transform(plainShareMessage).pipe(z.string().max(2000));

/** A screening title is a heading. Drop control and format characters, including bidi marks. */
const shareTitle = z
  .string()
  .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
  .pipe(z.string().max(200));

/**
 * Structural schema (no clock). Fine for form-shape checks in the web client;
 * the API must use `createShareBodySchema(now)` so past expiry dates are rejected.
 */
export const CreateShareBody = z.object({
  videoIds: z.array(IdSchema).min(1).max(20),
  recipients: z.array(EmailSchema).max(50),
  expiry: ShareExpiry,
  message: shareMessage.optional(),
  title: shareTitle.optional(),
  watermark: z.boolean().default(true),
  acknowledgeNamedCustomers: z.boolean().optional(),
  /**
   * `email` (default): the viewer confirms an address before they can watch.
   * `public`: anyone with the link can watch. No email, no code.
   * A public link cannot also carry a domain lock.
   */
  access: z.enum(['email', 'public']).default('email'),
  /** Exact viewer domains; invited recipients may open it whatever their domain. Absent or empty: no lock. */
  domainLock: DomainLockSchema.optional(),
});
export type CreateShareBody = z.infer<typeof CreateShareBody>;

/** CreateShareBody plus "custom expiry must be after `now`" (epoch ms). Core never reads the clock itself. */
export function createShareBodySchema(now: number) {
  return CreateShareBody.superRefine((body, ctx) => {
    if (body.expiry.kind === 'date' && body.expiry.at <= now) {
      ctx.addIssue({
        code: 'custom',
        path: ['expiry', 'at'],
        message: 'Expiry date must be in the future',
      });
    }
    if (body.access === 'public' && body.domainLock && body.domainLock.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['domainLock'],
        message: 'A fully public link cannot be limited to organisations',
      });
    }
  });
}

/**
 * Change an existing screening. Send `expiry`, `access`, or both.
 * `access: 'public'` cannot keep an organisation lock: the route clears that lock.
 * `access: 'email'` puts the email gate back and leaves any remaining lock as it is.
 */
export const PatchShareBody = z
  .object({
    expiry: ShareExpiry.optional(),
    access: z.enum(['email', 'public']).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.expiry === undefined && body.access === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Nothing to change' });
    }
  });
export type PatchShareBody = z.infer<typeof PatchShareBody>;

export const ShareListQuery = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
  status: z.enum(['active', 'expired', 'revoked']).optional(),
  /** Only with `scope=all`: one creator's screenings. */
  createdBy: IdSchema.optional(),
  cursor: CursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type ShareListQuery = z.infer<typeof ShareListQuery>;

export const NotificationListQuery = z.object({
  unread: z.enum(['0', '1']).optional(),
  cursor: CursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type NotificationListQuery = z.infer<typeof NotificationListQuery>;
