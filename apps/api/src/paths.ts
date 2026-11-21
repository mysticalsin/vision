const startsWithSegment = (path: string, prefix: string) =>
  path === prefix || path.startsWith(`${prefix}/`);

/** `path` must be the decoded path the router sees (`c.req.path`) so gates and routes agree. */
export const isApiPath = (path: string) => startsWithSegment(path, '/api');
export const isInternalPath = (path: string) => startsWithSegment(path, '/internal');

/**
 * Pages and endpoints that carry share tokens in the URL: never leak them through Referer. The built assets are
 * included because a stylesheet's own policy, not the page's, governs what its fonts and images send.
 */
/** Hashed build output. A missing file must not be replaced with the page. */
export const isAssetPath = (path: string) => startsWithSegment(path, '/assets');

export const isNoReferrerPath = (path: string) =>
  startsWithSegment(path, '/s') ||
  startsWithSegment(path, '/auth/s') ||
  startsWithSegment(path, '/api/public') ||
  startsWithSegment(path, '/assets');

/** Playback routes authenticate by grant alone: no session is looked up for them, so a cookie never costs a database read. */
export const isPlayPath = (path: string) => startsWithSegment(path, '/api/play');

/** The staff shell that compiles recognition. A public share page is not this path. */
export const isKnowledgeShell = (path: string) => startsWithSegment(path, '/knowledge');

/**
 * A recognition worker is its own response, so the compile permission has to be on that response.
 * Tesseract lives under /assets/tesseract. An in-app reader worker, if the bundler emits one, lives
 * under /assets/ocr. Language files in those directories are not scripts. A public share is not this path.
 */
export const isOcrAsset = (path: string) =>
  startsWithSegment(path, '/assets/tesseract') || startsWithSegment(path, '/assets/ocr');
