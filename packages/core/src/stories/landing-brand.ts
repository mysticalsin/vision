/**
 * Art direction for the two public landing pages.
 * Amaris uses the Amaris Consulting palette. Montu is a customer story set in the Mantu house
 * palette. The customer name on a Montu page is Montu, never Mantu.
 */

export type LandingBrandId = 'amaris' | 'mantu';

export interface LandingDirection {
  id: LandingBrandId;
  /** The name a person sees. Montu stays Montu. */
  customer: string;
  /** CSS custom properties for the page. Values are colours and one gradient. */
  style: Record<string, string>;
}

const AMARIS: LandingDirection = {
  id: 'amaris',
  customer: 'Amaris',
  style: {
    '--story-paper': '#0e0e10',
    '--story-ink': '#ffffff',
    '--story-muted': '#c5cdd8',
    '--story-card': '#1c2567',
    '--story-line': '#515fc5',
    '--story-accent': '#ffdd77',
    '--story-accent-ink': '#1c2567',
    '--story-cookie-bg': '#fffaf4',
    '--story-cookie-ink': '#1c2567',
    '--story-cookie-line': '#c9b8a4',
    '--story-gradient': 'radial-gradient(120% 90% at 0% 100%, #0e0e10 0%, #272674 100%)',
  },
};

const MONTU: LandingDirection = {
  id: 'mantu',
  customer: 'Montu',
  style: {
    '--story-paper': '#17121a',
    '--story-ink': '#ffffff',
    '--story-muted': '#d6d6d6',
    '--story-card': '#2a1052',
    '--story-line': '#6600ae',
    '--story-accent': '#f8f060',
    '--story-accent-ink': '#17121a',
    '--story-cookie-bg': '#f8f8f8',
    '--story-cookie-ink': '#17121a',
    '--story-cookie-line': '#d6d6d6',
    '--story-gradient': 'linear-gradient(160deg, #6600ae 0%, #17121a 72%)',
  },
};

/** The label on "Create the … link". Montu is never rewritten to Mantu. */
export function studioCustomerName(slug: string): string {
  const key = slug.trim().toLowerCase();
  if (key === 'amaris') return 'Amaris';
  if (key === 'montu') return 'Montu';
  return '';
}

/** Colour, type ground and motion family for a public landing. Null for any other page. */
export function directLanding(slug: string): LandingDirection | null {
  const key = slug.trim().toLowerCase();
  if (key === 'amaris') return AMARIS;
  if (key === 'montu') return MONTU;
  return null;
}
