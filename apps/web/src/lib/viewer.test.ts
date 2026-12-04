import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { formatLongDate, formatUtcDateTime, formatUtcMinute } from '@/lib/format';
import {
  firstAvailable,
  formatWait,
  nextAvailable,
  resumeId,
  retryAfterSeconds,
  type ReelItem,
} from '@/lib/viewer';

const item = (videoId: string, available = true): ReelItem => ({
  videoId,
  title: videoId,
  durationMs: available ? 60_000 : null,
  posterUrl: null,
  chapters: [],
  available,
});

describe('playlist order', () => {
  const items = [item('a'), item('b', false), item('c'), item('d', false)];

  it('starts at the first video that can be played', () => {
    expect(firstAvailable(items)?.videoId).toBe('a');
    expect(firstAvailable([item('x', false), item('y')])?.videoId).toBe('y');
    expect(firstAvailable([item('x', false)])).toBeUndefined();
  });

  it('skips videos that are no longer available and stops at the end', () => {
    expect(nextAvailable(items, 'a')?.videoId).toBe('c');
    expect(nextAvailable(items, 'c')).toBeUndefined();
    expect(nextAvailable(items, 'unknown')?.videoId).toBe('a');
  });

  it('keeps the story that is playing, or the next one, or the first one left', () => {
    const prior = [item('a'), item('b'), item('c')];
    expect(resumeId(prior, prior, 'b')).toBe('b');
    expect(resumeId(prior, [item('b'), item('c')], 'a')).toBe('b');
    expect(resumeId(prior, [item('a'), item('c')], 'b')).toBe('c');
    expect(resumeId(prior, [item('a'), item('b')], 'c')).toBe('a');
    expect(resumeId(prior, [item('a', false), item('c')], 'a')).toBe('c');
    expect(resumeId(prior, [item('a', false)], 'a')).toBeNull();
    expect(resumeId(prior, [], 'a')).toBeNull();
  });
});

describe('formatWait', () => {
  it.each([
    [1, '1 second'],
    [45, '45 seconds'],
    [60, '1 minute'],
    [61, '2 minutes'],
    [720, '12 minutes'],
    [3600, '1 hour'],
    [7300, '3 hours'],
  ])('%i s reads %s', (seconds, text) => {
    expect(formatWait(seconds)).toBe(text);
  });
});

describe('retryAfterSeconds', () => {
  it('reads the wait from a rate-limit error, rounded up to whole seconds', () => {
    const err = new ApiError(429, 'rate_limited', 'Slow down', { retryAfterMs: 61_200 });
    expect(retryAfterSeconds(err)).toBe(62);
  });

  it('is undefined for other errors or a missing wait', () => {
    expect(retryAfterSeconds(new ApiError(429, 'rate_limited', 'x'))).toBeUndefined();
    expect(
      retryAfterSeconds(new ApiError(400, 'validation', 'x', { retryAfterMs: 5 })),
    ).toBeUndefined();
    expect(retryAfterSeconds(new Error('x'))).toBeUndefined();
  });
});

describe('formatLongDate', () => {
  it('writes the day, the month in full and the year', () => {
    expect(formatLongDate(Date.UTC(2026, 11, 4, 12))).toBe('4 December 2026');
  });
});

describe('formatUtcDateTime', () => {
  it('writes the instant in UTC, including seconds and the zone name', () => {
    expect(formatUtcDateTime(Date.UTC(2026, 10, 3, 16, 44, 0))).toBe('3 Nov 2026, 16:44:00 UTC');
    expect(formatUtcDateTime(1_700_000_000_000)).toBe('14 Nov 2023, 22:13:20 UTC');
  });
});

describe('formatUtcMinute', () => {
  it('writes the instant in UTC to the minute', () => {
    expect(formatUtcMinute(Date.UTC(2026, 10, 3, 16, 44, 9))).toBe('3 Nov 2026, 16:44 UTC');
  });
});
