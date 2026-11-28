import { describe, expect, it } from 'vitest';
import { composePage, landingSourceNote, storySource } from './landing.js';
import {
  reconLandingHero,
  reconLandingIdentity,
  reconLandingSurfaces,
  reconShareOffer,
  shareOffer,
} from './web-rea.js';

describe('share page recon', () => {
  it('matches the film and the document links a visitor was offered', () => {
    const page = composePage({ customer: 'montu', story: storySource(null) });
    expect(page).not.toBeNull();
    if (!page) return;
    const offer = shareOffer({ token: 'tok', download: true, videos: page.videos });
    expect(offer.films).toEqual(['/landings/montu.mp4']);
    expect(offer.documents.map((item) => item.href)).toEqual([
      '/api/public/d/tok/pptx',
      '/api/public/d/tok/docx',
      '/api/public/d/tok/txt',
    ]);
    expect(offer.documents.map((item) => item.label)).toEqual([
      'PowerPoint',
      'Word proposal',
      'Plain text',
    ]);
    expect(reconShareOffer(offer, offer).passed).toBe(true);
    expect(JSON.stringify(offer)).not.toContain('Art Director');
    const quiet = shareOffer({ token: 'tok', download: false, videos: page.videos });
    expect(quiet.documents).toEqual([]);
    expect(reconShareOffer(quiet, quiet).passed).toBe(true);
    const drifted = reconShareOffer(offer, {
      films: offer.films,
      documents: [],
      watermark: null,
    });
    expect(drifted.passed).toBe(false);
    expect(drifted.findings.join('\n')).toContain('document');
    const renamed = reconShareOffer(offer, {
      films: offer.films,
      documents: offer.documents.map((item) => ({ ...item, label: 'Wrong file' })),
      watermark: null,
    });
    expect(renamed.passed).toBe(false);
    expect(renamed.findings).toContain('The document names do not match the share.');
    const marked = shareOffer({
      token: 'tok',
      download: true,
      videos: page.videos,
      watermark: 'ada@example.com',
    });
    expect(marked.watermark).toBe('ada@example.com');
    const bare = reconShareOffer(marked, { ...marked, watermark: null });
    expect(bare.passed).toBe(false);
    expect(bare.findings).toContain('The watermark does not match the share.');
    const library = shareOffer({
      token: 'tok',
      download: false,
      videos: [{ src: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }],
    });
    expect(library.films).toEqual([]);
  });

  it('fails when the film, the work, and the story on the page do not match', () => {
    const page = composePage({ customer: 'montu', story: storySource(null) });
    expect(page).not.toBeNull();
    if (!page) return;
    const story = page.sections.find((section) => section.kind === 'story');
    const outcome = page.sections.find((section) => section.kind === 'outcome');
    const reading = {
      films: page.videos.map((video) => video.src),
      work: page.sections
        .filter((section) => section.kind === 'work')
        .map((section) => section.body),
      story: {
        title: story?.heading ?? '',
        summary: story?.body ?? '',
        outcome: outcome?.body ?? '',
      },
    };
    expect(reconLandingSurfaces(page, reading).passed).toBe(true);
    const lied = reconLandingSurfaces(page, {
      films: ['/landings/amaris.mp4'],
      work: ['A different engagement.'],
      story: { title: 'Other title', summary: 'Other summary', outcome: 'Other outcome' },
    });
    expect(lied.passed).toBe(false);
    expect(lied.findings).toEqual([
      'The film on the page does not match the landing.',
      'The work on the page does not match the landing.',
      'The story on the page does not match the landing.',
    ]);
    const filmOnly = reconLandingSurfaces(page, {
      ...reading,
      films: ['/landings/amaris.mp4'],
    });
    expect(filmOnly.findings).toEqual(['The film on the page does not match the landing.']);
    const empty = reconLandingSurfaces(page, {
      films: [],
      work: [],
      story: { title: '', summary: '', outcome: '' },
    });
    expect(empty.passed).toBe(false);
    expect(empty.findings).toHaveLength(3);
  });

  it('fails when the headline, the lede, and the kicker on the page do not match', () => {
    const page = composePage({ customer: 'montu', story: storySource(null) });
    expect(page).not.toBeNull();
    if (!page) return;
    const reading = {
      headline: page.headline,
      lede: page.lede,
      kicker: page.name === '' ? '' : `Work with ${page.name}`,
    };
    expect(reconLandingHero(page, reading).passed).toBe(true);
    const lied = reconLandingHero(page, {
      headline: 'A different headline',
      lede: 'A different lede',
      kicker: 'Work with Amaris',
    });
    expect(lied.passed).toBe(false);
    expect(lied.findings).toEqual([
      'The headline on the page does not match the landing.',
      'The lede on the page does not match the landing.',
      'The kicker on the page does not match the landing.',
    ]);
    const headlineOnly = reconLandingHero(page, { ...reading, headline: 'A different headline' });
    expect(headlineOnly.findings).toEqual(['The headline on the page does not match the landing.']);
    const empty = reconLandingHero(page, { headline: '', lede: '', kicker: '' });
    expect(empty.passed).toBe(false);
    expect(empty.findings).toHaveLength(3);
  });

  it('fails when the flag, the prepared line, and the source on the page do not match', () => {
    const page = composePage({ customer: 'montu', story: storySource(null) });
    expect(page).not.toBeNull();
    if (!page) return;
    const reading = {
      flag: page.anonymized ? 'Anonymized' : 'Not anonymized',
      prepared: 'Prepared with Vision',
      source: landingSourceNote(page.origin),
    };
    expect(reading.source).not.toBe('');
    expect(reconLandingIdentity(page, reading).passed).toBe(true);
    const lied = reconLandingIdentity(page, {
      flag: 'Anonymized',
      prepared: 'Prepared with someone else',
      source: 'Stories on this page were pulled from somewhere else.',
    });
    expect(lied.passed).toBe(false);
    expect(lied.findings).toEqual([
      'The flag on the page does not match the landing.',
      'The prepared line on the page does not match the landing.',
      'The source on the page does not match the landing.',
    ]);
    const flagOnly = reconLandingIdentity(page, { ...reading, flag: 'Anonymized' });
    expect(flagOnly.findings).toEqual(['The flag on the page does not match the landing.']);
    const blank = reconLandingIdentity(page, { flag: '', prepared: '', source: '' });
    expect(blank.passed).toBe(false);
    expect(blank.findings).toHaveLength(3);
  });
});
