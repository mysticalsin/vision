import '../zod-jitless.js';
import { z } from 'zod';
import { IdSchema } from './common.js';
import { DATA_SOURCES, SERVER_TYPES, STORED_USES } from '../connections/permissions.js';

/** A connection name is a heading. Drop control and format characters, including bidi marks. */
const name = z
  .string()
  .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
  .pipe(z.string().trim().min(1).max(80));
/** Shown under the connection name. Keep tab and line breaks. Drop other control and format characters. */
const description = z
  .string()
  .transform((value) =>
    value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
      char === '\t' || char === '\n' || char === '\r' ? char : '',
    ),
  )
  .pipe(z.string().trim().min(1).max(280));
const serverUrl = z.string().trim().min(1).max(2000);
const dataSources = z.array(z.enum(DATA_SOURCES)).max(DATA_SOURCES.length);
const allowedUses = z.array(z.enum(STORED_USES)).max(STORED_USES.length);

export const CreateConnectionBody = z
  .object({
    name,
    description,
    serverType: z.enum(SERVER_TYPES),
    serverUrl,
    authMethod: z.literal('token'),
    token: z.string().min(1).max(4096),
    permission: z.literal('read_only'),
    clientFacingAllowed: z.literal(false),
    dataSources,
    allowedUses,
    responsibleUserId: IdSchema,
    active: z.boolean(),
  })
  .strict();
export type CreateConnectionBody = z.infer<typeof CreateConnectionBody>;

export const PatchConnectionBody = z
  .object({
    name: name.optional(),
    description: description.optional(),
    serverType: z.enum(SERVER_TYPES).optional(),
    serverUrl: serverUrl.optional(),
    permission: z.literal('read_only').optional(),
    clientFacingAllowed: z.literal(false).optional(),
    dataSources: dataSources.optional(),
    allowedUses: allowedUses.optional(),
    responsibleUserId: IdSchema.optional(),
  })
  .strict();
export type PatchConnectionBody = z.infer<typeof PatchConnectionBody>;

export const ReplaceCredentialBody = z.object({ token: z.string().min(1).max(4096) }).strict();

export const AllowlistBody = z.object({ origin: z.string().trim().min(1).max(300) }).strict();

export const ConsentListQuery = z.object({
  cursor: z
    .string()
    .regex(/^\d{1,16}:[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
