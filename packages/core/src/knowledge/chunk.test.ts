import { describe, expect, it } from 'vitest';
import {
  CHUNK_TARGET_TOKENS,
  MAX_KNOWLEDGE_CHUNKS,
  chunkDocument,
  estimateTokens,
} from './chunk.js';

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
    expect(chunkDocument('v', '# One\r\rAlpha.\r\r# Two\r\rBeta.')).toEqual(
      chunkDocument('v', '# One\n\nAlpha.\n\n# Two\n\nBeta.'),
    );
  });

  it('keeps a whole character when a long word is split', () => {
    const word = '😀'.repeat(3000);
    const chunks = chunkDocument('v', `# A\n\n${word}`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      const broken = [...chunk.text].some((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code >= 0xd800 && code <= 0xdfff;
      });
      expect(broken).toBe(false);
    }
    const stored = chunks.map((chunk) => chunk.text.replace(/^# A\n\n/, '')).join('');
    expect(stored).toBe(word);
  });

  it('fits plain text at 25 MiB and one byte either side of a full window', () => {
    const limit = 25 * 1024 * 1024;
    const width = CHUNK_TARGET_TOKENS * 4;
    expect(MAX_KNOWLEDGE_CHUNKS).toBe(Math.ceil(limit / width));
    const under = chunkDocument('version-1', 'a'.repeat(limit - 1));
    const at = chunkDocument('version-1', 'a'.repeat(limit));
    const over = chunkDocument('version-1', 'a'.repeat(limit + 1));
    expect(under.length).toBeLessThanOrEqual(MAX_KNOWLEDGE_CHUNKS);
    expect(at.length).toBeLessThanOrEqual(MAX_KNOWLEDGE_CHUNKS);
    // One byte over the file limit still fits the last window. The byte check refuses it.
    expect(over.length).toBeLessThanOrEqual(MAX_KNOWLEDGE_CHUNKS);
    const past = chunkDocument('version-1', 'a'.repeat((MAX_KNOWLEDGE_CHUNKS + 1) * width));
    expect(past.length).toBeGreaterThan(MAX_KNOWLEDGE_CHUNKS);
  });
});
