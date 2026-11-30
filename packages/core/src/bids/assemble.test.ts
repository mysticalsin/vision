import { describe, expect, it } from 'vitest';
import { answerBlock, answerPendingMessage, assembleProposal, proposalText } from './assemble.js';

const field = (
  id: string,
  label: string,
  value: string,
  status: 'filled' | 'empty' = 'filled',
) => ({
  id,
  label,
  status,
  value,
});

describe('answer block', () => {
  it('stays closed until the fields, a picture, a video, and a review are all in place', () => {
    expect(answerBlock({ openFields: 2, images: 0, videos: 0, reviewed: false })).toBe('open');
    expect(answerBlock({ openFields: 0, images: 0, videos: 1, reviewed: false })).toBe('media');
    expect(answerBlock({ openFields: 0, images: 1, videos: 0, reviewed: false })).toBe('media');
    expect(answerBlock({ openFields: 0, images: 1, videos: 1, reviewed: false })).toBe('review');
    expect(answerBlock({ openFields: 0, images: 1, videos: 1, reviewed: true })).toBe('ready');
    expect(answerPendingMessage('open')).toBe('A field is still open');
    expect(answerPendingMessage('media')).toBe('Add a picture and a video');
    expect(answerPendingMessage('review')).toBe('Review the answer first');
    expect(answerPendingMessage('ready')).toBeNull();
  });
});

describe('assemble proposal', () => {
  it('keeps filled fields in template order and splits pictures from videos', () => {
    const doc = assembleProposal({
      title: 'TEST Harbour bid',
      company: 'mantu',
      fields: [
        field('price', 'Pricing', 'EUR 500 a day'),
        field('scope', 'Scope', ''),
        field('buyer', 'Buyer', 'TEST Harbour'),
        field('need', 'Need', 'A warehouse delivery plan', 'empty'),
      ],
      media: [
        { id: 'v', kind: 'video', name: 'harbour.mp4' },
        { id: 'p', kind: 'image', name: 'harbour.png' },
      ],
    });
    expect(doc.companyLabel).toBe('Mantu');
    expect(doc.sections.map((section) => section.id)).toEqual(['buyer', 'price']);
    expect(doc.images.map((item) => item.name)).toEqual(['harbour.png']);
    expect(doc.videos.map((item) => item.name)).toEqual(['harbour.mp4']);
  });

  it('writes the filled words as plain text and leaves the pictures out', () => {
    const doc = assembleProposal({
      title: 'TEST Harbour bid',
      company: 'mantu',
      fields: [field('price', 'Pricing', 'EUR 500 a day'), field('buyer', 'Buyer', 'TEST Harbour')],
      media: [
        { id: 'v', kind: 'video', name: 'harbour.mp4' },
        { id: 'p', kind: 'image', name: 'harbour.png' },
      ],
    });
    expect(proposalText(doc)).toBe(
      'TEST Harbour bid\nMantu\n\nBuyer\nTEST Harbour\n\nPricing\nEUR 500 a day\n',
    );
    expect(proposalText(doc)).not.toContain('harbour.png');
    expect(proposalText(doc)).not.toContain('harbour.mp4');
  });

  it('adds past work after the filled fields', () => {
    const doc = assembleProposal({
      title: 'TEST Harbour bid',
      company: 'mantu',
      fields: [field('buyer', 'Buyer', 'TEST Harbour')],
      media: [],
      pastWork: 'These stories are a local sample.\nThe operations review',
    });
    expect(doc.sections.map((section) => section.id)).toEqual(['buyer', 'past_work']);
    expect(proposalText(doc)).toContain('Past work');
    expect(proposalText(doc)).toContain('local sample');
  });
});
