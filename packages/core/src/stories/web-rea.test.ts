import { describe, expect, it } from 'vitest';
import { composePage, storySource } from './landing.js';
import { reconShareOffer, shareOffer } from './web-rea.js';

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
});
