/**
 * A verified file is served as the buffer we already hold. A range copies only
 * that range.
 */
import { describe, expect, it } from 'vitest';
import { responseBody } from './loader';

describe('responseBody', () => {
  it('returns the same buffer when the view covers it', () => {
    const buffer = new ArrayBuffer(8);
    const view = new Uint8Array(buffer);
    view[0] = 7;
    expect(responseBody(view)).toBe(buffer);
  });

  it('copies a range without copying the parent buffer', () => {
    const buffer = new ArrayBuffer(336);
    const view = new Uint8Array(buffer, 10, 4);
    view.set([1, 2, 3, 4]);
    const body = responseBody(view);
    expect(body).not.toBe(buffer);
    expect(body.byteLength).toBe(4);
    expect([...new Uint8Array(body)]).toEqual([1, 2, 3, 4]);
  });
});
