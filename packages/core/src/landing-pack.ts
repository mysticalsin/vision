import { BASE64URL_256BIT } from './crypto.js';

/** Append-only choice for "record that I opened this page". Not the screening policy. */
export const LANDING_CONSENT_POLICY_VERSION = 'landing-view-v1';

/** First-party cookie for one landing visitor session. Not a tracker from another company. */
export const LANDING_COOKIE = '__Host-vision_landing';

/** How long a landing visitor session cookie is kept. The server also checks `expires_at`. */
export const LANDING_SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export const LANDING_PACK_STATUSES = ['draft', 'published'] as const;
export type LandingPackStatus = (typeof LANDING_PACK_STATUSES)[number];

/**
 * Phase 1 stores the request. The pipeline does not run, and this value is what every response reports.
 * Callers must not describe a video as anonymised.
 */
export const ANONYMIZE_PIPELINE_STATE = 'not_run' as const;

let anonymizeRuns = 0;

/** How many times `runAnonymizePipeline` has been entered in this isolate. Request paths stay at zero. */
export function anonymizePipelineRuns(): number {
  return anonymizeRuns;
}

/**
 * The anonymise pipeline. Phase 1 does not run it: entering the function counts and throws.
 * A handler that catches the error has still started it, which `anonymizePipelineRuns` records.
 */
export function runAnonymizePipeline(): never {
  anonymizeRuns += 1;
  throw new Error('anonymize pipeline is not run');
}

/** What a create or read response says about anonymise. It reads the stored flag and does not run the pipeline. */
export function anonymizeReport(requested: boolean): {
  requested: boolean;
  pipeline: typeof ANONYMIZE_PIPELINE_STATE;
} {
  return { requested, pipeline: ANONYMIZE_PIPELINE_STATE };
}

/** A view may be stored only after an explicit allow for the current policy. Null and a refusal both refuse. */
export function mayRecordLandingView(analytics: boolean | null): boolean {
  return analytics === true;
}

export function landingSessionExpiry(now: number): number {
  return now + LANDING_SESSION_MAX_MS;
}

/** The landing cookie holds one session token. Anything else is ignored. */
export function parseLandingCookie(raw: string | undefined): string | null {
  if (!raw || !BASE64URL_256BIT.test(raw)) return null;
  return raw;
}
