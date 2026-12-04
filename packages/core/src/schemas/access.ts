import '../zod-jitless.js';
import { z } from 'zod';
import { SECTIONS } from '../access/roles.js';
import { SIGNAL_KINDS } from '../access/scope.js';
import { IdSchema } from './common.js';

const reason = z.string().trim().min(1).max(500);

/** A mapping value or region is shown in the table. Drop control and format characters. */
const mappingLabel = (max: number) =>
  z
    .string()
    .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
    .pipe(z.string().trim().min(1).max(max));

const sectionList = z
  .array(z.enum(SECTIONS))
  .max(SECTIONS.length)
  .refine((list) => new Set(list).size === list.length, 'Duplicate section');

export const PutMappingBody = z
  .object({
    /** Shown on the access mapping. Drop control and format characters, including bidi marks. */
    directorGroup: z
      .string()
      .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
      .pipe(z.string().trim().max(120)),
    reason,
    entries: z
      .array(
        z.object({
          kind: z.enum(SIGNAL_KINDS),
          value: mappingLabel(200),
          region: mappingLabel(64),
        }),
      )
      .max(500),
  })
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    let directorMarked = false;
    body.entries.forEach((entry, index) => {
      const key = `${entry.kind}\0${entry.value}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', index, 'value'],
          message: 'Already in the mapping',
        });
      } else {
        seen.add(key);
      }
      // The director group is stored as a team row, so it shares the (kind, value) key.
      if (
        !directorMarked &&
        body.directorGroup !== '' &&
        entry.kind === 'team' &&
        entry.value === body.directorGroup
      ) {
        directorMarked = true;
        ctx.addIssue({
          code: 'custom',
          path: ['directorGroup'],
          message: 'Matches a team signal',
        });
      }
    });
  });
export type PutMappingBody = z.infer<typeof PutMappingBody>;

export const ResolveReviewBody = z.object({
  reason,
  exceptionRegions: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  exceptionDays: z.number().int().min(1).max(30).optional(),
});
export type ResolveReviewBody = z.infer<typeof ResolveReviewBody>;

export const DecisionsQuery = z.object({ userId: IdSchema });

/** A role name is a label. Drop control and format characters, including bidi marks. */
const roleName = z
  .string()
  .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
  .pipe(z.string().trim().min(1).max(80));

export const CreateRoleBody = z.object({
  name: roleName,
  reason,
  sections: sectionList.optional(),
});
export type CreateRoleBody = z.infer<typeof CreateRoleBody>;

export const UpdateRoleBody = z
  .object({
    name: roleName.optional(),
    sections: sectionList.optional(),
    reason,
  })
  .refine((body) => body.name !== undefined || body.sections !== undefined, 'Nothing to change');
export type UpdateRoleBody = z.infer<typeof UpdateRoleBody>;

export const DeleteRoleBody = z.object({ reason });

export const SetUserRolesBody = z.object({
  roleIds: z.array(z.string().trim().min(1).max(64)).max(20),
  reason,
  jobTitle: z.string().trim().max(80).optional(),
});
export type SetUserRolesBody = z.infer<typeof SetUserRolesBody>;

export const RecomputeBody = z.object({
  userId: IdSchema.optional(),
  reason,
});
export type RecomputeBody = z.infer<typeof RecomputeBody>;
