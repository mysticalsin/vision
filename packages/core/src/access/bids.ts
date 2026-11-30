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

const BID_ITEM = /^\/api\/bids\/([0-9A-HJKMNP-TV-Z]{26})(\/.*)?$/;
const FIELD_VALIDATE = /^\/fields\/[a-z0-9_]+\/validate$/;
const BID_ASSET = /^\/assets\/[0-9A-HJKMNP-TV-Z]{26}$/;

/** A bid id and the draft actions. Section paths such as /api/bids/pricing are not ids. */
function isBidItemPath(path: string): boolean {
  const match = BID_ITEM.exec(path);
  if (!match) return false;
  const rest = match[2] ?? '';
  if (
    rest === '' ||
    rest === '/export' ||
    rest === '/share' ||
    rest === '/review' ||
    rest === '/assets' ||
    rest === '/answers/docx' ||
    rest === '/answers/pptx' ||
    rest === '/answers/txt'
  ) {
    return true;
  }
  return FIELD_VALIDATE.test(rest) || BID_ASSET.test(rest);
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
  if (path === '/api/bids/model-key') return 'ok';
  if (isBidItemPath(path)) return 'ok';
  return 'not_found';
}

export const BID_PATHS: readonly string[] = Object.keys(BID_PATH_SECTION);
