/** Pure scope derivation. Regions are never assigned by hand. */

export type SignalKind = 'location' | 'team' | 'powerbi';

export const SIGNAL_KINDS = [
  'location',
  'team',
  'powerbi',
] as const satisfies readonly SignalKind[];

/** Raw directory values, or null when the signal was not supplied. */
export interface ScopeSignals {
  location: ReadonlySet<string> | null;
  team: ReadonlySet<string> | null;
  powerbi: ReadonlySet<string> | null;
}

export interface MappingEntry {
  kind: SignalKind;
  value: string;
  region: string;
}

export interface RegionMapping {
  version: number;
  /** Team value that sees every region. Only this value may map to `all`. */
  directorGroup: string;
  entries: readonly MappingEntry[];
}

export interface ScopeResult {
  regions: 'all' | readonly string[];
  director: boolean;
  missing: boolean;
  conflicts: boolean;
  reason: string | null;
}

export const SCOPE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_EXCEPTION_DAYS = 30;

const EMPTY = {
  regions: [],
  director: false,
  missing: false,
  conflicts: false,
  reason: null,
} as const satisfies ScopeResult;

function closed(
  reason: string,
  flags: { missing?: boolean; conflicts?: boolean } = {},
): ScopeResult {
  return {
    ...EMPTY,
    missing: flags.missing ?? false,
    conflicts: flags.conflicts ?? false,
    reason,
  };
}

/**
 * Intersect the regions named by location, team and Power BI.
 * The director group short-circuits to every region. A missing signal, an unmapped
 * value, or an empty intersection is an empty scope with one reason.
 */
export function deriveScope(
  signals: ScopeSignals,
  mapping: RegionMapping,
  now: number,
): ScopeResult {
  if (!Number.isFinite(now)) return closed('invalid_time', { missing: true });

  const directorGroup = mapping.directorGroup.trim();
  if (directorGroup !== '' && signals.team?.has(directorGroup)) {
    return { regions: 'all', director: true, missing: false, conflicts: false, reason: null };
  }

  for (const kind of SIGNAL_KINDS) {
    const values = signals[kind];
    if (values === null || values.size === 0) return closed(`missing:${kind}`, { missing: true });
  }

  const mapped: Set<string>[] = [];
  for (const kind of SIGNAL_KINDS) {
    const values = signals[kind];
    if (values === null) return closed(`missing:${kind}`, { missing: true });
    const regions = new Set<string>();
    for (const value of [...values].sort()) {
      const hits = mapping.entries.filter((entry) => entry.kind === kind && entry.value === value);
      if (hits.length === 0 || hits.some((entry) => entry.region === 'all')) {
        return closed(`unmapped:${kind}:${value}`);
      }
      for (const entry of hits) regions.add(entry.region);
    }
    mapped.push(regions);
  }

  const [first, ...rest] = mapped;
  let shared = new Set(first);
  for (const regions of rest) shared = new Set([...shared].filter((region) => regions.has(region)));
  if (shared.size === 0) return closed('conflict', { conflicts: true });
  return { ...EMPTY, regions: [...shared].sort() };
}

/**
 * Admin sees every region. With no signal provider, everyone else sees none.
 * The Director role does not widen the region set: only the director-group signal does.
 */
export function scopeForAccount(input: {
  admin: boolean;
  signals: ScopeSignals | null;
  mapping: RegionMapping;
  now: number;
}): ScopeResult {
  if (input.admin) {
    return { regions: 'all', director: false, missing: false, conflicts: false, reason: null };
  }
  if (input.signals === null) return closed('provider_unconfigured', { missing: true });
  return deriveScope(input.signals, input.mapping, input.now);
}
