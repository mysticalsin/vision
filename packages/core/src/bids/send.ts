/**
 * The message a person confirms before it is sent. Labels and values only.
 * No attachment, no address book, and no second attempt.
 */

import { escapeHtml, singleLine } from '../emails/layout.js';
import { sha256Hex } from '../crypto.js';
import { EmailSchema } from '../schemas/common.js';

export const BID_SEND_MAX_RECIPIENTS = 5;

/** A review confirmation lasts 15 minutes, then it cannot be used. */
export const BID_SEND_CONFIRM_TTL_MS = 15 * 60 * 1000;

/**
 * Domain separation for the recipient-list hash. The confirmation stores this hash,
 * not the addresses. The same list, sorted, always hashes the same way.
 */
const RECIPIENT_LIST_KEY = 'vision.bid-send.recipients.v1';

/** Keyed SHA-256 of the normalized recipient list, sorted so order does not matter. */
export async function confirmationRecipients(recipients: readonly string[]): Promise<string> {
  const canonical = JSON.stringify([...recipients].sort());
  return sha256Hex(`${RECIPIENT_LIST_KEY}\n${canonical}`);
}

export function bidDocument(input: {
  title: string;
  company: string;
  fields: readonly { label: string; value: string }[];
}): string {
  const parts = [
    input.title,
    input.company,
    ...input.fields.map((field) => `${field.label}\n${field.value.trim()}`),
  ];
  return parts.join('\n\n');
}

export function bidDocumentHash(text: string): Promise<string> {
  return sha256Hex(text);
}

/** The text part is the document. The HTML part is those same words, escaped, with no link and no image. */
export function bidMessage(
  text: string,
  title: string,
): { subject: string; text: string; html: string } {
  const escaped = escapeHtml(text).replaceAll('\n\n', '</p><p>').replaceAll('\n', '<br>');
  return {
    subject: singleLine(`Bid: ${title}`).slice(0, 200),
    text,
    html: `<p>${escaped}</p>`,
  };
}

export function parseRecipients(
  raw: unknown,
): { ok: true; recipients: string[] } | { ok: false; reason: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, reason: 'A recipient is required' };
  }
  if (raw.length > BID_SEND_MAX_RECIPIENTS) return { ok: false, reason: 'Too many recipients' };
  const recipients: string[] = [];
  for (const item of raw) {
    const parsed = EmailSchema.safeParse(item);
    if (!parsed.success) return { ok: false, reason: 'That recipient is not an email' };
    if (recipients.includes(parsed.data))
      return { ok: false, reason: 'That recipient is repeated' };
    recipients.push(parsed.data);
  }
  return { ok: true, recipients };
}
