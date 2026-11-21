import type { Clock, Mailer } from '@vision/core';
import type { Db } from '@vision/db';
import {
  CloudflareEmailMailer,
  type EmailAddress,
  type EmailSendBinding,
} from './cloudflare-email.js';
import { DevOutboxMailer } from './dev-outbox.js';
import { DisabledMailer } from './disabled.js';

export { CloudflareEmailMailer, DevOutboxMailer, DisabledMailer };
export type { EmailAddress, EmailSendBinding };

export type MailerKind = 'dev-outbox' | 'cloudflare' | 'disabled';

export interface MailerDeps {
  db: Db;
  clock: Clock;
  /** Required for 'cloudflare': the `send_email` binding and the sender address. */
  email?: { binding: EmailSendBinding; from: EmailAddress } | undefined;
}

/** Worker `env` pieces used to wire the Cloudflare mailer (`send_email` → `EMAIL`). */
export interface MailerBindingEnv {
  EMAIL?: EmailSendBinding;
  EMAIL_FROM?: string;
}

const CLOUDFLARE_FROM_NAME = 'Mantu Vision';

/** Fills `email` for `MAILER=cloudflare` from bindings; other kinds pass through. */
export function mailerDepsForEnv(
  kind: MailerKind,
  base: Pick<MailerDeps, 'db' | 'clock'>,
  bindings: MailerBindingEnv,
): MailerDeps {
  if (kind !== 'cloudflare') return base;
  const missing: string[] = [];
  if (!bindings.EMAIL) missing.push('EMAIL (send_email binding)');
  if (!bindings.EMAIL_FROM) missing.push('EMAIL_FROM');
  if (missing.length > 0) {
    throw new Error(`Invalid configuration: MAILER=cloudflare needs ${missing.join(' and ')}`);
  }
  return {
    ...base,
    email: {
      binding: bindings.EMAIL!,
      from: { email: bindings.EMAIL_FROM!, name: CLOUDFLARE_FROM_NAME },
    },
  };
}

export function createMailer(kind: MailerKind, deps: MailerDeps): Mailer {
  switch (kind) {
    case 'dev-outbox':
      return new DevOutboxMailer(deps.db, deps.clock);
    case 'disabled':
      return new DisabledMailer();
    case 'cloudflare':
      if (!deps.email) {
        throw new Error(
          'MAILER=cloudflare needs a send_email binding and a sender address. Sending only works once a domain is onboarded to Cloudflare Email Service (see docs/custom-domain-and-email.md).',
        );
      }
      return new CloudflareEmailMailer(deps.email.binding, deps.email.from);
  }
}
