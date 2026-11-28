import type { NotificationItem } from './portal';

export interface NotificationView {
  text: string;
  /** Where the notification leads; null for a kind this version does not know. */
  to: string | null;
}

/** An id is only safe in a path once it is encoded. A slash, question mark or hash would change the route. */
function pathId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? encodeURIComponent(value) : null;
}

/** Plain-language text and destination for a notification. Unknown kinds still show, without a link. */
export function describeNotification(
  n: Pick<NotificationItem, 'kind' | 'payload'>,
): NotificationView {
  const p = n.payload ?? {};
  const videoId = pathId(p['videoId']);
  const shareId = pathId(p['shareId']);
  switch (n.kind) {
    case 'version_ready':
      return {
        text: 'A video has finished processing and is ready for review.',
        to: videoId ? `/admin/review/${videoId}` : null,
      };
    case 'version_failed':
      return {
        text: 'A video could not be processed.',
        to: videoId ? `/admin/videos/${videoId}` : null,
      };
    case 'video_names_customer':
      return {
        text: 'A published Anonymised video mentions a customer that was added later. Review it.',
        to: videoId ? `/admin/videos/${videoId}` : null,
      };
    case 'share_flagged':
      return {
        text: 'A screening now includes a video that names a customer.',
        to: shareId ? `/screenings/${shareId}` : null,
      };
    case 'share_forwarded':
      return {
        text: p['email']
          ? `${p['email']} opened a forwarded link to your screening.`
          : 'Someone opened a forwarded link to your screening.',
        to: shareId ? `/screenings/${shareId}` : null,
      };
    default:
      return { text: 'You have a new notification.', to: null };
  }
}
