import {
  ARCHETYPE_CATALOG,
  LANDING_ARCHETYPES,
  type LandingArchetype,
  type LandingCustomer,
} from '@vision/core';
import { Sparkles } from 'lucide-react';

export interface ArchetypePickerProps {
  value: LandingArchetype | 'auto';
  resolvedArchetype: LandingArchetype;
  customer: LandingCustomer;
  anonymized: boolean;
  onChange: (next: LandingArchetype | 'auto') => void;
}

interface SwatchSet {
  bg: string;
  surface: string;
  ink: string;
  accent: string;
  highlight: string;
}

function swatchesFor(customer: LandingCustomer, anonymized: boolean): SwatchSet {
  if (anonymized) {
    return {
      bg: '#F5F2EB',
      surface: '#E6E0D3',
      ink: '#233044',
      accent: '#233044',
      highlight: '#7A4E1D',
    };
  }
  if (customer === 'amaris') {
    return {
      bg: '#0E0E10',
      surface: '#1A1E32',
      ink: '#E6EAF2',
      accent: '#1C2567',
      highlight: '#FFDD77',
    };
  }
  return {
    bg: '#17121A',
    surface: '#281D32',
    ink: '#F4F1F6',
    accent: '#6600AE',
    highlight: '#F8F060',
  };
}

function ArchetypeThumb({
  archetype,
  swatches,
}: {
  archetype: LandingArchetype;
  swatches: SwatchSet;
}) {
  return (
    <svg
      viewBox="0 0 120 62"
      className="h-12 w-full rounded-lg border border-border/60"
      aria-hidden="true"
    >
      <rect width="120" height="62" fill={swatches.bg} />
      {archetype === 'cinematic-screening' ? (
        <>
          <rect x="7" y="8" width="44" height="5" rx="2" fill={swatches.highlight} />
          <rect x="7" y="17" width="38" height="4" rx="2" fill={swatches.ink} opacity="0.8" />
          <rect x="7" y="24" width="30" height="3" rx="1.5" fill={swatches.ink} opacity="0.45" />
          <rect x="7" y="34" width="22" height="7" rx="3.5" fill={swatches.accent} />
          <rect x="57" y="8" width="56" height="34" rx="4" fill={swatches.surface} />
          <polygon points="82,19 82,31 92,25" fill={swatches.highlight} />
          <rect x="7" y="48" width="32" height="8" rx="2" fill={swatches.surface} />
          <rect x="44" y="48" width="32" height="8" rx="2" fill={swatches.surface} />
          <rect x="81" y="48" width="32" height="8" rx="2" fill={swatches.surface} />
        </>
      ) : null}

      {archetype === 'editorial-dossier' ? (
        <>
          <rect x="8" y="8" width="54" height="5" rx="2" fill={swatches.ink} />
          <rect x="8" y="16" width="84" height="3" rx="1.5" fill={swatches.ink} opacity="0.5" />
          <rect x="8" y="22" width="104" height="1" fill={swatches.highlight} opacity="0.85" />
          <rect x="8" y="27" width="50" height="27" rx="3" fill={swatches.surface} />
          <rect x="62" y="27" width="50" height="27" rx="3" fill={swatches.surface} />
          <rect x="13" y="32" width="14" height="3" rx="1.5" fill={swatches.highlight} />
          <rect x="67" y="32" width="14" height="3" rx="1.5" fill={swatches.highlight} />
          <rect x="13" y="39" width="36" height="2.5" rx="1" fill={swatches.ink} opacity="0.6" />
          <rect x="67" y="39" width="36" height="2.5" rx="1" fill={swatches.ink} opacity="0.6" />
        </>
      ) : null}

      {archetype === 'executive-brief' ? (
        <>
          <rect x="8" y="8" width="28" height="3.5" rx="1.5" fill={swatches.highlight} />
          <rect x="8" y="14" width="64" height="5" rx="2" fill={swatches.ink} />
          <rect x="8" y="24" width="32" height="13" rx="3" fill={swatches.surface} />
          <rect x="44" y="24" width="32" height="13" rx="3" fill={swatches.surface} />
          <rect x="80" y="24" width="32" height="13" rx="3" fill={swatches.surface} />
          <rect x="13" y="28" width="16" height="4" rx="1.5" fill={swatches.highlight} />
          <rect x="49" y="28" width="16" height="4" rx="1.5" fill={swatches.highlight} />
          <rect x="85" y="28" width="16" height="4" rx="1.5" fill={swatches.highlight} />
          <rect x="8" y="42" width="104" height="12" rx="3" fill={swatches.accent} opacity="0.65" />
        </>
      ) : null}

      {archetype === 'kinetic-showcase' ? (
        <>
          <rect x="8" y="8" width="58" height="6" rx="2" fill={swatches.ink} />
          <rect x="8" y="17" width="38" height="3" rx="1.5" fill={swatches.highlight} />
          <rect x="74" y="8" width="38" height="24" rx="5" fill={swatches.accent} />
          <circle cx="93" cy="20" r="6" fill={swatches.highlight} opacity="0.9" />
          <rect x="8" y="26" width="60" height="28" rx="4" fill={swatches.surface} />
          <rect x="74" y="36" width="38" height="18" rx="4" fill={swatches.surface} />
        </>
      ) : null}

      {archetype === 'minimal-atelier' ? (
        <>
          <rect x="26" y="11" width="22" height="3" rx="1.5" fill={swatches.highlight} />
          <rect x="26" y="18" width="68" height="5" rx="2" fill={swatches.ink} />
          <rect x="26" y="27" width="52" height="3" rx="1.5" fill={swatches.ink} opacity="0.5" />
          <rect x="26" y="35" width="68" height="1" fill={swatches.ink} opacity="0.22" />
          <rect x="26" y="41" width="68" height="13" rx="3" fill={swatches.surface} />
        </>
      ) : null}
    </svg>
  );
}

/**
 * Visual archetype switcher with brand-aware layout wireframes and auto-recommendation mode.
 */
export function ArchetypePicker({
  value,
  resolvedArchetype,
  customer,
  anonymized,
  onChange,
}: ArchetypePickerProps) {
  const swatches = swatchesFor(customer, anonymized);
  const isAuto = value === 'auto';

  return (
    <div className="studio-panel" role="group" aria-labelledby="studio-archetype-heading">
      <div className="studio-panel-head">
        <div>
          <h3 id="studio-archetype-heading" className="studio-panel-title">
            Visual archetype
          </h3>
          <p className="studio-panel-subtitle">
            {isAuto
              ? `Auto-matched to ${ARCHETYPE_CATALOG[resolvedArchetype].label} based on your sources.`
              : ARCHETYPE_CATALOG[value].bestFor}
          </p>
        </div>

        <button
          type="button"
          className="studio-source-chip cursor-pointer transition-colors"
          data-selected={isAuto ? 'true' : 'false'}
          aria-pressed={isAuto}
          onClick={() => onChange('auto')}
        >
          <Sparkles size={13} aria-hidden="true" />
          <span>Auto-select</span>
        </button>
      </div>

      <div className="studio-archetype-grid">
        {LANDING_ARCHETYPES.map((id) => {
          const meta = ARCHETYPE_CATALOG[id];
          const isExplicit = value === id;
          const isEffective = resolvedArchetype === id;
          const badge = isAuto && isEffective ? 'Auto' : meta.motionProfile;

          return (
            <button
              key={id}
              type="button"
              className="studio-archetype-card"
              data-selected={isExplicit || (isAuto && isEffective) ? 'true' : 'false'}
              aria-pressed={isExplicit}
              onClick={() => onChange(id)}
            >
              <ArchetypeThumb archetype={id} swatches={swatches} />
              <div className="studio-archetype-head mt-1">
                <span className="studio-archetype-name">{meta.label}</span>
                <span className="studio-archetype-badge">{badge}</span>
              </div>
              <p className="studio-archetype-tagline">{meta.tagline}</p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
