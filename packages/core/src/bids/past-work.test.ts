import { describe, expect, it } from 'vitest';
import type { SpotlightRevClient } from '../stories/landing.js';
import {
  bidPastWork,
  citedPastWork,
  pastWorkText,
  spotlightAvailability,
  titleFromFileName,
} from './past-work.js';

const story = {
  id: 'rev-1',
  title: 'From Spotlight Rev',
  summary: 'Pulled for this bid.',
  outcome: 'The proposal can cite it.',
  work: ['The engagement Spotlight Rev returned.'],
  video: { src: '/from-spotlight.mp4', title: 'Spotlight film' },
};

describe('past work', () => {
  it('uses the typed Mantu sample when Spotlight Rev is not connected', async () => {
    const work = await bidPastWork(null, 'mantu');
    expect(work.origin).toBe('local-sample');
    expect(work.note).toBe(
      'These stories are a local sample. Spotlight Rev is not connected, so nothing was pulled from it.',
    );
    expect(work.title).toBe('The operations review, watched before the bid');
    expect(pastWorkText(work)).toContain('Mantu');
    expect(pastWorkText(work)).not.toContain('Montu');
    expect(pastWorkText(work)).toContain(work.note);
    expect(pastWorkText(work)).not.toContain(
      'Stories on this page were pulled from Spotlight Rev.',
    );
  });

  it('uses the typed Amaris sample and refuses the older spelling', async () => {
    const amaris = await bidPastWork(null, 'Amaris');
    expect(amaris.title).toBe('Customer films stay in the room');
    expect(amaris.work.join(' ')).toContain('Amaris is part of Mantu');
    const missing = await bidPastWork(null, 'montu');
    expect(missing.origin).toBe('local-sample');
    expect(missing.title).toBe('');
    expect(missing.work).toEqual([]);
  });

  it('uses Spotlight Rev only when the client returns a story', async () => {
    const client: SpotlightRevClient = {
      successStories: (customer) => {
        expect(customer).toBe('mantu');
        return Promise.resolve([story]);
      },
    };
    const work = await bidPastWork(client, 'mantu');
    expect(work.origin).toBe('spotlight-rev');
    expect(work.title).toBe('From Spotlight Rev');
    expect(work.note).toBe('Stories on this page were pulled from Spotlight Rev.');
    expect(work.work).toEqual(['The engagement Spotlight Rev returned.']);
  });

  it('does not claim a pull when the client returns nothing or throws', async () => {
    const empty: SpotlightRevClient = { successStories: () => Promise.resolve([]) };
    const broken: SpotlightRevClient = {
      successStories: () => Promise.reject(new Error('down')),
    };
    for (const client of [empty, broken]) {
      const work = await bidPastWork(client, 'mantu');
      expect(work.origin).toBe('local-sample');
      expect(work.note).toBe('Nothing was pulled. The proposal uses the local sample.');
      expect(work.title).toBe('The operations review, watched before the bid');
      expect(work.note).not.toContain('Stories on this page were pulled from Spotlight Rev.');
    }
  });

  it('names a connected row that this pipeline cannot call, and ignores any other name', () => {
    expect(spotlightAvailability([])).toBe('absent');
    expect(spotlightAvailability([{ name: 'Example wiki', status: 'connected' }])).toBe('absent');
    expect(spotlightAvailability([{ name: 'Spotlight Rev', status: 'not_connected' }])).toBe(
      'not_connected',
    );
    expect(spotlightAvailability([{ name: 'Spotlight Ref', status: 'not_connected' }])).toBe(
      'not_connected',
    );
    expect(spotlightAvailability([{ name: 'spotlight   rev', status: 'connected' }])).toBe(
      'unwired',
    );
    expect(spotlightAvailability([{ name: 'Spotlight Revolution', status: 'connected' }])).toBe(
      'absent',
    );
  });

  it('keeps the local sample when a connection is saved and no client is passed', async () => {
    const work = await bidPastWork(null, 'mantu', 'unwired');
    expect(work.origin).toBe('local-sample');
    expect(work.note).toBe('Nothing was pulled. The proposal uses the local sample.');
    expect(work.note).not.toContain('Stories on this page were pulled from Spotlight Rev.');
    expect(work.title).toBe('The operations review, watched before the bid');
  });

  it('cites each Spotlight Ref title and description', () => {
    const work = citedPastWork('mantu', [
      { title: 'Warehouse cutover', description: 'One region went live.' },
      { title: 'Second reference', description: null },
    ]);
    expect(work.origin).toBe('spotlight-rev');
    expect(work.note).toBe('These citations were pulled from Spotlight Ref.');
    expect(work.title).toBe('Warehouse cutover');
    expect(work.summary).toBe('One region went live.');
    expect(work.work).toEqual(['Warehouse cutover. One region went live.', 'Second reference']);
    expect(pastWorkText(work)).not.toContain(
      'Stories on this page were pulled from Spotlight Rev.',
    );
    const empty = citedPastWork('Amaris', []);
    expect(empty.origin).toBe('local-sample');
    expect(empty.note).toBe('Nothing was pulled. The proposal uses the local sample.');
    expect(empty.work.join(' ')).toContain('Amaris is part of Mantu');
  });
});

describe('title from a dropped file', () => {
  it('drops the extension and falls back when the name is empty', () => {
    expect(titleFromFileName('harbour-rfp.txt')).toBe('harbour rfp');
    expect(titleFromFileName('Q3_Harbour.pdf')).toBe('Q3 Harbour');
    expect(titleFromFileName('.txt')).toBe('Proposal');
    expect(titleFromFileName('')).toBe('Proposal');
  });
});
