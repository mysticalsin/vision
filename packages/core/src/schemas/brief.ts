import { z } from 'zod';
import {
  BRIEF_IMPACT_MAX,
  BRIEF_NEXT_STEP_MAX,
  BRIEF_PROBLEM_MAX,
  PROBLEM_TEMPLATE_IDS,
  templateOf,
} from '../brief.js';

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable();

const RangeSchema = z
  .object({ low: z.number().finite().min(0), high: z.number().finite().min(0) })
  .refine((r) => r.low <= r.high, { message: 'The low end must not be above the high end' });

/** Ranges by template input key. Leaving a key out means "unknown"; there is no default and no zero fill. */
const AssumptionsSchema = z.record(z.string(), RangeSchema);

const editable = {
  /** The revision the editor started from; a stale one is refused (409) instead of overwriting the other side. */
  revision: z.number().int().min(0),
  assumptions: AssumptionsSchema,
  problem: text(BRIEF_PROBLEM_MAX),
  impact: text(BRIEF_IMPACT_MAX),
  nextStep: text(BRIEF_NEXT_STEP_MAX),
};

/** Ranges outside the template: an unknown key, or above the input's maximum. Empty when fine. */
export function assumptionIssues(
  templateId: string,
  assumptions: Record<string, { low: number; high: number }>,
): { key: string; message: string }[] {
  const template = templateOf(templateId);
  if (!template) return [];
  return Object.entries(assumptions).flatMap(([key, range]) => {
    const input = template.inputs.find((i) => i.key === key);
    if (!input) return [{ key, message: 'Not an input of this template' }];
    if (range.high > input.max) return [{ key, message: `At most ${input.max} for “${input.label}”` }];
    return [];
  });
}

/** The seller's save: starts the brief (revision 0) or edits it while it is not released. */
export const PutBriefBody = z
  .object({ templateId: z.enum(PROBLEM_TEMPLATE_IDS), ...editable })
  .superRefine((b, ctx) => {
    for (const issue of assumptionIssues(b.templateId, b.assumptions)) {
      ctx.addIssue({ code: 'custom', path: ['assumptions', issue.key], message: issue.message });
    }
  });
export type PutBriefBody = z.infer<typeof PutBriefBody>;

/** The buyer's edit in the room: same fields, on the template the seller chose (checked by the route). */
export const ViewerBriefBody = z.object(editable);
export type ViewerBriefBody = z.infer<typeof ViewerBriefBody>;

export const BriefStatusBody = z.object({
  status: z.enum(['with_buyer', 'released']),
  revision: z.number().int().min(0),
});
export type BriefStatusBody = z.infer<typeof BriefStatusBody>;
