const startsWithSegment = (path: string, prefix: string) =>
  path === prefix || path.startsWith(`${prefix}/`);

/** `path` must be the decoded path the router sees (`c.req.path`) so gates and routes agree. */
export const isApiPath = (path: string) => startsWithSegment(path, '/api');
export const isInternalPath = (path: string) => startsWithSegment(path, '/internal');

/** Hashed build output. A missing file must not be replaced with the page. */
export const isAssetPath = (path: string) => startsWithSegment(path, '/assets');

/** The admin confirm page. The single-use token is a path segment, so the document must not be referred or cached. */
export const isSignInLinkPage = (path: string) => startsWithSegment(path, '/sign-in/link');

/**
 * Pages and endpoints whose URL carries a secret. Same-origin requests use this response's policy, so a confirm
 * page that stays on the default sends the token in Referer. Built assets are included because a stylesheet's own
 * policy, not the page's, governs what its fonts and images send. `/api/auth/link/:token` is the URL the email opens.
 */
export const isNoReferrerPath = (path: string) =>
  startsWithSegment(path, '/s') ||
  startsWithSegment(path, '/auth/s') ||
  startsWithSegment(path, '/api/public') ||
  startsWithSegment(path, '/assets') ||
  isSignInLinkPage(path) ||
  startsWithSegment(path, '/api/auth/link');

/** Playback routes authenticate by grant alone: no session is looked up for them, so a cookie never costs a database read. */
export const isPlayPath = (path: string) => startsWithSegment(path, '/api/play');

/** The staff shell that compiles recognition. A public share page is not this path. */
export const isKnowledgeShell = (path: string) => startsWithSegment(path, '/knowledge');

/**
 * The recognition worker is its own response, so the compile permission has to be on that response.
 * Language files in the same directory are not scripts. A public share is not this path.
 */
export const isOcrAsset = (path: string) => startsWithSegment(path, '/assets/tesseract');
