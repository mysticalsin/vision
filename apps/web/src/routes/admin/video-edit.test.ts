import { describe, expect, it } from 'vitest';
import { videoDetailsSchema } from './video-edit';

const details = {
  title: 'Harbour walkthrough',
  description: '',
  serviceLineId: null,
  offerId: null,
  useCaseIds: [] as string[],
  language: 'en' as string | null,
  ownerUserId: null,
};

describe('video details language', () => {
  it('matches the API: trim, 1 to 10 characters, or null', () => {
    expect(videoDetailsSchema.safeParse(details).success).toBe(true);
    expect(videoDetailsSchema.safeParse({ ...details, language: null }).success).toBe(true);
    expect(videoDetailsSchema.safeParse({ ...details, language: 'x'.repeat(10) }).success).toBe(
      true,
    );
    expect(videoDetailsSchema.parse({ ...details, language: '  en  ' }).language).toBe('en');

    expect(videoDetailsSchema.safeParse({ ...details, language: 'x'.repeat(11) }).success).toBe(
      false,
    );
    expect(videoDetailsSchema.safeParse({ ...details, language: '' }).success).toBe(false);
    expect(videoDetailsSchema.safeParse({ ...details, language: '   ' }).success).toBe(false);
  });
});
