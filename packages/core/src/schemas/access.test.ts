import { describe, expect, it } from 'vitest';
import { PutMappingBody } from './access.js';

const reason = 'Offices were confirmed';

describe('PutMappingBody', () => {
  it('rejects a repeated signal with a field message', () => {
    const parsed = PutMappingBody.safeParse({
      directorGroup: '',
      reason,
      entries: [
        { kind: 'team', value: 'sales', region: 'emea' },
        { kind: 'team', value: ' sales ', region: 'americas' },
      ],
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ['entries', 1, 'value'],
          message: 'Already in the mapping',
        }),
      ]),
    );
  });

  it('rejects a director group that repeats a team signal', () => {
    const parsed = PutMappingBody.safeParse({
      directorGroup: 'directors',
      reason,
      entries: [{ kind: 'team', value: 'directors', region: 'emea' }],
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ['directorGroup'], message: 'Matches a team signal' }),
      ]),
    );
  });

  it('accepts distinct signals, including a director group that is not one of them', () => {
    const parsed = PutMappingBody.safeParse({
      directorGroup: 'directors',
      reason,
      entries: [
        { kind: 'location', value: 'paris', region: 'emea' },
        { kind: 'team', value: 'sales', region: 'emea' },
        { kind: 'location', value: 'sales', region: 'emea' },
      ],
    });
    expect(parsed.success).toBe(true);
  });
});
