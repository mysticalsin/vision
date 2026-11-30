import { describe, expect, it } from 'vitest';
import { bidAccess } from './bids.js';

const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

describe('bid answer paths', () => {
  it('opens the answer routes for a person with bid, and hides them otherwise', () => {
    for (const path of [
      `/api/bids/${ID}`,
      `/api/bids/${ID}/review`,
      `/api/bids/${ID}/assets`,
      `/api/bids/${ID}/assets/${ID}`,
      `/api/bids/${ID}/answers/docx`,
      `/api/bids/${ID}/answers/pptx`,
      `/api/bids/${ID}/answers/txt`,
      `/api/bids/${ID}/fields/price/validate`,
    ]) {
      expect(bidAccess(['bid'], path)).toBe('ok');
      expect(bidAccess([], path)).toBe('not_found');
    }
    expect(bidAccess(['bid'], '/api/bids/not-an-id/answers/pptx')).toBe('not_found');
    expect(bidAccess(['bid'], '/api/bids/model-key')).toBe('ok');
    expect(bidAccess([], '/api/bids/model-key')).toBe('not_found');
  });
});
