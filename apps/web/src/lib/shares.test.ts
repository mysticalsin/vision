import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { formatPercent, formatWatchTime } from './format';
import {
  averageCompletion,
  completionPerVideo,
  customDateBounds,
  domainOf,
  extendOptions,
  endOfDay,
  toDateInput,
  isDateWithin,
  namedCustomersOf,
  parseLockDomains,
  parseRecipients,
  rightsBlockedOf,
  unavailableVideosOf,
  type ShareViewer,
} from './shares';

const viewer = (completion: Record<string, number>): ShareViewer => ({
  email: 'a@b.com',
  origin: 'invited',
  opens: 1,
  plays: 1,
  watchedMs: 1,
  completionByVideo: completion,
  firstSeen: 1,
  lastSeen: 2,
});

describe('parseRecipients', () => {
  it('splits on commas, spaces, semicolons and newlines and normalises case', () => {
    expect(parseRecipients('Jane@Client.com, bob@client.com;\n  eve@client.com  ').valid).toEqual([
      'jane@client.com',
      'bob@client.com',
      'eve@client.com',
    ]);
  });

  it('drops the display names of Outlook-style entries and keeps their addresses', () => {
    expect(
      parseRecipients('Jane Doe <jane@client.com>; "Doe, Bob" <bob@client.com>; eve@client.com'),
    ).toEqual({ valid: ['jane@client.com', 'bob@client.com', 'eve@client.com'], invalid: [] });
    // A bare address before a named one is not swallowed as a display name.
    expect(parseRecipients('a@x.com b@x.com Jane <j@x.com>').valid).toEqual([
      'a@x.com',
      'b@x.com',
      'j@x.com',
    ]);
  });

  it('reports what is not an address', () => {
    const { valid, invalid } = parseRecipients('Jane <jane@client.com> nobody, @x');
    expect(valid).toEqual(['jane@client.com']);
    expect(invalid).toEqual(['nobody', '@x']);
  });

  it('is empty for blank text', () => {
    expect(parseRecipients(' \n ,')).toEqual({ valid: [], invalid: [] });
  });
});

describe('custom expiry dates', () => {
  const now = new Date(2026, 10, 4, 15, 30).getTime();
  it('allows tomorrow up to the day before five years from today', () => {
    expect(customDateBounds(now)).toEqual({ min: '2026-11-05', max: '2031-11-03' });
    expect(isDateWithin('2026-11-04', '2026-11-05', '2031-11-03')).toBe(false);
    expect(isDateWithin('2026-11-05', '2026-11-05', '2031-11-03')).toBe(true);
    expect(isDateWithin('2031-11-04', '2026-11-05', '2031-11-03')).toBe(false);
  });

  it('ends a real day at 23:59:59 UTC and rejects a day that is not on the calendar', () => {
    expect(endOfDay('2026-12-01')).toBe(Date.UTC(2026, 11, 1, 23, 59, 59));
    expect(endOfDay('2024-02-29')).toBe(Date.UTC(2024, 1, 29, 23, 59, 59));
    expect(endOfDay('2026-02-29')).toBeNull();
    expect(endOfDay('2026-02-31')).toBeNull();
    expect(endOfDay('2026-11-31')).toBeNull();
    expect(endOfDay('1900-02-29')).toBeNull();
    expect(endOfDay('')).toBeNull();
    expect(endOfDay('01/12/2026')).toBeNull();
    // February 31 must not roll into March and then count as inside the window.
    expect(isDateWithin('2026-02-31', '2026-02-01', '2026-03-31')).toBe(false);
    expect(isDateWithin('2026-11-31', '2026-11-05', '2031-11-03')).toBe(false);
    expect(isDateWithin('2026-12-01', '2026-11-05', '2031-11-03')).toBe(true);
  });

  it('bounds custom dates on the UTC calendar', () => {
    const now = Date.UTC(2026, 10, 4, 23, 30);
    expect(customDateBounds(now)).toEqual({ min: '2026-11-05', max: '2031-11-03' });
    expect(toDateInput(new Date(now))).toBe('2026-11-04');
  });
});

describe('analytics maths', () => {
  const items = [{ videoId: 'v1' }, { videoId: 'v2' }];
  it('averages completion per video over the viewers who started it', () => {
    const viewers = [viewer({ v1: 1, v2: 0.5 }), viewer({ v1: 0.5 }), viewer({})];
    expect(completionPerVideo(items, viewers)).toEqual([
      { videoId: 'v1', average: 0.75, started: 2 },
      { videoId: 'v2', average: 0.5, started: 1 },
    ]);
    expect(averageCompletion(viewers)).toBeCloseTo((1 + 0.5 + 0.5) / 3);
  });

  it('has no average before anyone watched', () => {
    expect(averageCompletion([viewer({})])).toBeNull();
    expect(completionPerVideo(items, [])[0]).toEqual({ videoId: 'v1', average: null, started: 0 });
  });

  it('takes the domain of an address', () => {
    expect(domainOf('jane@client.example.com')).toBe('client.example.com');
  });
});

describe('formatting', () => {
  it('writes watch time for people', () => {
    expect(formatWatchTime(0)).toBe('0 s');
    expect(formatWatchTime(42_400)).toBe('42 s');
    expect(formatWatchTime(12 * 60_000)).toBe('12 min');
    expect(formatWatchTime(65 * 60_000)).toBe('1 h 05 min');
    expect(formatWatchTime(3 * 3_600_000)).toBe('3 h 00 min');
  });

  it('writes whole percentages', () => {
    expect(formatPercent(0.734)).toBe('73%');
  });
});

describe('409 details', () => {
  it('reads named customers and unavailable videos, and nothing from other errors', () => {
    const named = new ApiError(409, 'conflict', 'x', {
      namedCustomers: [{ videoId: 'v', customers: ['ACME'] }],
    });
    expect(namedCustomersOf(named)).toEqual([{ videoId: 'v', customers: ['ACME'] }]);
    expect(unavailableVideosOf(named)).toBeNull();
    const gone = new ApiError(409, 'conflict', 'x', { videoIds: ['v'] });
    expect(unavailableVideosOf(gone)).toEqual(['v']);
    expect(namedCustomersOf(gone)).toBeNull();
    expect(namedCustomersOf(new ApiError(400, 'x', 'x', { namedCustomers: [] }))).toBeNull();
    expect(namedCustomersOf(new Error('x'))).toBeNull();
  });
});

describe('extendOptions', () => {
  const now = new Date(2026, 10, 4, 12).getTime();
  const DAY = 86_400_000;
  it('offers only what lies beyond the current expiry', () => {
    const in3 = extendOptions(now + 3 * DAY, now);
    expect(in3).toMatchObject({ days7: true, days30: true, never: true, any: true });
    const in20 = extendOptions(now + 20 * DAY, now);
    expect(in20).toMatchObject({ days7: false, days30: true, never: true });
    expect(in20.minDate > '2026-11-24').toBe(true);
    const in60 = extendOptions(now + 60 * DAY, now);
    expect(in60).toMatchObject({ days7: false, days30: false, never: true, any: true });
  });

  it('offers everything for an expired screening and nothing for a lifetime link', () => {
    const expired = extendOptions(now - DAY, now);
    expect(expired).toMatchObject({
      days7: true,
      days30: true,
      never: true,
      minDate: '2026-11-05',
    });
    expect(extendOptions(null, now).any).toBe(false);
  });
});

describe('parseLockDomains', () => {
  it('keeps exact domains once, lower case, from any separator', () => {
    expect(
      parseLockDomains(' Buyer.Example, buyer.example;partner.example\nbuyer.example '),
    ).toEqual({
      domains: ['buyer.example', 'partner.example'],
      invalid: [],
    });
  });

  it('reports wildcards, addresses and bare names instead of guessing', () => {
    expect(parseLockDomains('*.buyer.example ana@buyer.example buyer')).toEqual({
      domains: [],
      invalid: ['*.buyer.example', 'ana@buyer.example', 'buyer'],
    });
  });
});

describe('rightsBlockedOf', () => {
  it('reads the videos a 409 refused under their rights, and nothing from other errors', () => {
    const refused = new ApiError(409, 'conflict', 'x', {
      rightsBlocked: [{ videoId: 'v1', reason: 'stale' }, { bad: true }],
    });
    expect(rightsBlockedOf(refused)).toEqual([{ videoId: 'v1', reason: 'stale' }]);
    expect(rightsBlockedOf(new ApiError(409, 'conflict', 'x', { videoIds: ['v1'] }))).toBeNull();
    expect(rightsBlockedOf(new ApiError(400, 'validation', 'x'))).toBeNull();
  });
});
