const MAX_LOCATOR_NAME = 200;

/** Cc and Cf: C0, DEL, C1, bidi controls, and the other format characters. */
const DROPPED = /[\p{Cc}\p{Cf}]/u;
/**
 * Invisible characters outside Cc and Cf: grapheme joiner, Hangul fillers,
 * braille blank, line and paragraph separators, and variation selectors.
 */
const EXTRA_INVISIBLE = new Set([0x034f, 0x115f, 0x1160, 0x3164, 0xffa0, 0x2800, 0x2028, 0x2029]);

function dropped(char: string): boolean {
  if (DROPPED.test(char)) return true;
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0xd800 && code <= 0xdfff) return true;
  if (EXTRA_INVISIBLE.has(code)) return true;
  if (code >= 0xfe00 && code <= 0xfe0f) return true;
  if (code >= 0xe0100 && code <= 0xe01ef) return true;
  if (code >= 0x180b && code <= 0x180f) return true;
  return code === 0x17b4 || code === 0x17b5;
}

/** At most `max` UTF-16 units, without cutting a surrogate pair in half. */
export function clipFilename(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = max;
  const tail = value.charCodeAt(end - 1);
  if (tail >= 0xd800 && tail <= 0xdbff) end -= 1;
  return value.slice(0, end);
}

/**
 * Filename stored on an upload locator and shown for that file.
 * The last path segment, with control, format, lone surrogates and other
 * invisible characters removed, at most 200 characters, never empty, and never `.` or `..`.
 */
export function locatorName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  let cleaned = '';
  for (const char of base.trim()) {
    if (!dropped(char)) cleaned += char;
  }
  cleaned = clipFilename(cleaned.trim(), MAX_LOCATOR_NAME).trim();
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return 'file';
  return cleaned;
}

/** Text shown for a title: control, format, and other invisible characters removed. */
export function visibleText(value: string): string {
  let out = '';
  for (const char of value) {
    if (!dropped(char)) out += char;
  }
  return out.replace(/\s+/g, ' ').trim();
}
