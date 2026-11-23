import { describe, expect, it } from 'vitest';
import { deriveScope, scopeForAccount, type RegionMapping, type ScopeSignals } from './scope.js';

const NOW = 1_700_000_000_000;

const mapping: RegionMapping = {
  version: 3,
  directorGroup: 'directors',
  entries: [
    { kind: 'location', value: 'paris', region: 'emea' },
    { kind: 'location', value: 'lyon', region: 'emea' },
    { kind: 'location', value: 'chicago', region: 'americas' },
    { kind: 'team', value: 'sales-fr', region: 'emea' },
    { kind: 'team', value: 'sales-us', region: 'americas' },
    { kind: 'team', value: 'directors', region: 'all' },
    { kind: 'team', value: 'exec', region: 'all' },
    { kind: 'powerbi', value: 'emea-report', region: 'emea' },
    { kind: 'powerbi', value: 'us-report', region: 'americas' },
  ],
};

const signals = (over: Partial<ScopeSignals> = {}): ScopeSignals => ({
  location: new Set(['paris']),
  team: new Set(['sales-fr']),
  powerbi: new Set(['emea-report']),
  ...over,
});

describe('deriveScope', () => {
  it('gives the region when location, team and powerbi agree', () => {
    expect(deriveScope(signals(), mapping, NOW)).toEqual({
      regions: ['emea'],
      director: false,
      missing: false,
      conflicts: false,
      reason: null,
    });
  });

  it.each(['location', 'team', 'powerbi'] as const)(
    'gives an empty scope when %s is missing',
    (kind) => {
      const result = deriveScope(signals({ [kind]: null }), mapping, NOW);
      expect(result.regions).toEqual([]);
      expect(result.missing).toBe(true);
      expect(result.conflicts).toBe(false);
      expect(result.director).toBe(false);
      expect(result.reason).toBe(`missing:${kind}`);
    },
  );

  it('gives an empty scope when a value is not in the mapping', () => {
    const result = deriveScope(signals({ location: new Set(['madrid']) }), mapping, NOW);
    expect(result.regions).toEqual([]);
    expect(result.reason).toBe('unmapped:location:madrid');
    expect(result.missing).toBe(false);
    expect(result.conflicts).toBe(false);
  });

  it('gives an empty scope when the mapped regions do not intersect', () => {
    const result = deriveScope(
      signals({ team: new Set(['sales-us']), powerbi: new Set(['emea-report']) }),
      mapping,
      NOW,
    );
    expect(result).toMatchObject({
      regions: [],
      director: false,
      missing: false,
      conflicts: true,
      reason: 'conflict',
    });
  });

  it('gives all regions to the director group and to nothing else', () => {
    expect(deriveScope(signals({ team: new Set(['directors']) }), mapping, NOW)).toEqual({
      regions: 'all',
      director: true,
      missing: false,
      conflicts: false,
      reason: null,
    });
    const exec = deriveScope(signals({ team: new Set(['exec']) }), mapping, NOW);
    expect(exec.regions).toEqual([]);
    expect(exec.director).toBe(false);
    expect(exec.reason).toBe('unmapped:team:exec');
  });
});

describe('scopeForAccount', () => {
  it('gives an admin all regions without reading signals', () => {
    expect(scopeForAccount({ admin: true, signals: null, mapping, now: NOW })).toEqual({
      regions: 'all',
      director: false,
      missing: false,
      conflicts: false,
      reason: null,
    });
  });

  it('gives every non-admin an empty scope when no signal provider is configured', () => {
    expect(scopeForAccount({ admin: false, signals: null, mapping, now: NOW })).toMatchObject({
      regions: [],
      director: false,
      reason: 'provider_unconfigured',
    });
  });
});
