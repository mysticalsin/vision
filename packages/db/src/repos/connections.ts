import type {
  ConnectionAttribution,
  ConnectionStatus,
  DataSource,
  ServerType,
  StoredUse,
} from '@vision/core';
import { newId } from '@vision/core';
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { mcpAllowlist, mcpConnections, mcpTestResults, users } from '../schema.js';
import { auditInsert, auditInsertIf, type AuditEntry } from './audit.js';

export interface ConnectionPublic {
  id: string;
  name: string;
  description: string;
  serverType: ServerType;
  serverUrl: string;
  authMethod: 'token';
  status: ConnectionStatus;
  permission: 'read_only';
  clientFacingAllowed: false;
  dataSources: DataSource[];
  allowedUses: StoredUse[];
  responsible: { id: string; name: string };
  credential: { set: false } | { set: true; setAt: number };
  lastSuccessAt: number | null;
  lastRequestAt: number | null;
  lastErrorClass: string | null;
  tools: string[];
  updatedAt: number;
}

export interface NewConnection {
  /** Set by the route so the sealed credential can be bound to this id before insert. */
  id?: string;
  name: string;
  description: string;
  serverType: ServerType;
  serverUrl: string;
  status: ConnectionStatus;
  dataSources: DataSource[];
  allowedUses: StoredUse[];
  responsibleUserId: string;
  credentialCiphertext: string;
  actorId: string;
  at: number;
}

/** Server-side row. The ciphertext never leaves this process through a public mapper. */
export interface ConnectionRecord extends ConnectionPublic {
  credentialCiphertext: string | null;
  responsibleUserId: string;
}

const publicSelection = {
  id: mcpConnections.id,
  name: mcpConnections.name,
  description: mcpConnections.description,
  serverType: mcpConnections.serverType,
  serverUrl: mcpConnections.serverUrl,
  authMethod: mcpConnections.authMethod,
  status: mcpConnections.status,
  permission: mcpConnections.permission,
  clientFacingAllowed: mcpConnections.clientFacingAllowed,
  dataSources: mcpConnections.dataSources,
  allowedUses: mcpConnections.allowedUses,
  responsibleId: users.id,
  responsibleName: sql<string>`COALESCE(${users.name}, ${users.email})`,
  credentialSetAt: mcpConnections.credentialSetAt,
  lastSuccessAt: mcpConnections.lastSuccessAt,
  lastRequestAt: mcpConnections.lastRequestAt,
  lastErrorClass: mcpConnections.lastErrorClass,
  tools: mcpConnections.tools,
  updatedAt: mcpConnections.updatedAt,
};

type PublicRow = {
  id: string;
  name: string;
  description: string;
  serverType: ServerType;
  serverUrl: string;
  authMethod: string;
  status: ConnectionStatus;
  permission: string;
  clientFacingAllowed: boolean;
  dataSources: DataSource[];
  allowedUses: StoredUse[];
  responsibleId: string;
  responsibleName: string;
  credentialSetAt: number | null;
  lastSuccessAt: number | null;
  lastRequestAt: number | null;
  lastErrorClass: string | null;
  tools: string[];
  updatedAt: number;
};

function toPublic(row: PublicRow): ConnectionPublic {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    serverType: row.serverType,
    serverUrl: row.serverUrl,
    authMethod: 'token',
    status: row.status,
    permission: 'read_only',
    clientFacingAllowed: false,
    dataSources: row.dataSources,
    allowedUses: row.allowedUses,
    responsible: { id: row.responsibleId, name: row.responsibleName },
    credential:
      row.credentialSetAt === null ? { set: false } : { set: true, setAt: row.credentialSetAt },
    lastSuccessAt: row.lastSuccessAt,
    lastRequestAt: row.lastRequestAt,
    lastErrorClass: row.lastErrorClass,
    tools: row.tools,
    updatedAt: row.updatedAt,
  };
}

function publicQuery(db: Db) {
  return db
    .select(publicSelection)
    .from(mcpConnections)
    .innerJoin(users, eq(users.id, mcpConnections.responsibleUserId));
}

export async function listConnections(db: Db): Promise<ConnectionPublic[]> {
  const rows = await publicQuery(db).orderBy(
    desc(mcpConnections.updatedAt),
    desc(mcpConnections.id),
  );
  return rows.map((row) => toPublic(row as PublicRow));
}

export async function findConnection(db: Db, id: string): Promise<ConnectionPublic | null> {
  const [row] = await publicQuery(db).where(eq(mcpConnections.id, id)).limit(1);
  return row ? toPublic(row as PublicRow) : null;
}

export async function findConnectionRecord(db: Db, id: string): Promise<ConnectionRecord | null> {
  const [row] = await db
    .select({
      ...publicSelection,
      credentialCiphertext: mcpConnections.credentialCiphertext,
      responsibleUserId: mcpConnections.responsibleUserId,
    })
    .from(mcpConnections)
    .innerJoin(users, eq(users.id, mcpConnections.responsibleUserId))
    .where(eq(mcpConnections.id, id))
    .limit(1);
  if (!row) return null;
  const { credentialCiphertext, responsibleUserId, ...rest } = row;
  return { ...toPublic(rest as PublicRow), credentialCiphertext, responsibleUserId };
}

export async function insertConnection(
  db: Db,
  input: NewConnection,
  audit?: AuditEntry,
): Promise<ConnectionPublic> {
  const id = input.id ?? newId(input.at);
  const values = {
    id,
    name: input.name,
    description: input.description,
    serverType: input.serverType,
    serverUrl: input.serverUrl,
    authMethod: 'token' as const,
    status: input.status,
    active: input.status !== 'disabled',
    permission: 'read_only' as const,
    clientFacingAllowed: false,
    dataSources: input.dataSources,
    allowedUses: input.allowedUses,
    responsibleUserId: input.responsibleUserId,
    credentialCiphertext: input.credentialCiphertext,
    credentialSetAt: input.at,
    credentialSetBy: input.actorId,
    tools: [] as string[],
    createdAt: input.at,
    createdBy: input.actorId,
    updatedAt: input.at,
    updatedBy: input.actorId,
  };
  if (audit) {
    await db.batch([db.insert(mcpConnections).values(values), auditInsert(db, audit)]);
  } else {
    await db.insert(mcpConnections).values(values);
  }
  const saved = await findConnection(db, id);
  if (!saved) throw new Error('The connection was not stored');
  return saved;
}

export async function updateConnection(
  db: Db,
  id: string,
  patch: {
    name?: string;
    description?: string;
    serverType?: ServerType;
    serverUrl?: string;
    dataSources?: DataSource[];
    allowedUses?: StoredUse[];
    responsibleUserId?: string;
    status?: ConnectionStatus;
    tools?: string[];
    updatedAt: number;
    updatedBy: string;
  },
  audit?: AuditEntry,
  expectedStatus?: ConnectionStatus,
): Promise<boolean> {
  const set = {
    ...patch,
    ...(patch.status === undefined ? {} : { active: patch.status !== 'disabled' }),
  };
  if (patch.status === undefined || expectedStatus === undefined) {
    const write = db.update(mcpConnections).set(set).where(eq(mcpConnections.id, id));
    if (audit) await db.batch([write, auditInsert(db, audit)]);
    else await write;
    return true;
  }
  const live = patch.status === 'disabled' ? sql`1 = 1` : sql`status != 'disabled'`;
  const guard = sql`EXISTS (SELECT 1 FROM mcp_connections WHERE id = ${id} AND status = ${expectedStatus} AND ${live})`;
  const match = and(
    eq(mcpConnections.id, id),
    eq(mcpConnections.status, expectedStatus),
    patch.status === 'disabled' ? undefined : ne(mcpConnections.status, 'disabled'),
  );
  const write = db
    .update(mcpConnections)
    .set(set)
    .where(match)
    .returning({ id: mcpConnections.id });
  if (!audit) return (await write).length > 0;
  const [, moved] = await db.batch([auditInsertIf(db, audit, guard), write]);
  return moved.length > 0;
}

export async function replaceCredential(
  db: Db,
  id: string,
  input: {
    ciphertext: string;
    status: ConnectionStatus;
    at: number;
    actorId: string;
    expectedStatus: ConnectionStatus;
  },
  audit?: AuditEntry,
): Promise<boolean> {
  const live = input.status === 'disabled' ? sql`1 = 1` : sql`status != 'disabled'`;
  const guard = sql`EXISTS (SELECT 1 FROM mcp_connections WHERE id = ${id} AND status = ${input.expectedStatus} AND ${live})`;
  const match = and(
    eq(mcpConnections.id, id),
    eq(mcpConnections.status, input.expectedStatus),
    input.status === 'disabled' ? undefined : ne(mcpConnections.status, 'disabled'),
  );
  const write = db
    .update(mcpConnections)
    .set({
      credentialCiphertext: input.ciphertext,
      credentialSetAt: input.at,
      credentialSetBy: input.actorId,
      status: input.status,
      active: input.status !== 'disabled',
      updatedAt: input.at,
      updatedBy: input.actorId,
    })
    .where(match)
    .returning({ id: mcpConnections.id });
  if (!audit) return (await write).length > 0;
  const [, moved] = await db.batch([auditInsertIf(db, audit, guard), write]);
  return moved.length > 0;
}

/** Writes a test outcome only while the row is still the one the probe started from. */
export async function recordTestOutcome(
  db: Db,
  id: string,
  expected: { status: ConnectionStatus; credentialSetAt: number | null; serverUrl: string },
  input: {
    status: ConnectionStatus;
    at: number;
    actorId: string;
    lastRequestAt: number;
    lastSuccessAt?: number;
    lastErrorClass?: string | null;
    tools?: string[];
  },
  audit: AuditEntry,
): Promise<boolean> {
  const credential =
    expected.credentialSetAt === null
      ? sql`credential_set_at IS NULL`
      : sql`credential_set_at = ${expected.credentialSetAt}`;
  const guard = sql`EXISTS (SELECT 1 FROM mcp_connections WHERE id = ${id} AND status = ${expected.status} AND status != 'disabled' AND server_url = ${expected.serverUrl} AND ${credential})`;
  const match = and(
    eq(mcpConnections.id, id),
    eq(mcpConnections.status, expected.status),
    expected.credentialSetAt === null
      ? isNull(mcpConnections.credentialSetAt)
      : eq(mcpConnections.credentialSetAt, expected.credentialSetAt),
    eq(mcpConnections.serverUrl, expected.serverUrl),
    ne(mcpConnections.status, 'disabled'),
  );
  const [, moved] = await db.batch([
    auditInsertIf(db, audit, guard),
    db
      .update(mcpConnections)
      .set({
        status: input.status,
        active: input.status !== 'disabled',
        updatedAt: input.at,
        updatedBy: input.actorId,
        lastRequestAt: input.lastRequestAt,
        ...(input.lastSuccessAt === undefined ? {} : { lastSuccessAt: input.lastSuccessAt }),
        ...(input.lastErrorClass === undefined ? {} : { lastErrorClass: input.lastErrorClass }),
        ...(input.tools === undefined ? {} : { tools: input.tools }),
      })
      .where(match)
      .returning({ id: mcpConnections.id }),
  ]);
  return moved.length > 0;
}

export async function setConnectionStatus(
  db: Db,
  id: string,
  input: {
    status: ConnectionStatus;
    at: number;
    actorId: string;
    lastRequestAt?: number;
    lastSuccessAt?: number;
    lastErrorClass?: string | null;
    tools?: string[];
  },
  audit?: AuditEntry,
): Promise<void> {
  const write = db
    .update(mcpConnections)
    .set({
      status: input.status,
      active: input.status !== 'disabled',
      updatedAt: input.at,
      updatedBy: input.actorId,
      ...(input.lastRequestAt === undefined ? {} : { lastRequestAt: input.lastRequestAt }),
      ...(input.lastSuccessAt === undefined ? {} : { lastSuccessAt: input.lastSuccessAt }),
      ...(input.lastErrorClass === undefined ? {} : { lastErrorClass: input.lastErrorClass }),
      ...(input.tools === undefined ? {} : { tools: input.tools }),
    })
    .where(eq(mcpConnections.id, id));
  if (audit) await db.batch([write, auditInsert(db, audit)]);
  else await write;
}

export async function listAllowlist(db: Db): Promise<{ origin: string; createdAt: number }[]> {
  return db
    .select({ origin: mcpAllowlist.origin, createdAt: mcpAllowlist.createdAt })
    .from(mcpAllowlist)
    .orderBy(mcpAllowlist.origin);
}

export async function allowlistOrigins(db: Db): Promise<string[]> {
  const rows = await db.select({ origin: mcpAllowlist.origin }).from(mcpAllowlist);
  return rows.map((row) => row.origin);
}

export async function addAllowlist(
  db: Db,
  input: { origin: string; actorId: string; at: number },
  audit?: AuditEntry,
): Promise<void> {
  const write = db.insert(mcpAllowlist).values({
    origin: input.origin,
    createdAt: input.at,
    createdBy: input.actorId,
  });
  if (audit) await db.batch([write, auditInsert(db, audit)]);
  else await write;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (part) => `\\${part}`);
}

/** Connections whose saved URL is exactly this origin or a path, query, or fragment under it. */
export function serverUrlOnOrigin(origin: string) {
  const escaped = escapeLike(origin);
  return or(
    eq(mcpConnections.serverUrl, origin),
    sql`${mcpConnections.serverUrl} LIKE ${`${escaped}/%`} ESCAPE '\\'`,
    sql`${mcpConnections.serverUrl} LIKE ${`${escaped}?%`} ESCAPE '\\'`,
    sql`${mcpConnections.serverUrl} LIKE ${`${escaped}#%`} ESCAPE '\\'`,
  );
}

/**
 * Moves every connection on the origin off Connected and deletes the allowlist row in one batch.
 * A disabled row stays disabled. Safe to run again after a partial removal.
 */
export async function disallowAllowlistOrigin(
  db: Db,
  input: { origin: string; at: number; actorId: string },
  audits: AuditEntry[],
): Promise<void> {
  const match = serverUrlOnOrigin(input.origin);
  await db.batch([
    db
      .update(mcpConnections)
      .set({
        status: sql`CASE WHEN ${mcpConnections.status} = 'disabled' THEN 'disabled' ELSE 'connection_error' END`,
        active: sql`CASE WHEN ${mcpConnections.status} = 'disabled' THEN 0 ELSE 1 END`,
        tools: [],
        updatedAt: input.at,
        updatedBy: input.actorId,
      })
      .where(match),
    db.delete(mcpAllowlist).where(eq(mcpAllowlist.origin, input.origin)),
    ...audits.map((entry) => auditInsert(db, entry)),
  ]);
}

/** Deletes the connection row. Test results go with it through the foreign key. The ciphertext is the row. */
export async function deleteConnection(db: Db, id: string, audit?: AuditEntry): Promise<boolean> {
  const existing = await db
    .select({ id: mcpConnections.id })
    .from(mcpConnections)
    .where(eq(mcpConnections.id, id))
    .limit(1);
  if (!existing[0]) return false;
  const write = db.delete(mcpConnections).where(eq(mcpConnections.id, id));
  if (audit) await db.batch([write, auditInsert(db, audit)]);
  else await write;
  return true;
}

export async function removeAllowlist(
  db: Db,
  origin: string,
  audit?: AuditEntry,
): Promise<boolean> {
  const existing = await db
    .select({ origin: mcpAllowlist.origin })
    .from(mcpAllowlist)
    .where(eq(mcpAllowlist.origin, origin))
    .limit(1);
  if (!existing[0]) return false;
  const write = db.delete(mcpAllowlist).where(eq(mcpAllowlist.origin, origin));
  if (audit) await db.batch([write, auditInsert(db, audit)]);
  else await write;
  return true;
}

const TEST_KEEP = 20;

export async function addTestResult(
  db: Db,
  input: {
    connectionId: string;
    actorId: string;
    startedAt: number;
    elapsedMs: number;
    outcome: 'success' | 'unauthenticated' | 'failed';
    toolNames: string[];
    attribution: ConnectionAttribution;
    errorClass: string | null;
  },
): Promise<string> {
  const id = newId(input.startedAt);
  await db.insert(mcpTestResults).values({
    id,
    connectionId: input.connectionId,
    actorId: input.actorId,
    startedAt: input.startedAt,
    elapsedMs: input.elapsedMs,
    outcome: input.outcome,
    toolCount: input.toolNames.length,
    toolNames: input.toolNames,
    attribution: input.attribution,
    errorClass: input.errorClass,
  });
  const rows = await db
    .select({ id: mcpTestResults.id })
    .from(mcpTestResults)
    .where(eq(mcpTestResults.connectionId, input.connectionId))
    .orderBy(desc(mcpTestResults.startedAt), desc(mcpTestResults.id));
  const drop = rows.slice(TEST_KEEP).map((row) => row.id);
  if (drop.length > 0) {
    await db
      .delete(mcpTestResults)
      .where(
        and(eq(mcpTestResults.connectionId, input.connectionId), inArray(mcpTestResults.id, drop)),
      );
  }
  return id;
}
