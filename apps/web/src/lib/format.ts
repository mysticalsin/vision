const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const NUMBER = new Intl.NumberFormat('en-GB');

/** `1 Nov 2026` from epoch milliseconds. */
export const formatDate = (ms: number): string => DATE.format(new Date(ms));

/** `1 Nov 2026, 14:05` from epoch milliseconds. */
export const formatDateTime = (ms: number): string => DATE_TIME.format(new Date(ms));

const DATE_TIME_ZONE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
});

/** The same clock time, with the timezone named, so a time is not an unmarked number. */
export const formatDateTimeWithZone = (ms: number): string => DATE_TIME_ZONE.format(new Date(ms));

const UTC_DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

/** `3 Nov 2026, 16:44:00 UTC`. The analytics window is epoch arithmetic, so the zone is UTC. */
export const formatUtcDateTime = (ms: number): string => UTC_DATE_TIME.format(new Date(ms));

const UTC_MINUTE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

/** `3 Nov 2026, 16:44 UTC`. Minute precision for a person reading a report. */
export const formatUtcMinute = (ms: number): string => UTC_MINUTE.format(new Date(ms));

export const formatNumber = (n: number): string => NUMBER.format(n);

/** `75` -> `1:15`; `3725` -> `1:02:05`. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** `1536` -> `1.5 KB`. Binary units, one decimal from MB up. */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, bytes);
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${i === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

const RELATIVE = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });
const STEPS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000_000],
  ['month', 2_592_000_000],
  ['week', 604_800_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

/** `3 hours ago`, `yesterday`, `in 2 days`; `now` is injectable for tests. */
export function formatRelative(ms: number, now: number = Date.now()): string {
  const diff = ms - now;
  for (const [unit, size] of STEPS) {
    // Whole units. Rounding calls 91 seconds "2 minutes ago" and 95 seconds ahead "in 2 minutes".
    if (Math.abs(diff) >= size) return RELATIVE.format(Math.trunc(diff / size), unit);
  }
  return 'just now';
}

/** Initials for an avatar: first letter or digit of the first two words, else of the email. */
export function initialsOf(name: string, email: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const source = words.length > 0 ? words : [email.split('@')[0] ?? ''];
  const letters = source
    .slice(0, 2)
    .map(firstLetter)
    .filter((letter) => letter !== '');
  if (letters.length > 0) return letters.join('');
  const fromEmail = firstLetter(email.split('@')[0] ?? '');
  return fromEmail || '?';
}

function firstLetter(word: string): string {
  for (const char of word) {
    if (/\p{L}|\p{N}/u.test(char)) return char.toUpperCase();
  }
  return '';
}

/** Text a person wrote, without control or bidi characters. Line breaks stay. */
export function plainText(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += char;
      continue;
    }
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || /\p{Cf}/u.test(char)) {
      continue;
    }
    out += char;
  }
  return out;
}

const PERCENT = new Intl.NumberFormat('en-GB', { style: 'percent', maximumFractionDigits: 0 });

/** `0.734` -> `73%`. */
export const formatPercent = (ratio: number): string => PERCENT.format(ratio);

/** Watch time for people: `42 s`, `12 min`, `1 h 05 min`. */
export function formatWatchTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

const LONG_DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/** `4 December 2026` from epoch milliseconds. */
export const formatLongDate = (ms: number): string => LONG_DATE.format(new Date(ms));

/**
 * Encodes a single email address for a `mailto:` URI (RFC 6068): keeps the first `@`
 * literal so mail clients recognize `local@domain`, while percent-encoding `?`, `&`, `,`,
 * `#`, and control characters so extra headers or recipients cannot be injected.
 */
export function mailtoAddress(email: string): string {
  const at = email.indexOf('@');
  if (at === -1) return encodeURIComponent(email);
  return `${encodeURIComponent(email.slice(0, at))}@${encodeURIComponent(email.slice(at + 1))}`;
}
