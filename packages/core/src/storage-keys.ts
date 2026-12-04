/** Object-store key layout (spec §6). Pure string building: no storage access. */

export const RENDITIONS = ['1080p', '720p', '480p'] as const;
export type Rendition = (typeof RENDITIONS)[number];

const MAX_NAME_LENGTH = 120;
const FALLBACK_NAME = 'file';
const MAX_TITLE_LENGTH = 200;
const FALLBACK_TITLE = 'Untitled';

/** Idempotent: strips what is not allowed, collapses runs of `-` and `.`, drops leading dots. */
function clean(name: string): string {
  return name
    .replace(/[^A-Za-z0-9._-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '');
}

/**
 * A filename that is safe inside an object key and a download header: only `[A-Za-z0-9._-]`
 * (everything else becomes `-`), repeats collapsed, at most 120 characters (a short extension
 * survives truncation), never empty and never starting with `.`.
 */
export function safeFilename(name: string): string {
  let out = clean(name);
  if (out.length > MAX_NAME_LENGTH) {
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(out)?.[0] ?? '';
    out = clean(out.slice(0, MAX_NAME_LENGTH - ext.length) + ext);
  }
  return out === '' ? FALLBACK_NAME : out;
}

/** Default title for a new video: the filename without its extension, trimmed, at most 200 characters. */
export function titleFromFilename(filename: string): string {
  const name = filename.trim();
  const ext = /\.[A-Za-z0-9]{1,10}$/.exec(name);
  const stem = ext && ext.index > 0 ? name.slice(0, ext.index) : name;
  const title = stem.trim().slice(0, MAX_TITLE_LENGTH).trim();
  return title === '' ? FALLBACK_TITLE : title;
}

const versionPrefix = (videoId: string, versionId: string) =>
  `videos/${videoId}/versions/${versionId}`;

/** The uploaded final cut of a version. */
export const versionSourceKey = (videoId: string, versionId: string, filename: string) =>
  `${versionPrefix(videoId, versionId)}/source/${safeFilename(filename)}`;

/** Prefix of one rendition's playlist and segments (no trailing slash). */
export const hlsPrefix = (videoId: string, versionId: string, rendition: Rendition) =>
  `${versionPrefix(videoId, versionId)}/hls/${rendition}`;

export const posterKey = (videoId: string, versionId: string) =>
  `${versionPrefix(videoId, versionId)}/poster.jpg`;

/** `n` is the frame's index as the media container named it: a string keeps its zero padding (`000`). */
export const frameKey = (videoId: string, versionId: string, n: number | string) =>
  `${versionPrefix(videoId, versionId)}/frames/${n}.jpg`;

export const audioKey = (videoId: string, versionId: string, n: number) =>
  `${versionPrefix(videoId, versionId)}/audio/${n}.mp3`;

export const analysisKey = (videoId: string, versionId: string) =>
  `${versionPrefix(videoId, versionId)}/analysis/media.json`;

/** Original bytes of an uploaded knowledge item. The tenant for an upload is `local`. */
export const knowledgeOriginalKey = (itemId: string) => `knowledge/local/${itemId}/original`;

/** Extracted plain text for that item. */
export const knowledgeTextKey = (itemId: string) => `knowledge/local/${itemId}/text.md`;

/** Every object stored for one knowledge item. */
export const knowledgeItemPrefix = (itemId: string) => `knowledge/local/${itemId}/`;

/** One picture or video placed on a bid. */
export const bidAssetKey = (bidId: string, assetId: string) =>
  `bids/local/${bidId}/assets/${assetId}`;

/** Every object stored for one bid. */
export const bidAssetPrefix = (bidId: string) => `bids/local/${bidId}/`;

/** An admin-only raw/source file attached to a video. */
export const sourceFileKey = (videoId: string, sourceId: string, filename: string) =>
  `sources/${videoId}/${sourceId}/${safeFilename(filename)}`;

export type ParsedUploadKey =
  | { kind: 'final'; videoId: string; versionId: string }
  | { kind: 'source'; videoId: string; sourceId: string };

/** Recovers the ids an upload key was built from; null for any other key. */
export function parseUploadKey(key: string): ParsedUploadKey | null {
  const final = /^videos\/([^/]+)\/versions\/([^/]+)\/source\/[^/]+$/.exec(key);
  if (final?.[1] && final[2]) return { kind: 'final', videoId: final[1], versionId: final[2] };
  const source = /^sources\/([^/]+)\/([^/]+)\/[^/]+$/.exec(key);
  if (source?.[1] && source[2]) return { kind: 'source', videoId: source[1], sourceId: source[2] };
  return null;
}

/**
 * An upload key with its filename segment removed. Null for any other key, so a log can name the
 * object without quoting the customer filename that `safeFilename` put in the last segment.
 */
export function uploadKeyPrefix(key: string): string | null {
  if (parseUploadKey(key) === null) return null;
  const slash = key.lastIndexOf('/');
  return slash <= 0 ? null : key.slice(0, slash);
}

const SAFE_ADDRESS_CHAR = 'a-z0-9_%+-';
const MEDIA_EXTENSION = /\.(mp4|mov|webm|mkv)$/i;

/**
 * True when the key's filename is `safeFilename` of a name that contains this address.
 * `@` is already `-`. A `-` is a word boundary, because that is what a space or `@` became.
 * A letter is not, so `joann@x.com` does not match an erase of `ann@x.com`. One media
 * extension is ignored; a further domain label (`ann@x.com.au`) is not.
 * `safeFilename('notes-ann@x.com')` and `safeFilename('notes ann@x.com')` are the same string,
 * so a hyphenated local-part collides with a separate word. Erase removes both.
 */
export function keyHoldsAddress(key: string, email: string): boolean {
  const token = safeFilename(email);
  if (token === '' || token === FALLBACK_NAME) return false;
  const segment = key.slice(key.lastIndexOf('/') + 1);
  const stem = segment.replace(MEDIA_EXTENSION, '');
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|-)${escaped}(?=$|-|\\.(?![${SAFE_ADDRESS_CHAR}]))`, 'i');
  return re.test(stem);
}
