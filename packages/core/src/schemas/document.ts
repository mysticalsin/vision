import '../zod-jitless.js';
import { z } from 'zod';
import { MAX_DOCUMENT_BYTES, resolveDocumentType } from '../documents.js';
import { ShareExpiry } from './share.js';

const mediaType = (raw: string) => (raw.split(';')[0] ?? '').trim().toLowerCase();

/** Keep tab and line breaks. Drop other control and format characters, including bidi marks. */
function plainText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
    char === '\t' || char === '\n' || char === '\r' ? char : '',
  );
}

const documentTitle = z
  .string()
  .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
  .pipe(z.string().trim().min(1).max(200));

/**
 * Start a document upload. `access` matches a screening: `email` confirms an address,
 * `public` lets anyone with the link download. The share is created when the upload completes.
 */
export const CreateDocumentBody = z
  .object({
    filename: z.string().trim().min(1).max(255),
    size: z.number().int().min(1).max(MAX_DOCUMENT_BYTES),
    contentType: z.string().max(255).transform(mediaType),
    title: documentTitle.optional(),
    message: z.string().transform(plainText).pipe(z.string().max(2000)).optional(),
    expiry: ShareExpiry,
    access: z.enum(['email', 'public']).default('email'),
  })
  .superRefine((body, ctx) => {
    if (!resolveDocumentType(body.filename, body.contentType)) {
      ctx.addIssue({
        code: 'custom',
        path: ['filename'],
        message: 'Provide a valid filename and matching content type',
      });
    }
  });
export type CreateDocumentBody = z.infer<typeof CreateDocumentBody>;

/** CreateDocumentBody plus "custom expiry must be after `now`". */
export function createDocumentBodySchema(now: number) {
  return CreateDocumentBody.superRefine((body, ctx) => {
    if (body.expiry.kind === 'date' && body.expiry.at <= now) {
      ctx.addIssue({
        code: 'custom',
        path: ['expiry', 'at'],
        message: 'Expiry date must be in the future',
      });
    }
  });
}

/** Flip a document share between the email gate and a fully public link. */
export const PatchDocumentAccessBody = z.object({
  access: z.enum(['email', 'public']),
});
export type PatchDocumentAccessBody = z.infer<typeof PatchDocumentAccessBody>;
