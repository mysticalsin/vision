import { describe, expect, it } from 'vitest';
import {
  HIGGSFIELD_KLING_CLIP,
  HIGGSFIELD_SOUL_STILL,
  higgsfieldAuthorization,
  higgsfieldStatusUrl,
  interpretHiggsfieldProbe,
} from './higgsfield.js';

describe('higgsfield', () => {
  it('builds the documented auth header and model urls', () => {
    expect(higgsfieldAuthorization('key_id', 'key_secret')).toBe('Key key_id:key_secret');
    expect(HIGGSFIELD_SOUL_STILL).toBe('https://api.higgsfield.ai/higgsfield-ai/soul/v2/standard');
    expect(HIGGSFIELD_KLING_CLIP).toContain('/kling-video/v2.5-turbo/standard/image-to-video');
  });

  it('treats a missing request as a successful credential check', () => {
    expect(interpretHiggsfieldProbe(404)).toBe('connected');
    expect(interpretHiggsfieldProbe(200)).toBe('connected');
    expect(interpretHiggsfieldProbe(401)).toBe('rejected');
    expect(interpretHiggsfieldProbe(403)).toBe('rejected');
    expect(interpretHiggsfieldProbe(500)).toBe('unavailable');
    expect(interpretHiggsfieldProbe(0)).toBe('unavailable');
  });

  it('only polls Higgsfield request ids', () => {
    expect(higgsfieldStatusUrl('d7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff')).toBe(
      'https://api.higgsfield.ai/requests/d7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff/status',
    );
    expect(higgsfieldStatusUrl('https://evil.example/status')).toBeNull();
  });
});
