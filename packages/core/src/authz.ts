import { hasSection, type Section } from './access/roles.js';
import { AppError } from './errors.js';

/** Stored on `users.role` so existing rows stay readable. Access checks do not use it. */
export type Role = 'admin' | 'member';

export const ACTIONS = [
  'video.read_published',
  'video.read_unpublished',
  'video.write',
  'source.read',
  'source.write',
  'taxonomy.write',
  'user.manage',
  'share.create',
  'share.read_own',
  'share.read_all',
  'share.revoke_own',
  'share.revoke_any',
  'audit.read',
  'privacy.manage',
  'settings.write',
  'proposal.create',
  'proposal.read',
  'proposal.export',
  'proposal.share',
  'proposal.approve_price',
  'outcomes.record',
  'winloss.read',
  'access.review',
] as const;

export type Action = (typeof ACTIONS)[number];

const MEMBER_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'video.read_published',
  'share.create',
  'share.read_own',
  'share.revoke_own',
]);

const ACTION_SET: ReadonlySet<string> = new Set(ACTIONS);

/**
 * Every action belongs to one section. Holding that section is what grants it.
 * `videos` and `shares` are exactly what a member can do today. The admin screens
 * live on `platform.admin`.
 */
export const ACTION_SECTION: Readonly<Record<Action, Section>> = {
  'video.read_published': 'videos',
  'video.read_unpublished': 'platform.admin',
  'video.write': 'platform.admin',
  'source.read': 'platform.admin',
  'source.write': 'platform.admin',
  'taxonomy.write': 'platform.admin',
  'user.manage': 'platform.admin',
  'share.create': 'shares',
  'share.read_own': 'shares',
  'share.read_all': 'platform.admin',
  'share.revoke_own': 'shares',
  'share.revoke_any': 'platform.admin',
  'audit.read': 'platform.admin',
  'privacy.manage': 'platform.admin',
  'settings.write': 'platform.admin',
  'proposal.create': 'bid.drafting',
  'proposal.read': 'bid',
  'proposal.export': 'bid.drafting',
  'proposal.share': 'bid',
  'proposal.approve_price': 'bid.pricing.approve',
  'outcomes.record': 'winloss',
  'winloss.read': 'winloss',
  'access.review': 'access.admin',
};

export interface SectionHolder {
  sections: readonly string[];
}

/**
 * A legacy role string still answers the admin/member switch, unchanged.
 * A holder of sections is allowed when any granted section owns the action.
 * Unknown actions, unknown roles and unknown sections are denied.
 */
export function can(subject: Role | SectionHolder, action: Action): boolean {
  if (!ACTION_SET.has(action)) return false;
  if (typeof subject !== 'string') {
    return hasSection(subject.sections, ACTION_SECTION[action]);
  }
  switch (subject) {
    case 'admin':
      return true;
    case 'member':
      return MEMBER_ACTIONS.has(action);
    default:
      return false;
  }
}

export function assertCan(subject: Role | SectionHolder, action: Action): void {
  if (!can(subject, action)) throw new AppError('forbidden', 'You do not have access to do that.');
}
