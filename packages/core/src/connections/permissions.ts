/** Kinds of data a connection may be selected for. None are selected by default. */
export const DATA_SOURCES = [
  'sales_knowledge',
  'client_references',
  'case_studies',
  'recruitment',
  'internal_processes',
  'project_records',
  'marketing',
  'confidential_customer',
] as const;
export type DataSource = (typeof DATA_SOURCES)[number];

/** Labels only. `client_facing` is reserved and rejected in the MVP. */
export const ALLOWED_USES = [
  'meeting_prep',
  'live_assistance',
  'post_meeting',
  'knowledge_ingestion',
  'client_facing',
  'recruitment',
  'analytics',
] as const;
export type AllowedUse = (typeof ALLOWED_USES)[number];

export const STORED_USES = [
  'meeting_prep',
  'live_assistance',
  'post_meeting',
  'knowledge_ingestion',
  'recruitment',
  'analytics',
] as const;
export type StoredUse = (typeof STORED_USES)[number];

export const SERVER_TYPES = ['outline', 'http', 'other'] as const;
export type ServerType = (typeof SERVER_TYPES)[number];

const SOURCE_SET: ReadonlySet<string> = new Set(DATA_SOURCES);
const USE_SET: ReadonlySet<string> = new Set(STORED_USES);

export type ChoiceCheck = { ok: true } | { ok: false; message: string };

/** Read-only, client-facing locked off, and only the published vocabularies. */
export function validateConnectionChoices(input: {
  permission: string;
  clientFacingAllowed: boolean;
  dataSources: readonly string[];
  allowedUses: readonly string[];
}): ChoiceCheck {
  if (input.permission !== 'read_only') {
    return { ok: false, message: 'Permission is read-only' };
  }
  if (input.clientFacingAllowed) {
    return { ok: false, message: 'Client-facing is not available' };
  }
  if (input.dataSources.some((source) => !SOURCE_SET.has(source))) {
    return { ok: false, message: 'That data source is not available' };
  }
  if (input.allowedUses.some((use) => use === 'client_facing' || !USE_SET.has(use))) {
    return { ok: false, message: 'That use is not available' };
  }
  return { ok: true };
}
