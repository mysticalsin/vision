/**
 * Publishing rules (spec §6 step 8, §7). Pure: the caller loads the version and its detections.
 * Safety-critical: an anonymised video must never go live while a customer detection is unresolved.
 */

export type PublishSection = 'customers' | 'anonymised';

export interface PublishVersion {
  status: string;
}

export interface PublishDetection {
  status: 'pending' | 'confirmed' | 'dismissed';
  /** The customer a confirmed detection is linked to. */
  matchedCustomerId: string | null;
}

export interface PublishDecision {
  section: PublishSection;
  /** The admin's explicit statement that nobody is named or shown (required for Anonymised). */
  noCustomerConfirmed?: boolean | undefined;
}

export type PublishCheck = { ok: true } | { ok: false; reasons: string[] };

/** Version statuses an admin may publish from. */
export const PUBLISHABLE_VERSION_STATUSES: readonly string[] = ['needs_review', 'ready'];

/** The distinct customers confirmed for a version; these become the video's customers on publish. */
export function confirmedCustomerIds(detections: readonly PublishDetection[]): string[] {
  const ids = new Set<string>();
  for (const d of detections) {
    if (d.status === 'confirmed' && d.matchedCustomerId) ids.add(d.matchedCustomerId);
  }
  return [...ids];
}

/**
 * Whether `version` may be published into `decision.section`, with every reason when it may not.
 * - the version must be `needs_review` or `ready`;
 * - every detection must be confirmed or dismissed;
 * - Customers needs at least one confirmed customer;
 * - Anonymised needs no confirmed detection, linked or not, and an explicit `noCustomerConfirmed: true`.
 */
export function canPublish(
  version: PublishVersion,
  detections: readonly PublishDetection[],
  decision: PublishDecision,
): PublishCheck {
  const reasons: string[] = [];

  if (!PUBLISHABLE_VERSION_STATUSES.includes(version.status)) {
    reasons.push(
      `Version is ${version.status}; only a version in review or ready can be published`,
    );
  }

  const pending = detections.filter((d) => d.status === 'pending').length;
  if (pending > 0) {
    reasons.push(
      `${pending} customer-name detection${pending === 1 ? ' is' : 's are'} still pending review`,
    );
  }

  const linked = confirmedCustomerIds(detections).length;
  const confirmedRows = detections.filter((d) => d.status === 'confirmed').length;
  if (decision.section === 'customers') {
    if (linked === 0) reasons.push('Customers needs at least one confirmed customer');
  } else {
    if (confirmedRows > 0) {
      reasons.push('Anonymised cannot be published while a customer is confirmed');
    }
    if (decision.noCustomerConfirmed !== true) {
      reasons.push('Confirm that no customer is named or shown before publishing as Anonymised');
    }
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
