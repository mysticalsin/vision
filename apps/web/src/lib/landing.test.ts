import { describe, expect, it } from 'vitest';
import { viewEventRequest } from './landing';

describe('viewEventRequest', () => {
  it('sends a view only after an allow', () => {
    expect(viewEventRequest(null)).toBeNull();
    expect(viewEventRequest(false)).toBeNull();
    expect(viewEventRequest(true)).toEqual({ type: 'view' });
  });
});
