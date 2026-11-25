import { hasSection, type Section } from './roles.js';

/** Stub bid routes. The section after `/api/bids` is the one a caller must hold. */
const BID_PATH_SECTION: Readonly<Record<string, Section>> = {
  '/api/bids': 'bid',
  '/api/bids/qualify': 'bid.qualify',
  '/api/bids/solution': 'bid.solution',
  '/api/bids/pricing': 'bid.pricing',
  '/api/bids/pricing/approve': 'bid.pricing.approve',
  '/api/bids/drafting': 'bid.drafting',
  '/api/bids/reviews': 'bid.reviews',
  '/api/bids/approve': 'bid.approve',
};

export type BidDecision = 'ok' | 'not_found' | 'forbidden';

/**
 * Without `bid`, the pipeline does not exist (404). With `bid` but not the
 * section the path needs, the call is refused (403).
 */
function isFactsPath(path: string): boolean {
  return path === '/api/bids/facts' || path.startsWith('/api/bids/facts/');
}

/** A bid id and the draft actions. Section paths such as /api/bids/pricing are not ids. */
function isBidItemPath(path: string): boolean {
  const match = /^\/api\/bids\/([0-9A-HJKMNP-TV-Z]{26})(\/.*)?$/.exec(path);
  if (!match) return false;
  const rest = match[2] ?? '';
  return (
    rest === '' ||
    rest === '/export' ||
    rest === '/share' ||
    rest === '/send' ||
    rest === '/send/preview' ||
    /^\/fields\/[a-z0-9_]+\/validate$/.test(rest)
  );
}

export function bidAccess(sections: readonly string[], path: string): BidDecision {
  if (path !== '/api/bids' && !path.startsWith('/api/bids/')) return 'ok';
  if (!hasSection(sections, 'bid')) return 'not_found';
  // Exact section paths stay exact, so /api/bids/pricing is not a fact id.
  if (Object.prototype.hasOwnProperty.call(BID_PATH_SECTION, path)) {
    const section = BID_PATH_SECTION[path] as string;
    if (!hasSection(sections, section)) return 'forbidden';
    return 'ok';
  }
  if (isFactsPath(path)) return 'ok';
  if (isBidItemPath(path)) return 'ok';
  return 'not_found';
}

export const BID_PATHS: readonly string[] = Object.keys(BID_PATH_SECTION);
