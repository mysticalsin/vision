import { describe, expect, it } from 'vitest';
import { clipKnowledgePreview, KNOWLEDGE_PREVIEW_MAX } from './preview.js';

describe('knowledge preview', () => {
  it('keeps a short text whole and marks a longer one as cut', () => {
    expect(clipKnowledgePreview('Harbour.')).toEqual({ text: 'Harbour.', truncated: false });
    const long = 'a'.repeat(KNOWLEDGE_PREVIEW_MAX + 1);
    const cut = clipKnowledgePreview(long);
    expect(cut.truncated).toBe(true);
    expect(cut.text).toHaveLength(KNOWLEDGE_PREVIEW_MAX);
    expect(cut.text.endsWith('a')).toBe(true);
  });

  it('does not end the preview on half an emoji', () => {
    const text = `${'a'.repeat(KNOWLEDGE_PREVIEW_MAX - 1)}🙂`;
    const cut = clipKnowledgePreview(text);
    expect(cut.truncated).toBe(true);
    expect(cut.text.endsWith('a')).toBe(true);
    expect(cut.text).not.toMatch(/[\uD800-\uDBFF]$/);
  });
});
