/** Audit action names written by the admin API, and the retention bounds the settings screen enforces. */

export const AUDIT_ACTIONS = [
  'video.update',
  'video.publish',
  'video.archive',
  'video.unarchive',
  'video.delete',
  'version.reprocess',
  'source.delete',
  'version.analysis_update',
  'detection.confirm',
  'detection.dismiss',
  'video.customer_flag',
  'video.rights_update',
  'taxonomy.create',
  'taxonomy.update',
  'taxonomy.deactivate',
  'taxonomy.delete',
  'customer.create',
  'customer.update',
  'customer.delete',
  'ignored_org.create',
  'ignored_org.delete',
  'user.role_change',
  'user.disable',
  'user.enable',
  'allowed_domain.create',
  'allowed_domain.delete',
  'settings.update',
  'settings.rooms_update',
  'share.create',
  'share.named_ack',
  'share.extend',
  'share.revoke',
  'share.link_view',
  'share.question_answer',
  'share.brief_save',
  'share.brief_share',
  'share.brief_release',
  'viewer.brief_edit',
  'viewer.verify',
  'staff.signin',
  'privacy.export',
  'privacy.erase',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** How long view events and the audit log are kept (months). */
export const DEFAULT_RETENTION_MONTHS = 24;
export const MIN_RETENTION_MONTHS = 1;
export const MAX_RETENTION_MONTHS = 60;
