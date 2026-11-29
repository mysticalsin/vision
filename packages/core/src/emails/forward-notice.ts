import { emailDomain, normalizeEmail } from '../ids.js';
import {
  block,
  PRIVACY_NOTE,
  present,
  renderHtml,
  renderText,
  singleLine,
  type EmailContent,
} from './layout.js';

/** Tells a screening's creator that someone outside the recipient list verified and opened it. */
export function forwardNoticeEmail(input: {
  appOrigin: string;
  viewerEmail: string;
  title?: string | null | undefined;
}): EmailContent {
  const email = singleLine(normalizeEmail(input.viewerEmail));
  const title = present(input.title);
  const screening = title ? `'${singleLine(title)}'` : 'your screening';
  const sentence = `${email} (${emailDomain(email)}) verified and opened ${screening} via a forwarded link.`;
  return {
    subject: 'Your screening was forwarded',
    html: renderHtml({
      appOrigin: input.appOrigin,
      preheader: 'Someone new opened your screening',
      privacyNote: PRIVACY_NOTE.internal,
      blocks: [block.heading('Your screening was forwarded'), block.paragraph(sentence)],
    }),
    text: renderText(['Your screening was forwarded', sentence], PRIVACY_NOTE.internal),
  };
}
