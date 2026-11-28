import { describe, expect, it } from 'vitest';
import { directLanding, studioCustomerName } from './landing-brand.js';

describe('landing brand direction', () => {
  it('names the Montu create action Montu, not Mantu', () => {
    expect(studioCustomerName('montu')).toBe('Montu');
    expect(studioCustomerName('Montu')).toBe('Montu');
    expect(studioCustomerName('montu')).not.toBe('Mantu');
    expect(studioCustomerName('amaris')).toBe('Amaris');
  });

  it('sets Montu in the Mantu palette and Amaris in the Amaris palette', () => {
    const montu = directLanding('montu');
    const amaris = directLanding('amaris');
    expect(montu?.customer).toBe('Montu');
    expect(montu?.id).toBe('mantu');
    expect(montu?.style['--story-accent']).toBe('#f8f060');
    expect(montu?.style['--story-line']).toBe('#6600ae');
    expect(amaris?.customer).toBe('Amaris');
    expect(amaris?.id).toBe('amaris');
    expect(amaris?.style['--story-accent']).toBe('#ffdd77');
    expect(amaris?.style['--story-card']).toBe('#1c2567');
    expect(directLanding('other')).toBeNull();
  });
});
