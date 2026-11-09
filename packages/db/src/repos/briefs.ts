import type { Assumptions, BriefStatus } from '@vision/core';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { shareBriefs, users, viewers } from '../schema.js';
import { auditInsertIf, type AuditEntry } from './audit.js';

export type BriefRow = typeof shareBriefs.$inferSelect;

/** The screening's brief with who last changed it (a staff name or the verified viewer address), or null. */
export async function briefOf(db: Db, shareId: string) {
  const [row] = await db
    .select({
      brief: shareBriefs,
      editorName: users.name,
      editorEmail: users.email,
      viewerEmail: viewers.email,
    })
    .from(shareBriefs)
    .leftJoin(users, eq(users.id, shareBriefs.updatedByUser))
    .leftJoin(viewers, eq(viewers.id, shareBriefs.updatedByViewer))
    .where(eq(shareBriefs.shareId, shareId))
    .limit(1);
  return row ?? null;
}

export interface BriefContent {
  assumptions: Assumptions;
  problem: string | null;
  impact: string | null;
  nextStep: string | null;
}

const BRIEF_ACTIONS = ['share.brief_save', 'share.brief_share', 'share.brief_release', 'viewer.brief_edit'];

/**
 * Audit row that commits only if the brief now carries `revision` stamped at `at` and no audit row exists for that
 * revision yet (same batch as the write). Every brief audit carries `metadata.revision`, so each revision has
 * exactly one, even when a refused retry lands in the same millisecond as the write it lost to.
 */
const auditIfRevision = (db: Db, shareId: string, revision: number, at: number, audit: AuditEntry) =>
  auditInsertIf(
    db,
    { ...audit, metadata: { ...audit.metadata, revision } },
    sql`EXISTS (SELECT 1 FROM share_briefs WHERE share_id = ${shareId} AND revision = ${revision} AND updated_at = ${at})
        AND NOT EXISTS (SELECT 1 FROM audit_log WHERE target_type = 'share' AND target_id = ${shareId}
                        AND action IN (${sql.join(
                          BRIEF_ACTIONS.map((a) => sql`${a}`),
                          sql`, `,
                        )})
                        AND json_extract(metadata, '$.revision') = ${revision})`,
  );

/** Starts the brief (revision 1). False when the screening already has one. */
export async function createBrief(
  db: Db,
  input: {
    shareId: string;
    templateId: string;
    templateVersion: number;
    content: BriefContent;
    by: string;
    at: number;
    audit: AuditEntry;
  },
): Promise<boolean> {
  const [inserted] = await db.batch([
    db
      .insert(shareBriefs)
      .values({
        shareId: input.shareId,
        templateId: input.templateId,
        templateVersion: input.templateVersion,
        ...input.content,
        status: 'draft',
        revision: 1,
        createdBy: input.by,
        createdAt: input.at,
        updatedAt: input.at,
        updatedByUser: input.by,
      })
      .onConflictDoNothing()
      .returning({ shareId: shareBriefs.shareId }),
    auditIfRevision(db, input.shareId, 1, input.at, input.audit),
  ]);
  return inserted.length > 0;
}

export type BriefEditor = { user: string } | { viewer: string };

/**
 * Replaces the content when the brief is still at `expected` and not released (a viewer also needs it shared with
 * them). Bumps the revision; the audit row commits with it. False when stale, released or not visible to a viewer.
 */
export async function updateBrief(
  db: Db,
  input: {
    shareId: string;
    expected: number;
    content: BriefContent;
    template?: { id: string; version: number };
    editor: BriefEditor;
    at: number;
    audit: AuditEntry;
  },
): Promise<boolean> {
  const next = input.expected + 1;
  const byViewer = 'viewer' in input.editor;
  const [updated] = await db.batch([
    db
      .update(shareBriefs)
      .set({
        ...input.content,
        ...(input.template
          ? { templateId: input.template.id, templateVersion: input.template.version }
          : {}),
        revision: next,
        updatedAt: input.at,
        updatedByUser: 'user' in input.editor ? input.editor.user : null,
        updatedByViewer: 'viewer' in input.editor ? input.editor.viewer : null,
      })
      .where(
        and(
          eq(shareBriefs.shareId, input.shareId),
          eq(shareBriefs.revision, input.expected),
          byViewer ? eq(shareBriefs.status, 'with_buyer') : ne(shareBriefs.status, 'released'),
        ),
      )
      .returning({ revision: shareBriefs.revision }),
    auditIfRevision(db, input.shareId, next, input.at, input.audit),
  ]);
  return updated.length > 0;
}

/**
 * Shares the brief with the link's viewers or releases it (keeping `releasedText` as it is). Only from `expected`
 * and never once released; sharing only from a draft. False otherwise.
 */
export async function setBriefStatus(
  db: Db,
  input: {
    shareId: string;
    expected: number;
    status: Exclude<BriefStatus, 'draft'>;
    releasedText?: string;
    by: string;
    at: number;
    audit: AuditEntry;
  },
): Promise<boolean> {
  const next = input.expected + 1;
  const release = input.status === 'released';
  const [updated] = await db.batch([
    db
      .update(shareBriefs)
      .set({
        status: input.status,
        revision: next,
        updatedAt: input.at,
        updatedByUser: input.by,
        updatedByViewer: null,
        ...(release
          ? { releasedAt: input.at, releasedBy: input.by, releasedText: input.releasedText ?? '' }
          : {}),
      })
      .where(
        and(
          eq(shareBriefs.shareId, input.shareId),
          eq(shareBriefs.revision, input.expected),
          release ? ne(shareBriefs.status, 'released') : eq(shareBriefs.status, 'draft'),
        ),
      )
      .returning({ revision: shareBriefs.revision }),
    auditIfRevision(db, input.shareId, next, input.at, input.audit),
  ]);
  return updated.length > 0;
}
