import { describe, expect, it } from 'vitest';
import {
  canonicalLandingSlug,
  composeLanding,
  critiqueLandingSurface,
  reviewLandingPack,
  type LandingPack,
} from './landing-pack.js';

describe('landing pack', () => {
  it('names the page Mantu at /for/mantu', () => {
    const pack = composeLanding({ customer: 'Mantu', reducedMotion: true });
    expect(pack.page.slug).toBe('mantu');
    expect(pack.page.name).toBe('Mantu');
    expect(pack.page.name).not.toBe('Montu');
    expect(pack.page.createLabel).toBe('Create the Mantu link');
    expect(pack.page.openLabel).toBe('Open Mantu');
    expect(pack.page.motion).toBe('off');
    expect(pack.page.accent).toBe('#6600AE');
    expect(pack.page.highlight).toBe('#F8F060');
    expect(pack.page.font).toBe('Space Grotesk');
    expect(JSON.stringify(pack)).not.toContain('Art Director');
    expect(reviewLandingPack(pack).passed).toBe(true);
  });

  it('resolves the spoken name Mantu to the same page', () => {
    const pack = composeLanding({ customer: 'Mantu', reducedMotion: false });
    expect(pack.page.slug).toBe('mantu');
    expect(pack.page.name).toBe('Mantu');
    expect(pack.page.motion).toBe('on');
    expect(canonicalLandingSlug('montu')).toBeNull();
  });

  it('keeps Amaris navy and gold', () => {
    const pack = composeLanding({ customer: 'amaris', reducedMotion: false });
    expect(pack.page.slug).toBe('amaris');
    expect(pack.page.name).toBe('Amaris');
    expect(pack.page.accent).toBe('#1C2567');
    expect(pack.page.highlight).toBe('#FFDD77');
    expect(pack.page.createLabel).toBe('Create the Amaris link');
  });

  it('refuses a pack that still says Montu or drops an artifact', () => {
    const pack = composeLanding({ customer: 'mantu', reducedMotion: true });
    const artifacts = { ...pack.artifacts };
    delete artifacts['motion-spec'];
    const broken: LandingPack = {
      ...pack,
      page: { ...pack.page, name: 'Montu', createLabel: 'Create the Montu link' },
      artifacts,
    };
    const review = reviewLandingPack(broken);
    expect(review.passed).toBe(false);
    expect(review.findings.join('\n')).toContain('Montu');
    expect(review.findings.join('\n')).toContain('motion-spec');
  });

  it('accepts a surface that matches the pack and names a drift', () => {
    const pack = composeLanding({ customer: 'mantu', reducedMotion: true });
    const match = critiqueLandingSurface(
      {
        accent: pack.page.accent,
        highlight: pack.page.highlight,
        font: pack.page.font,
        motion: pack.page.motion,
        regions: ['film', 'work', 'story'],
      },
      { customer: 'mantu', reducedMotion: true },
    );
    expect(match.passed).toBe(true);
    const drift = critiqueLandingSurface(
      {
        accent: '#0c5c4e',
        highlight: pack.page.highlight,
        font: pack.page.font,
        motion: 'on',
        regions: ['film'],
      },
      { customer: 'mantu', reducedMotion: true },
    );
    expect(drift.passed).toBe(false);
    expect(drift.findings.join('\n')).toContain('Accent');
    expect(drift.findings.join('\n')).toContain('Motion');
    expect(drift.findings.join('\n')).toContain('work');
  });
});
