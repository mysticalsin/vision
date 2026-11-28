import {
  composePage,
  type ComposePageInput,
  type ComposedPage,
  type LandingRole,
} from './landing.js';

/** The six steps a landing request runs, in order. */
export const LANDING_PHASES = [
  'design',
  'build',
  'screenshot',
  'critique',
  'fix',
  'retest',
] as const;

export type LandingPhase = (typeof LANDING_PHASES)[number];

export type LandingDirection = {
  product: string;
  audience: string;
  direction: string;
  type: 'Space Grotesk';
  space: string;
  color: { paper: string; ink: string; accent: string; gradient: string };
  imagery: string;
};

export type LandingShot = {
  relation: string;
  headline: string;
  type: LandingDirection['type'];
  paper: string;
  ink: string;
  accent: string;
  backgrounds: readonly string[];
};

export type LandingBuild = {
  phases: readonly LandingPhase[];
  page: ComposedPage;
  findings: readonly string[];
  passed: boolean;
};

const AMARIS: LandingDirection = {
  product: 'Amaris, part of Mantu',
  audience: 'A visitor, with no sign-in',
  direction: 'One dark gradient, yellow accent, white type',
  type: 'Space Grotesk',
  space: 'Inset type, cards rounded within 36px',
  color: { paper: '#0E0E10', ink: '#FFFFFF', accent: '#FFDD77', gradient: '#272674' },
  imagery: 'One film. No generated people.',
};

const MANTU: LandingDirection = {
  product: 'Mantu',
  audience: 'A visitor, with no sign-in',
  direction: 'Mantu purple into black, yellow accent, white type',
  type: 'Space Grotesk',
  space: 'Inset type, cards rounded within 36px',
  color: { paper: '#17121A', ink: '#FFFFFF', accent: '#F8F060', gradient: '#6600AE' },
  imagery: 'One film. No generated people.',
};

/** Art direction for a request. Amaris is part of Mantu. Mantu is the company. */
export function landingDirection(slug: string, role: LandingRole): LandingDirection {
  if (slug === 'amaris') return AMARIS;
  if (slug === 'mantu' || role === 'company') return MANTU;
  return {
    ...MANTU,
    product: 'The customer',
    direction: 'Soft grey, one background, navy type',
    color: { paper: '#F4F1F6', ink: '#1C2567', accent: '#1C2567', gradient: '#F4F1F6' },
  };
}

function visible(page: ComposedPage): string {
  const parts = [page.name, page.relation, page.headline, page.lede];
  for (const section of page.sections) parts.push(section.heading, section.body);
  for (const video of page.videos) parts.push(video.title);
  return parts.join('\n');
}

function shotOf(page: ComposedPage, direction: LandingDirection): LandingShot {
  return {
    relation: page.relation,
    headline: page.headline,
    type: direction.type,
    paper: direction.color.paper,
    ink: direction.color.ink,
    accent: direction.color.accent,
    backgrounds: [direction.color.paper],
  };
}

function isYellow(hex: string): boolean {
  const value = hex.toLowerCase();
  return value === '#ffdd77' || value === '#f8f060';
}

function isLight(hex: string): boolean {
  const value = hex.toLowerCase();
  return value === '#ffffff' || value === '#f4f1f6' || value === '#f8f8f8';
}

/** What a screenshot of this page would fail, against the Amaris deck and the motion type. */
export function critiqueLanding(page: ComposedPage, shot: LandingShot): string[] {
  const notes: string[] = [];
  if (/\bMontu\b/.test(visible(page))) notes.push('The page still says Montu.');
  if (page.slug === 'amaris' && page.relation !== 'Part of Mantu') {
    notes.push('Amaris is part of Mantu.');
  }
  if (page.slug === 'mantu' && page.relation !== 'The company') {
    notes.push('Mantu is the company.');
  }
  if (shot.type !== 'Space Grotesk') notes.push('Type is Space Grotesk.');
  if (shot.backgrounds.length !== 1) notes.push('One background.');
  if (page.role === 'company' && shot.ink.toLowerCase() !== '#ffffff') {
    notes.push('Company type is white.');
  }
  if (isYellow(shot.accent) && isLight(shot.paper)) notes.push('Yellow does not sit on white.');
  return notes;
}

function replaceMontu(value: string): string {
  return value.replace(/\bMontu\b/g, 'Mantu').replace(/\bmontu\b/g, 'mantu');
}

function fixLanding(page: ComposedPage, findings: readonly string[]): ComposedPage {
  const next: ComposedPage = {
    ...page,
    name: replaceMontu(page.name),
    relation: replaceMontu(page.relation),
    headline: replaceMontu(page.headline),
    lede: replaceMontu(page.lede),
    sections: page.sections.map((section) => ({
      ...section,
      heading: replaceMontu(section.heading),
      body: replaceMontu(section.body),
    })),
    videos: page.videos.map((video) => ({ ...video, title: replaceMontu(video.title) })),
  };
  if (findings.some((note) => note === 'Amaris is part of Mantu.')) next.relation = 'Part of Mantu';
  if (findings.some((note) => note === 'Mantu is the company.')) next.relation = 'The company';
  return next;
}

/**
 * Design, build, screenshot, critique, fix, retest.
 * A request that names Amaris or Mantu comes back as that page. Montu does not.
 */
export function buildLanding(input: ComposePageInput): LandingBuild | null {
  const built = composePage(input);
  if (!built) return null;
  const direction = landingDirection(built.slug, built.role);
  let page = built;
  let shot = shotOf(page, direction);
  let findings = critiqueLanding(page, shot);
  if (findings.length > 0) {
    page = fixLanding(page, findings);
    shot = shotOf(page, direction);
    findings = critiqueLanding(page, shot);
  }
  return { phases: LANDING_PHASES, page, findings, passed: findings.length === 0 };
}
