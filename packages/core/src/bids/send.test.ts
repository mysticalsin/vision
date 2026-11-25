import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../crypto.js';
import { bidDocument, bidDocumentHash, bidMessage, parseRecipients } from './send.js';

const fields = [
  { label: 'Buyer', value: 'TEST Harbour' },
  { label: 'Pricing', value: 'TEST value' },
];

describe('bid document', () => {
  it('is the title, the company, and each label and value', async () => {
    const text = bidDocument({ title: 'TEST bid', company: 'Mantu', fields });
    expect(text).toBe('TEST bid\n\nMantu\n\nBuyer\nTEST Harbour\n\nPricing\nTEST value');
    expect(text).not.toContain('INTERNAL-NOTE');
    expect(text).not.toContain('01ARZ3NDEKTSV4RRFFQ69G5FAV');
    expect(await bidDocumentHash(text)).toBe(await sha256Hex(text));
  });

  it('escapes the html and keeps the subject on one line', () => {
    const message = bidMessage('Buyer\n<script>', 'TEST\nbid');
    expect(message.subject).toBe('Bid: TEST bid');
    expect(message.subject).not.toContain('\n');
    expect(message.text).toBe('Buyer\n<script>');
    expect(message.html).toContain('&lt;script&gt;');
    expect(message.html).not.toContain('<script>');
    expect(message.html).not.toContain('href=');
    expect(message.html).not.toContain('<img');
  });

  it('accepts only the addresses that were typed, and at most five', () => {
    expect(parseRecipients(['  Buyer@TEST.invalid '])).toEqual({
      ok: true,
      recipients: ['buyer@test.invalid'],
    });
    expect(parseRecipients(['buyer@test.invalid', 'buyer@test.invalid']).ok).toBe(false);
    expect(parseRecipients(['not an email']).ok).toBe(false);
    expect(parseRecipients([]).ok).toBe(false);
    expect(
      parseRecipients([
        'a@test.invalid',
        'b@test.invalid',
        'c@test.invalid',
        'd@test.invalid',
        'e@test.invalid',
        'f@test.invalid',
      ]).ok,
    ).toBe(false);
  });
});
