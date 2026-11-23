import { describe, expect, it } from 'vitest';
import { CHUNK_TARGET_TOKENS, chunkDocument, estimateTokens } from './chunk.js';

describe('knowledge chunks', () => {
  it('splits on headings into chunks of about 1000 tokens with stable ids', () => {
    expect(CHUNK_TARGET_TOKENS).toBe(1000);
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('invoice')).toBeGreaterThan(0);

    const text = `# Pricing\n\n${'invoice '.repeat(2500)}\n\n# Terms\n\nPayment is due on delivery.`;
    const chunks = chunkDocument('version-1', text);

    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.tokens <= CHUNK_TARGET_TOKENS)).toBe(true);
    expect(chunks.every((chunk) => chunk.tokens === estimateTokens(chunk.text))).toBe(true);
    expect(chunks[0]?.tokens).toBeGreaterThanOrEqual(900);
    expect(chunks[0]?.heading).toBe('Pricing');
    expect(chunks[0]?.text).toContain('Pricing');
    expect(chunks[0]?.text).toContain('invoice');

    const payment = chunks.find((chunk) => chunk.text.includes('Payment is due on delivery.'));
    expect(payment?.text).toContain('Terms');
    expect(payment?.tokens).toBeLessThanOrEqual(CHUNK_TARGET_TOKENS);

    expect(chunks.map((chunk) => chunk.id)).toEqual(
      chunks.map((_, index) => `version-1:c${index}`),
    );
    expect(chunkDocument('version-1', text).map((chunk) => chunk.id)).toEqual(
      chunks.map((chunk) => chunk.id),
    );
    expect(chunkDocument('version-2', text)[0]?.id).toBe('version-2:c0');

    const packed = chunkDocument('version-1', `# One\n\nAlpha.\n\n# Two\n\nBeta.`);
    expect(packed).toHaveLength(1);
    expect(packed[0]?.heading).toBe('One');
    expect(packed[0]?.text).toContain('Alpha.');
    expect(packed[0]?.text).toContain('Beta.');
    expect(chunkDocument('version-1', '   ')).toEqual([]);
  });

  it('accepts 100 chunks and the next chunk is past the cap', () => {
    const piece = 'a'.repeat(4000);
    const atCap = Array.from({ length: 100 }, () => piece).join('\n\n');
    const over = Array.from({ length: 101 }, () => piece).join('\n\n');
    expect(chunkDocument('version-1', atCap)).toHaveLength(100);
    expect(chunkDocument('version-1', over)).toHaveLength(101);
  });
});
