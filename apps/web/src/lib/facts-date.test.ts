import { describe, expect, it } from 'vitest';
import { dayToEpoch, epochToDay } from './facts';

describe('fact review day', () => {
  it('stays usable through the calendar day that was picked', () => {
    const due = dayToEpoch('2026-12-01');
    expect(due).toBe(Date.parse('2026-12-01T23:59:59.000Z'));
    expect(epochToDay(due ?? 0)).toBe('2026-12-01');
    expect(Date.parse('2026-12-01T12:00:00.000Z') < (due ?? 0)).toBe(true);
    expect(dayToEpoch('2026-02-31')).toBeNull();
  });
});
