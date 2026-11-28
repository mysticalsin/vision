import { describe, expect, it } from 'vitest';
import { composeLanding, reviewLandingPack, type LandingPack } from './landing-pack.js';

describe('landing pack', () => {
  it('names the customer Mantu and keeps the montu address', () => {
    const pack = composeLanding({ customer: 'Montu', reducedMotion: true });
    expect(pack.page.slug).toBe('montu');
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
    expect(pack.page.slug).toBe('montu');
    expect(pack.page.name).toBe('Mantu');
    expect(pack.page.motion).toBe('on');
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
    const pack = composeLanding({ customer: 'montu', reducedMotion: true });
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
});
