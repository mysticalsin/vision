import { describe, expect, it } from 'vitest';
import { capToolNames } from './transport.js';

const TOKEN = 'synthetic-token-never-shown-0123456789';

describe('capToolNames', () => {
  it('drops a name that contains the token anywhere, not only an exact copy', () => {
    expect(
      capToolNames(
        [
          `pre-${TOKEN}-post`,
          TOKEN.slice(0, 16),
          `${'n'.repeat(120)}${TOKEN.slice(0, 20)}`,
          'search',
        ],
        TOKEN,
      ),
    ).toEqual(['search']);
  });
});
