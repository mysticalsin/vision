/**
 * Branded email building blocks. Every helper takes plain text and escapes it, so templates
 * cannot forget to. HTML is table-based with inline styles only (mail clients drop <style> and
 * ignore most modern CSS); the one remote image is the logo.
 */

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

const COLOR = {
  darkPurple: '#2B0058',
  purple: '#6600AE',
  black: '#17121A',
  deepGray: '#3D3C3E',
  lightBg: '#F4F1F6',
  white: '#FFFFFF',
} as const;

const FONT = "font-family:'Space Grotesk', Arial, sans-serif";

export const FOOTER_SENDER = 'Sent by Vision · Mantu Group';

/** One-line privacy notes, by audience. */
export const PRIVACY_NOTE = {
  staff: 'Your email address is only used to sign you in to Vision.',
  viewer:
    'Vision records your email address and viewing activity so the sender can see who watched; viewing data is deleted after 24 months.',
  internal:
    'This message contains a viewer’s email address; share it only with people who need it.',
} as const;

/** Escapes text for element content and double-quoted attributes (the only contexts used here). */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Guards every URL that reaches an href or img src. Only absolute https: URLs pass; http: is
 * allowed for localhost only (local development). javascript:, data:, relative and malformed
 * values throw, so a bad link can never be rendered into a mail. The value is not echoed.
 */
export function assertSafeUrl(value: string, what: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Email ${what} must be an absolute https URL`);
  }
  const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !local) {
    throw new Error(`Email ${what} must use https (http is only allowed for localhost)`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(`Email ${what} must be an absolute https URL`);
  }
}

/** Collapses line breaks so user-supplied text cannot add mail headers through the subject. */
export function singleLine(s: string): string {
  return s.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/** "30 November 2026 UTC": en-GB long date on the UTC calendar day. */
export function formatUtcDate(epochMs: number): string {
  return `${new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(epochMs)} UTC`;
}

/** Text a person actually wrote: null, undefined and whitespace-only all mean "nothing". */
export function present(s: string | null | undefined): string | null {
  const trimmed = s?.trim();
  return trimmed ? trimmed : null;
}

function multiline(s: string): string {
  return escapeHtml(s).replace(/\r\n|\r|\n/g, '<br>');
}

const row = (inner: string, pad = '0 0 16px 0') =>
  `<tr><td style="padding:${pad};">${inner}</td></tr>`;

/** Block helpers: each returns one table row. */
export const block = {
  heading: (text: string) =>
    row(
      `<h1 style="margin:0;${FONT};font-size:24px;line-height:32px;font-weight:700;color:${COLOR.black};">${escapeHtml(text)}</h1>`,
    ),
  paragraph: (text: string, muted = false) =>
    row(
      `<p style="margin:0;${FONT};font-size:16px;line-height:24px;color:${muted ? COLOR.deepGray : COLOR.black};">${multiline(text)}</p>`,
    ),
  /** The one-time code, large and spaced, in a tinted box. */
  code: (code: string) =>
    row(
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:${COLOR.lightBg};border-radius:8px;padding:16px 24px;${FONT};font-size:36px;line-height:44px;font-weight:700;letter-spacing:8px;color:${COLOR.darkPurple};">${escapeHtml(code)}</td></tr></table>`,
      '8px 0 24px 0',
    ),
  quote: (text: string) =>
    row(
      `<div style="border-left:4px solid ${COLOR.purple};padding:4px 0 4px 16px;${FONT};font-size:16px;line-height:24px;color:${COLOR.black};">${multiline(text)}</div>`,
    ),
  button: (href: string, label: string) => {
    assertSafeUrl(href, 'link');
    return row(
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:${COLOR.purple};border-radius:8px;"><a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 28px;${FONT};font-size:16px;line-height:20px;font-weight:700;color:${COLOR.white};text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`,
      '8px 0 24px 0',
    );
  },
};

export interface LayoutInput {
  appOrigin: string;
  /** Hidden inbox-preview text. */
  preheader: string;
  privacyNote: string;
  /** Rows from `block`. */
  blocks: string[];
}

export function renderHtml(input: LayoutInput): string {
  assertSafeUrl(input.appOrigin, 'app origin');
  const logo = `<img src="${escapeHtml(input.appOrigin)}/brand/logo-email.png" alt="Mantu" width="120">`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>Vision</title>
</head>
<body style="margin:0;padding:0;background:${COLOR.lightBg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${COLOR.lightBg};">${escapeHtml(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLOR.lightBg};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
<tr><td style="background:${COLOR.darkPurple};padding:24px 32px;line-height:0;border-radius:8px 8px 0 0;">${logo}</td></tr>
<tr><td style="background:${COLOR.white};padding:32px;border-radius:0 0 8px 8px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${input.blocks.join('\n')}
</table>
</td></tr>
<tr><td style="padding:20px 32px 0 32px;${FONT};font-size:13px;line-height:20px;color:${COLOR.deepGray};">
<div style="font-weight:700;">${escapeHtml(FOOTER_SENDER)}</div>
<div>${escapeHtml(input.privacyNote)}</div>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

/** Plain-text twin: paragraphs separated by blank lines, then the same footer. */
export function renderText(paragraphs: string[], privacyNote: string): string {
  return `${paragraphs.join('\n\n')}\n\n--\n${FOOTER_SENDER}\n${privacyNote}\n`;
}
