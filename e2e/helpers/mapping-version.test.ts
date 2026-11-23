import { describe, expect, it } from 'vitest';
import { versionCheckMatches } from './mapping-version';

describe('versionCheckMatches', () => {
  it('does not treat a later mapping version as version 1', () => {
    expect(versionCheckMatches(2, 1)).toBe(false);
    expect(versionCheckMatches(12, 1)).toBe(false);
    expect(versionCheckMatches(12, 12)).toBe(true);
  });
});
