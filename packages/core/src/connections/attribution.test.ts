import { describe, expect, it } from 'vitest';
import { connectionAttribution } from './attribution.js';

describe('connection attribution', () => {
  it('keeps null title, date, and URL and names them missing', () => {
    const attribution = connectionAttribution({
      connectionName: 'Example wiki',
      serverType: 'outline',
      retrievedAt: 1_763_400_000_000,
      title: null,
      sourceDate: null,
      sourceUrl: null,
    });
    expect(attribution).toEqual({
      connectionName: 'Example wiki',
      sourceLabel: 'Outline',
      title: null,
      sourceDate: null,
      sourceUrl: null,
      retrievedThrough: 'Example wiki',
      retrievedAt: 1_763_400_000_000,
      missing: ['title', 'sourceDate', 'sourceUrl'],
    });
  });

  it('uses the server type label, or not returned when the type is unknown', () => {
    expect(
      connectionAttribution({
        connectionName: 'A',
        serverType: 'http',
        retrievedAt: 1,
        title: null,
        sourceDate: null,
        sourceUrl: null,
      }).sourceLabel,
    ).toBe('HTTP');
    expect(
      connectionAttribution({
        connectionName: 'A',
        serverType: 'other',
        retrievedAt: 1,
        title: null,
        sourceDate: null,
        sourceUrl: null,
      }).sourceLabel,
    ).toBe('Other');
    expect(
      connectionAttribution({
        connectionName: 'A',
        serverType: '',
        retrievedAt: 1,
        title: null,
        sourceDate: null,
        sourceUrl: null,
      }).sourceLabel,
    ).toBe('not returned');
  });

  it('omits a field from missing only when the test returned it', () => {
    const attribution = connectionAttribution({
      connectionName: 'Example wiki',
      serverType: 'outline',
      retrievedAt: 2,
      title: 'A case',
      sourceDate: null,
      sourceUrl: null,
    });
    expect(attribution.title).toBe('A case');
    expect(attribution.missing).toEqual(['sourceDate', 'sourceUrl']);
    expect(attribution.retrievedThrough).toBe('Example wiki');
  });
});
