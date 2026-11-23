import '../zod-jitless.js';
import { z } from 'zod';

export const TaxonomyKind = z.enum(['service_line', 'offer', 'use_case']);
export type TaxonomyKind = z.infer<typeof TaxonomyKind>;

const termName = z.string().trim().min(1).max(80);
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
