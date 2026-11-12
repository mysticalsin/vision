import { AppError, shareState, type GrantClaims } from '@vision/core';
import { users, viewers, type Db } from '@vision/db';

/**
 * Who may keep fetching a segment. Called after the grant signature and expiry check, and before
 * the file is read. One indexed D1 read: a staff grant reads `users` by primary key; a viewer grant
 * reads one join of `shares`, `viewers`, and `share_items`. A revocation epoch is the same one read
 * plus a new column and a new grant field, so this re-check is the cheaper change.
 */
export async function assertPlaybackSubject(
  db: Db,
  now: number,
  claims: GrantClaims,
): Promise<void> {
  const [kind, subjectId] = claims.sub.split(':');
  if (kind === 'user' && subjectId) {
    const user = await users.findById(db, subjectId);
    if (user && user.disabledAt === null) return;
  }
  if (kind === 'viewer' && subjectId && claims.shareId) {
    const share = await viewers.grantContext(db, {
      shareId: claims.shareId,
      viewerId: subjectId,
      videoId: claims.videoId,
    });
    if (share && shareState(share, now) === 'active') return;
  }
  throw new AppError('forbidden', 'Playback is no longer available');
}
