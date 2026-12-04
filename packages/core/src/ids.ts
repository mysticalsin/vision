// Crockford base32 alphabet (no I, L, O, U), as used by ULID.
const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LEN = 10;
const RANDOM_LEN = 16;

/**
 * ULID: 48-bit epoch-ms timestamp + 80 bits of randomness, 26 chars.
 * Randomness comes from Web Crypto (available on Workers, Node 22 and browsers).
 * Not monotonic within one millisecond; ordering is by time only.
 */
/** Cloudflare Workflows rejects an instance id longer than this. */
const WORKFLOW_INSTANCE_LIMIT = 100;

/**
 * Instance id for one processing attempt. The caller stores it on the version in the same
 * step that begins the attempt, then passes it to `workflow.start`.
 */
export function processingInstanceId(versionId: string, now: number = Date.now()): string {
  const id = `${versionId}-${newId(now)}`;
  if (id.length > WORKFLOW_INSTANCE_LIMIT) throw new Error('workflow instance id is too long');
  return id;
}

export function newId(now: number = Date.now()): string {
  let time = '';
  let t = now;
  for (let i = 0; i < TIME_LEN; i++) {
    time = ENCODING.charAt(t % 32) + time;
    t = Math.floor(t / 32);
  }
  // 256 is a multiple of 32, so `byte & 31` is unbiased.
  const bytes = crypto.getRandomValues(new Uint8Array(RANDOM_LEN));
  let random = '';
  for (const byte of bytes) random += ENCODING.charAt(byte & 31);
  return time + random;
}

/**
 * A ULID-shaped id derived from `key` (SHA-256), the same every time. For rows that must exist at most once
 * per key (insert it with ON CONFLICT DO NOTHING). The timestamp part carries no time: it is hash bits.
 */
export async function stableId(key: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)),
  );
  let out = '';
  for (let i = 0; i < TIME_LEN + RANDOM_LEN; i++) {
    const bit = i * 5;
    const window = ((digest[bit >> 3] ?? 0) << 8) | (digest[(bit >> 3) + 1] ?? 0);
    out += ENCODING.charAt((window >> (11 - (bit & 7))) & 31);
  }
  return out;
}

export function normalizeEmail(s: string): string {
  return s.trim().toLowerCase();
}

/**
 * Expansions from Unicode CaseFolding.txt status F (full), applied after `toLowerCase()`.
 * `toLowerCase()` already maps U+0130 to i + combining dot. U+1E9E lowercases to U+00DF, which this table then expands.
 */
const FULL_CASE_FOLD: Record<string, string> = {
  '\u00DF': 'ss',
  '\u0149': '\u02BC\u006E',
  '\u01F0': 'j\u030C',
  '\u0390': '\u03B9\u0308\u0301',
  '\u03B0': '\u03C5\u0308\u0301',
  '\u0587': '\u0565\u0582',
  '\u1E96': 'h\u0331',
  '\u1E97': 't\u0308',
  '\u1E98': 'w\u030A',
  '\u1E99': 'y\u030A',
  '\u1E9A': 'a\u02BE',
  '\u1F50': '\u03C5\u0313',
  '\u1F52': '\u03C5\u0313\u0300',
  '\u1F54': '\u03C5\u0313\u0301',
  '\u1F56': '\u03C5\u0313\u0342',
  '\u1FB6': '\u03B1\u0342',
  '\u1FC6': '\u03B7\u0342',
  '\u1FD2': '\u03B9\u0308\u0300',
  '\u1FD3': '\u03B9\u0308\u0301',
  '\u1FD6': '\u03B9\u0342',
  '\u1FD7': '\u03B9\u0308\u0342',
  '\u1FE2': '\u03C5\u0308\u0300',
  '\u1FE3': '\u03C5\u0308\u0301',
  '\u1FE4': '\u03C1\u0313',
  '\u1FE6': '\u03C5\u0342',
  '\u1FE7': '\u03C5\u0308\u0342',
  '\u1FF6': '\u03C9\u0342',
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
  '\uFB13': '\u0574\u0576',
  '\uFB14': '\u0574\u0565',
  '\uFB15': '\u0574\u056B',
  '\uFB16': '\u057E\u0576',
  '\uFB17': '\u0574\u056D',
};

/**
 * Full Unicode case fold of `value`, without trimming. ASCII letters follow ordinary lowercasing.
 * U+0130 and U+0069 U+0307 fold to the same string. U+00DF and U+1E9E both fold to `ss`.
 * Fullwidth letters fold to fullwidth lowercase, not to ASCII.
 */
export function caseFold(value: string): string {
  const nfc = value.normalize('NFC').toLowerCase();
  let folded = '';
  for (const ch of nfc) folded += FULL_CASE_FOLD[ch] ?? ch;
  return folded.normalize('NFC');
}

/** Identity fold for privacy matching and the erase job key: trim, then {@link caseFold}. */
export function foldIdentity(value: string): string {
  return caseFold(value.trim());
}

/** Domain part (after the last `@`), normalized; empty string when there is no `@`. */
export function emailDomain(email: string): string {
  const normalized = normalizeEmail(email);
  const at = normalized.lastIndexOf('@');
  return at === -1 ? '' : normalized.slice(at + 1);
}

/**
 * Human-readable name guessed from an email address, for accounts created on first sign-in:
 * `owner.person@vision.invalid` becomes `Owner Person`. A `+tag` suffix is dropped; when nothing
 * usable is left the raw local part is returned.
 */
export function displayNameFromEmail(email: string): string {
  const local = normalizeEmail(email).split('@')[0] ?? '';
  const words = (local.split('+')[0] ?? '').split(/[._-]+/).filter((w) => w !== '');
  if (words.length === 0) return local;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}
