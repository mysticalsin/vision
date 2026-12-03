import '../zod-jitless.js';
import { z } from 'zod';
import { IdSchema } from './common.js';

export const TaxonomyKind = z.enum(['service_line', 'offer', 'use_case']);
export type TaxonomyKind = z.infer<typeof TaxonomyKind>;

export const TERM_NAME_MAX = 80;
/** A term name is a library label. Drop control and format characters, including bidi marks. */
const termName = z
  .string()
  .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
  .pipe(z.string().trim().min(1).max(TERM_NAME_MAX));
const position = z.number().int().min(0).max(10_000);

export const CreateTaxonomyTermBody = z.object({
  kind: TaxonomyKind,
  name: termName,
});
export type CreateTaxonomyTermBody = z.infer<typeof CreateTaxonomyTermBody>;

/** Create body for `/api/admin/taxonomy/:kind`: the kind comes from the URL path. */
export const NewTaxonomyTermBody = z.object({ name: termName, position: position.optional() });
export type NewTaxonomyTermBody = z.infer<typeof NewTaxonomyTermBody>;

export const PatchTaxonomyTermBody = z.object({
  name: termName.optional(),
  position: position.optional(),
  active: z.boolean().optional(),
});
export type PatchTaxonomyTermBody = z.infer<typeof PatchTaxonomyTermBody>;

/** One position per term. The whole list is applied together. */
export const ReorderTaxonomyBody = z.object({
  items: z
    .array(z.object({ id: IdSchema, position }))
    .min(1)
    .max(200),
});
export type ReorderTaxonomyBody = z.infer<typeof ReorderTaxonomyBody>;
