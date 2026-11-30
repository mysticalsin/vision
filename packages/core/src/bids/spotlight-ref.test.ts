import { describe, expect, it } from 'vitest';
import {
  citationLine,
  citationLines,
  parseSpotlightReferences,
  spotlightRefArguments,
  spotlightRefFilm,
  SPOTLIGHT_REF_TOOL,
} from './spotlight-ref.js';

const reference = {
  id: 'r1',
  title: 'Warehouse cutover',
  description: 'One region went live.',
  industry: 'logistics',
  valueEur: 12.5,
  usageCount: 3,
  documentUrl: 'https://docs.example/warehouse.pdf',
  tags: ['ops'],
  scoreBps: 8100,
};

describe('spotlight_ref', () => {
  it('names the tool and builds only the fields that were supplied', () => {
    expect(SPOTLIGHT_REF_TOOL).toBe('spotlight_ref');
    expect(spotlightRefArguments({ query: ' mantu ' })).toEqual({ query: 'mantu' });
    expect(
      spotlightRefArguments({
        query: 'Amaris',
        industry: 'consulting',
        tags: ['data', ''],
        limit: 8,
      }),
    ).toEqual({
      query: 'Amaris',
      industry: 'consulting',
      tags: ['data'],
      limit: 8,
    });
    expect(spotlightRefArguments({ query: '   ' })).toBeNull();
    expect(spotlightRefArguments({ query: 'mantu', limit: 0 })?.limit).toBeUndefined();
  });

  it('reads the text envelope and a bare reference list', () => {
    const envelope = {
      content: [
        { type: 'text', text: JSON.stringify({ mode: 'semantic', references: [reference] }) },
      ],
    };
    expect(parseSpotlightReferences(envelope)).toEqual([reference]);
    expect(parseSpotlightReferences({ references: [] })).toEqual([]);
    expect(parseSpotlightReferences({ isError: true, content: envelope.content })).toBeNull();
    expect(parseSpotlightReferences({ content: [{ type: 'text', text: 'nope' }] })).toBeNull();
  });

  it('cites title and description and does not turn documentUrl into a film', () => {
    expect(citationLine(reference)).toBe('Warehouse cutover. One region went live.');
    const lines = citationLines([reference, { title: 'Second reference', description: null }]);
    expect(lines).toEqual(['Warehouse cutover. One region went live.', 'Second reference']);
    expect(lines.join(' ')).not.toContain('docs.example');
    expect(lines.join(' ')).not.toContain('logistics');
    expect(spotlightRefFilm()).toEqual({ src: '', title: '' });
    expect(spotlightRefFilm().src).not.toBe(reference.documentUrl);
  });
});
