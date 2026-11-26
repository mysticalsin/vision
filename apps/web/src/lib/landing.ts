import {
  EmailSchema,
  LANDING_CONSENT_POLICY_VERSION,
  mayRecordLandingView,
  type LandingPackDocument,
  type LandingViewEventBody,
} from '@vision/core';

export interface LandingMediaGrant {
  grant: string;
  exp: number;
  now: number;
  base: string;
}

export interface PublishedLanding {
  state: 'published';
  slug: string;
  packId: string;
  blocks: LandingPackDocument['blocks'];
  media: LandingMediaGrant;
  consent: { policyVersion: typeof LANDING_CONSENT_POLICY_VERSION; analytics: boolean | null };
}

export interface UnavailableLanding {
  state: 'unavailable';
  slug: string;
  message: string;
}

export type LandingPayload = PublishedLanding | UnavailableLanding;

/** The body of a view event, or null when the choice does not allow one. */
export function viewEventRequest(analytics: boolean | null): LandingViewEventBody | null {
  return mayRecordLandingView(analytics) ? { type: 'view' } : null;
}

/**
 * The address a landing choice can store. Empty and a shape the server would refuse
 * are named here, so the page does not post them and then show the server's validation text.
 */
export function landingEmail(value: string): { email: string } | { message: string } {
  const trimmed = value.trim();
  if (trimmed === '') return { message: 'Enter an email address.' };
  const parsed = EmailSchema.safeParse(trimmed);
  if (!parsed.success) return { message: 'Enter a valid email address.' };
  return { email: parsed.data };
}

export const LANDING_POLICY = LANDING_CONSENT_POLICY_VERSION;
