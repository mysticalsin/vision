/**
 * Heading-aware chunks for one item version. A chunk stays at or under {@link CHUNK_TARGET_TOKENS}
 * and prefers a heading as its start. Ids are `${versionId}:c${index}`, so the same text is the
 * same set of ids and re-chunking a version overwrites its own rows.
 */

/** Rough token: four characters, the usual English approximation. Packing uses this and nothing else. */
export const CHUNK_TARGET_TOKENS = 1000;
/**
 * The upload byte ceiling. A plain-text file of this size is one target window per
 * {@link CHUNK_TARGET_TOKENS} tokens. The chunk cap is that count, so a file the byte
 * check accepts is not refused again here. Zip entry names still count toward the byte
 * ceiling in the reader; this number does not drop them.
 */
export const KNOWLEDGE_TEXT_BYTE_LIMIT = 25 * 1024 * 1024;
export const MAX_KNOWLEDGE_CHUNKS = Math.ceil(
  KNOWLEDGE_TEXT_BYTE_LIMIT / (CHUNK_TARGET_TOKENS * 4),
);

export interface TextChunk {
  id: string;
  index: number;
  heading: string | null;
  text: string;
  tokens: number;
}

/** `ceil(length / 4)` of the trimmed text. Empty text is zero tokens. */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  return Math.ceil(trimmed.length / 4);
}

const HEADING = /^(#{1,6})[ \t]+(\S.*)$/;

interface Section {
  heading: string | null;
  body: string;
}

function sectionsOf(markdown: string): Section[] {
  const out: Section[] = [];
  let heading: string | null = null;
  let body: string[] = [];
  const flush = () => {
    const text = body.join('\n').trim();
    if (heading !== null || text !== '') out.push({ heading, body: text });
    body = [];
  };
  for (const line of markdown.replace(/\r\n|\r/g, '\n').split('\n')) {
    const match = HEADING.exec(line.trim());
    if (match) {
      flush();
      heading = (match[2] ?? '').trim();
      continue;
    }
    body.push(line);
  }
  flush();
  return out;
}

interface Piece {
  heading: string | null;
  text: string;
}

/** The heading line plus as many words as still fit. A word longer than the window is cut by characters. */
function piecesOf(section: Section): Piece[] {
  const prefix = section.heading ? `# ${section.heading}\n\n` : '';
  const words = section.body === '' ? [] : section.body.split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) {
    const text = prefix.trim();
    return text === '' ? [] : [{ heading: section.heading, text }];
  }

  const pieces: Piece[] = [];
  let current: string[] = [];
  const render = (extra: string[]) => (prefix + extra.join(' ')).trim();
  const flush = () => {
    if (current.length === 0) return;
    pieces.push({ heading: section.heading, text: render(current) });
    current = [];
  };

  const pushHard = (word: string) => {
    // Four characters per token, so a window of this many characters is one target chunk.
    // The cut moves back one unit when it would keep only the first half of a character.
    const width = CHUNK_TARGET_TOKENS * 4;
    const budget = Math.max(1, width - prefix.length);
    let i = 0;
    while (i < word.length) {
      let end = Math.min(word.length, i + budget);
      if (end < word.length && end > i) {
        const tail = word.charCodeAt(end - 1);
        if (tail >= 0xd800 && tail <= 0xdbff) end -= 1;
      }
      if (end <= i) end = Math.min(word.length, i + 2);
      pieces.push({ heading: section.heading, text: (prefix + word.slice(i, end)).trim() });
      i = end;
    }
  };

  for (const word of words) {
    if (estimateTokens(prefix + word) > CHUNK_TARGET_TOKENS) {
      flush();
      pushHard(word);
      continue;
    }
    const trial = render([...current, word]);
    if (current.length > 0 && estimateTokens(trial) > CHUNK_TARGET_TOKENS) flush();
    current.push(word);
  }
  flush();
  return pieces;
}

/**
 * Chunks `markdown` for `versionId`. Small sections share a chunk until the next one would pass
 * the target. A section that is already over the target is split first, and each piece keeps its heading.
 */
export function chunkDocument(versionId: string, markdown: string): TextChunk[] {
  const pieces = sectionsOf(markdown).flatMap(piecesOf);
  const packed: Piece[] = [];
  for (const piece of pieces) {
    const last = packed.at(-1);
    if (!last) {
      packed.push({ ...piece });
      continue;
    }
    const joined = `${last.text}\n\n${piece.text}`;
    if (estimateTokens(joined) <= CHUNK_TARGET_TOKENS) last.text = joined;
    else packed.push({ ...piece });
  }
  return packed.map((chunk, index) => ({
    id: `${versionId}:c${index}`,
    index,
    heading: chunk.heading,
    text: chunk.text,
    tokens: estimateTokens(chunk.text),
  }));
}
