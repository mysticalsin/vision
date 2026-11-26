import {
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

export const LANDING_POLICY = LANDING_CONSENT_POLICY_VERSION;
