/** How much of an item is sent on the detail page. The rest stays in the stored file. */
export const KNOWLEDGE_PREVIEW_MAX = 4000;

/**
 * The start of the extracted text. A cut does not stop on the first half of an emoji.
 * `truncated` is true when characters were left off.
 */
export function clipKnowledgePreview(text: string): { text: string; truncated: boolean } {
  if (text.length <= KNOWLEDGE_PREVIEW_MAX) return { text, truncated: false };
  let end = KNOWLEDGE_PREVIEW_MAX;
  const tail = text.charCodeAt(end - 1);
  if (tail >= 0xd800 && tail <= 0xdbff) end -= 1;
  return { text: text.slice(0, end), truncated: true };
}
