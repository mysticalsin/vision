import { describe, expect, it } from 'vitest';
import { chapterAt, chapterTicks } from './Chapters';
import { formatClock } from './time';

describe('formatClock', () => {
  it('formats minutes and seconds, and hours when needed', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(65)).toBe('1:05');
    expect(formatClock(200)).toBe('3:20');
    expect(formatClock(3725)).toBe('1:02:05');
  });

  it('floors fractions and tolerates unknown durations', () => {
    expect(formatClock(9.99)).toBe('0:09');
    expect(formatClock(Number.NaN)).toBe('0:00');
    expect(formatClock(-3)).toBe('0:00');
  });
});

describe('chapters', () => {
  const chapters = [
    { startMs: 0, title: 'Intro' },
    { startMs: 60_000, title: 'Demo' },
    { startMs: 150_000, title: 'Results' },
  ];

  it('finds the chapter playing at a position', () => {
    expect(chapterAt(chapters, 0)?.title).toBe('Intro');
    expect(chapterAt(chapters, 59_999)?.title).toBe('Intro');
    expect(chapterAt(chapters, 60_000)?.title).toBe('Demo');
    expect(chapterAt(chapters, 999_999)?.title).toBe('Results');
    expect(chapterAt([], 5)).toBeUndefined();
  });

  it('uses the latest chapter that has started, even when the list is not in order', () => {
    const shuffled = [
      { startMs: 60_000, title: 'Demo' },
      { startMs: 0, title: 'Intro' },
    ];
    expect(chapterAt(shuffled, 70_000)?.title).toBe('Demo');
    expect(chapterAt(shuffled, 10_000)?.title).toBe('Intro');
  });

  it('marks chapter boundaries on the scrubber, but not the start', () => {
    expect(chapterTicks(chapters, 200_000)).toEqual([0.3, 0.75]);
    expect(chapterTicks(chapters, 100_000)).toEqual([0.6]);
    expect(chapterTicks(chapters, 0)).toEqual([]);
  });
});
