/** The sentence every SCREENSHOTS-gated spec uses. Anything else is an unexpected skip. */
export const SCREENSHOT_SKIP_REASON = 'set SCREENSHOTS=1 to refresh the review screenshots';

/**
 * Specs whose whole file is skipped unless SCREENSHOTS=1.
 * `e2e/player.spec.ts` gates one test with the same reason; it is not in this list.
 */
export const SCREENSHOT_SPEC_FILES = [
  'e2e/screenshots.spec.ts',
  'e2e/screenshots-admin.spec.ts',
  'e2e/screenshots-library.spec.ts',
  'e2e/screenshots-portal.spec.ts',
  'e2e/screenshots-share.spec.ts',
  'e2e/screenshots-viewer.spec.ts',
] as const;

export interface SkipAnnotation {
  type: string;
  description?: string;
}

export interface SkipFact {
  file: string;
  title: string;
  status: string;
  expectedStatus: string;
  annotations: readonly SkipAnnotation[];
}

function skipReason(fact: SkipFact): string {
  return (
    fact.annotations.find((annotation) => annotation.type === 'skip' || annotation.type === 'fixme')
      ?.description ?? ''
  );
}

/** A skip is allowed only for a SCREENSHOTS-gated spec, and only for that reason. */
export function screenshotSkipAllowed(fact: SkipFact): boolean {
  if (skipReason(fact) !== SCREENSHOT_SKIP_REASON) return false;
  if (SCREENSHOT_SPEC_FILES.some((name) => fact.file.endsWith(name))) return true;
  return fact.file.endsWith('e2e/player.spec.ts') && fact.title === 'screenshots';
}

/**
 * A problem sentence when a result is an unexpected skip or an expected failure (xfail).
 * Null when the result should not fail the run. `.only` is rejected by `forbidOnly`.
 */
export function unexpectedSkip(fact: SkipFact): string | null {
  const skipped = fact.status === 'skipped' || fact.expectedStatus === 'skipped';
  const xfail = fact.expectedStatus === 'failed';
  if (!skipped && !xfail) return null;
  if (skipped && !xfail && screenshotSkipAllowed(fact)) return null;
  const kind = xfail && !skipped ? 'expected failure' : 'skip';
  const reason = skipReason(fact);
  return `${fact.file} › ${fact.title} is an unexpected ${kind}${reason ? ` (${reason})` : ''}`;
}
