const startsWithSegment = (path: string, prefix: string) =>
  path === prefix || path.startsWith(`${prefix}/`);

/** `path` must be the decoded path the router sees (`c.req.path`) so gates and routes agree. */
export const isApiPath = (path: string) => startsWithSegment(path, '/api');
export const isInternalPath = (path: string) => startsWithSegment(path, '/internal');

/** Hashed build output. A missing file must not be replaced with the page. */
export const isAssetPath = (path: string) => startsWithSegment(path, '/assets');

/**
 * Percent-decodes to attempt before giving up. Three encodings of a slash (`%25252F`) still
 * settle inside this bound. One more layer does not, and that request is treated as sensitive.
 */
const PATH_DECODE_BOUND = 4;

const SENSITIVE_PREFIXES = [
  '/s',
  '/d',
  '/auth/s',
  '/api/public',
  '/assets',
  '/sign-in/link',
  '/api/auth/link',
] as const;

interface CanonicalPath {
  /** Decoded and lowercased, with repeated slashes collapsed, before `.` and `..` are applied. */
  surface: string;
  /** `surface` with dot segments resolved. */
  path: string;
}

/**
 * The path security headers, the confirm-page cache, and prefetch exclusions compare.
 * Decodes until the text is stable, folds case, collapses slashes, and resolves dot segments.
 * Case is folded even where the page router is case-sensitive (`/s`, `/sign-in/link`): a mixed-case
 * URL still has the secret in the address. The page itself stays on the canonical route.
 * `null` means fail closed: decoding threw, the bound is the only reason it stopped, or a `%` remains.
 * A secret that `..` would remove is still sensitive, because that secret is in the request path.
 */
function canonicalRequestPath(path: string): CanonicalPath | null {
  let current = path;
  let stable = false;
  for (let i = 0; i < PATH_DECODE_BOUND; i += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (decoded === current) {
      stable = true;
      break;
    }
    current = decoded;
  }
  if (!stable || current.includes('%')) return null;
  const surface = collapseSlashes(current.toLowerCase());
  const resolved = resolveDots(surface);
  if (surface.includes('%') || resolved.includes('%')) return null;
  return { surface, path: resolved };
}

function collapseSlashes(path: string): string {
  // Repeated slashes are collapsed first, so a trailing run is already one slash.
  // Stripping that one slash (`/\/$/`) and stripping one or more (`/\/+$/`) delete the same character.
  // The only path the length guard changes is `/`: stripping it yields `''`. Neither spelling matches a
  // sensitive prefix, so the guard does not change a header. The mutants of this strip are equivalent.
  const collapsed = path.replace(/\/{2,}/g, '/');
  if (collapsed.length > 1 && collapsed.endsWith('/')) return collapsed.replace(/\/+$/, '');
  return collapsed === '' ? '/' : collapsed;
}

function resolveDots(path: string): string {
  const absolute = path.startsWith('/');
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  if (!absolute) return segments.join('/');
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

function matchesRoute(canonical: CanonicalPath, prefix: string): boolean {
  return startsWithSegment(canonical.surface, prefix) || startsWithSegment(canonical.path, prefix);
}

function matchesSensitive(canonical: CanonicalPath): boolean {
  return SENSITIVE_PREFIXES.some((prefix) => matchesRoute(canonical, prefix));
}

/** What a cache or a link prefetcher must not store. `no-store-private` is a path we could not read. */
export type PrefetchExclusion = 'no-store-private' | 'confirm-page' | 'none';

export function prefetchExclusion(path: string): PrefetchExclusion {
  const canonical = canonicalRequestPath(path);
  if (canonical === null) return 'no-store-private';
  if (matchesRoute(canonical, '/sign-in/link')) return 'confirm-page';
  return 'none';
}

/** The admin confirm page. The single-use token is a path segment, so the document must not be referred or cached. */
export const isSignInLinkPage = (path: string) => prefetchExclusion(path) === 'confirm-page';

/**
 * Pages and endpoints whose URL carries a secret. Same-origin requests use this response's policy, so a confirm
 * page that stays on the default sends the token in Referer. `/d` is a landing document share. Built assets are
 * included because a stylesheet's own policy, not the page's, governs what its fonts and images send.
 * `/api/auth/link/:token` is the URL the email opens. A path that cannot be canonicalised is included: the token
 * may still be sitting in the undecoded spelling.
 */
export const isNoReferrerPath = (path: string) => {
  const canonical = canonicalRequestPath(path);
  if (canonical === null) return true;
  return matchesSensitive(canonical);
};

/** Playback routes authenticate by grant alone: no session is looked up for them, so a cookie never costs a database read. */
export const isPlayPath = (path: string) => startsWithSegment(path, '/api/play');

/** The staff shell that compiles recognition. A public share page is not this path. */
export const isKnowledgeShell = (path: string) => startsWithSegment(path, '/knowledge');

/** Bid Pipeline reads a scan in the browser, on the same recognition path as Knowledge. */
export const isBidShell = (path: string) => startsWithSegment(path, '/bids');

/**
 * The recognition worker is its own response, so the compile permission has to be on that response.
 * Language files in the same directory are not scripts. A public share is not this path.
 */
export const isOcrAsset = (path: string) => startsWithSegment(path, '/assets/tesseract');
