import { describe, expect, it } from 'vitest';
import { validateConnectionChoices } from './permissions.js';

const base = {
  permission: 'read_only',
  clientFacingAllowed: false,
  dataSources: ['case_studies'],
  allowedUses: ['meeting_prep'],
};

describe('connection permission', () => {
  it('accepts read-only with client-facing off', () => {
    expect(validateConnectionChoices(base).ok).toBe(true);
    expect(validateConnectionChoices({ ...base, dataSources: [], allowedUses: [] }).ok).toBe(true);
  });

  it('rejects any permission other than read-only', () => {
    expect(validateConnectionChoices({ ...base, permission: 'write' }).ok).toBe(false);
    expect(validateConnectionChoices({ ...base, permission: 'read_write' }).ok).toBe(false);
  });

  it('rejects client-facing, including the reserved allowed use', () => {
    expect(validateConnectionChoices({ ...base, clientFacingAllowed: true }).ok).toBe(false);
    expect(validateConnectionChoices({ ...base, allowedUses: ['client_facing'] }).ok).toBe(false);
    expect(
      validateConnectionChoices({ ...base, allowedUses: ['meeting_prep', 'client_facing'] }).ok,
    ).toBe(false);
  });

  it('rejects a data source or use outside the vocabulary', () => {
    expect(validateConnectionChoices({ ...base, dataSources: ['raw_transcripts'] }).ok).toBe(false);
    expect(validateConnectionChoices({ ...base, allowedUses: ['export'] }).ok).toBe(false);
  });
});
