import { describe, expect, it } from 'vitest';
import { storySource } from './landing.js';
import { LANDING_PHASES, buildLanding, critiqueLanding } from './landing-build.js';

describe('landing build loop', () => {
  it('runs design through retest and returns the Mantu page', () => {
    const built = buildLanding({ customer: 'Mantu', story: storySource(null) });
    expect(built?.phases).toEqual([...LANDING_PHASES]);
    expect(built?.passed).toBe(true);
    expect(built?.findings).toEqual([]);
    expect(built?.page.name).toBe('Mantu');
    expect(built?.page.relation).toBe('The company');
    expect(built?.page.slug).toBe('mantu');
    expect(built?.page.lede).toContain('Mantu asked');
    expect(JSON.stringify(built?.page)).not.toMatch(/\bMontu\b/);
  });

  it('keeps Amaris as part of Mantu', () => {
    const built = buildLanding({ customer: 'Amaris', story: storySource(null) });
    expect(built?.page.relation).toBe('Part of Mantu');
    expect(built?.page.role).toBe('company');
    expect(built?.passed).toBe(true);
  });

  it('fixes a draft that still says Montu, then retests clean', () => {
    const built = buildLanding({ customer: 'Mantu', story: storySource(null) });
    expect(built).not.toBeNull();
    if (!built) return;
    const draft = {
      ...built.page,
      lede: 'Montu asked for the warehouse story.',
      relation: 'Work with Montu',
    };
    const notes = critiqueLanding(draft, {
      relation: draft.relation,
      headline: draft.headline,
      type: 'Space Grotesk',
      paper: '#17121A',
      ink: '#FFFFFF',
      accent: '#F8F060',
      backgrounds: ['#17121A'],
    });
    expect(notes).toContain('The page still says Montu.');
    expect(notes).toContain('Mantu is the company.');
    const fixed = buildLanding({
      customer: 'Mantu',
      story: storySource(null),
      resolved: {
        origin: 'local-sample',
        slug: 'mantu',
        name: 'Mantu',
        headline: draft.headline,
        lede: draft.lede,
        work: ['Montu kept the film in a thread.'],
        story: {
          id: 'mantu-review',
          title: 'The operations review',
          summary: "Montu's lead wanted the film.",
          outcome: 'The page cites the work.',
        },
        video: { src: '/landings/mantu.mp4', title: 'A film for Montu' },
      },
    });
    expect(fixed?.passed).toBe(true);
    expect(fixed?.page.relation).toBe('The company');
    expect(fixed?.page.lede).toBe('Mantu asked for the warehouse story.');
    expect(fixed?.page.sections.some((section) => section.body.includes('Montu'))).toBe(false);
    expect(fixed?.page.videos[0]?.title).toBe('A film for Mantu');
  });
});
