/**
 * Scores a transcript against invented page truth.
 * The threshold constants are proposed, owner to confirm. They are not tuned to a run.
 */

/** proposed, owner to confirm. GLM overall CER / Tesseract overall CER. */
export const GLM_CER_MAX_RATIO_OF_TESSERACT = 0.5;
/** proposed, owner to confirm. 0.5 percentage points of character error rate. */
export const GLM_CER_MAX_LANGUAGE_DEFICIT = 0.005;
/** proposed, owner to confirm. */
export const GLM_TABLE_TEDS_MIN = 0.85;
/** proposed, owner to confirm. GLM TEDS minus Tesseract TEDS. */
export const GLM_TABLE_TEDS_MARGIN = 0.2;
/** proposed, owner to confirm. */
export const GLM_HALLUCINATED_CHAR_RATE_MAX = 0.01;
/** proposed, owner to confirm. */
export const GLM_REPEAT_LOOPS_MAX = 0;
/** proposed, owner to confirm. Identical transcripts required. */
export const IDENTICAL_RUNS = 50;

export const BENCHMARK_CATEGORIES = [
  'clean',
  'poor',
  'columns',
  'table-simple',
  'table-merged',
  'table-borderless',
  'stamp',
  'handwriting',
] as const;
export type BenchmarkCategory = (typeof BENCHMARK_CATEGORIES)[number];

export const BENCHMARK_LANGUAGES = ['pt-BR', 'en', 'fr', 'es', 'de', 'zh'] as const;
export type BenchmarkLanguage = (typeof BENCHMARK_LANGUAGES)[number];

export interface CellMerge {
  row: number;
  col: number;
  rowspan: number;
  colspan: number;
}

export interface BenchmarkTable {
  rows: string[][];
  merges: CellMerge[];
}

export interface PageTruth {
  id: string;
  category: BenchmarkCategory;
  language: BenchmarkLanguage;
  text: string;
  table: BenchmarkTable | null;
  stamp: string | null;
}

export interface PageRead {
  id: string;
  text: string;
  tableHtml: string | null;
  seconds: number;
}

export interface GroupScore {
  name: string;
  pages: number;
  characterErrorRate: number;
  secondsPerPage: number;
}

export interface EngineReport {
  pages: number;
  characterErrorRate: number;
  byCategory: GroupScore[];
  byLanguage: GroupScore[];
  /** Mean of per-page TEDS. Null when the corpus has no table pages. */
  tableTeds: number | null;
  /** Matched cells over ground-truth cells. Null when the corpus has no table pages. */
  exactCellMatch: number | null;
  /** Stamps found over stamp pages. Null when the corpus has no stamp. */
  stampRecall: number | null;
  /**
   * Table pages only. HTML is reduced to cell text in the same order the ground truth
   * serializes cells, then scored with {@link characterErrorRate}. Not a gate.
   */
  tablePlainTextCharacterErrorRate: number | null;
  /**
   * Overall character error rate where table pages use the plain cell text and other
   * pages use the raw transcript. Not a gate. The gate stays {@link EngineReport.characterErrorRate}.
   */
  informationalOverallCharacterErrorRate: number;
  /** Mean TEDS inside each table category. Not a gate. The gate stays the single mean. */
  tableTedsByCategory: { name: string; pages: number; tableTeds: number }[];
  hallucinatedCharacterRate: number;
  repeatLoops: number;
  secondsPerPage: number;
}

export interface ThresholdVerdict {
  pass: boolean;
  reasons: string[];
}

interface TNode {
  label: string;
  children: TNode[];
}

interface PlacedCell {
  row: number;
  col: number;
  rowspan: number;
  colspan: number;
  text: string;
}

interface Alignment {
  distance: number;
  insertions: number;
  refLength: number;
  hypLength: number;
}

/** NFC, then one space for each whitespace run, then trim. */
export function collapseOcrText(input: string): string {
  return input.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

function points(input: string): string[] {
  return [...collapseOcrText(input)];
}

function alignmentOf(reference: string, hypothesis: string): Alignment {
  const ref = points(reference);
  const hyp = points(hypothesis);
  const rows = ref.length + 1;
  const cols = hyp.length + 1;
  const dist: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0));
  for (let i = 1; i < rows; i += 1) dist[i]![0] = i;
  for (let j = 1; j < cols; j += 1) dist[0]![j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const sub = (dist[i - 1]![j - 1] ?? 0) + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      dist[i]![j] = Math.min(sub, (dist[i - 1]![j] ?? 0) + 1, (dist[i]![j - 1] ?? 0) + 1);
    }
  }
  let i = ref.length;
  let j = hyp.length;
  let insertions = 0;
  while (i > 0 || j > 0) {
    if (
      i > 0 &&
      j > 0 &&
      (dist[i]![j] ?? 0) === (dist[i - 1]![j - 1] ?? 0) &&
      ref[i - 1] === hyp[j - 1]
    ) {
      i -= 1;
      j -= 1;
    } else if (i > 0 && j > 0 && (dist[i]![j] ?? 0) === (dist[i - 1]![j - 1] ?? 0) + 1) {
      i -= 1;
      j -= 1;
    } else if (j > 0 && (dist[i]![j] ?? 0) === (dist[i]![j - 1] ?? 0) + 1) {
      insertions += 1;
      j -= 1;
    } else {
      i -= 1;
    }
  }
  return {
    distance: dist[ref.length]![hyp.length] ?? 0,
    insertions,
    refLength: ref.length,
    hypLength: hyp.length,
  };
}

/** Levenshtein over the collapsed strings, divided by the reference length. */
export function characterErrorRate(reference: string, hypothesis: string): number {
  const aligned = alignmentOf(reference, hypothesis);
  if (aligned.refLength === 0) return aligned.hypLength === 0 ? 0 : 1;
  return aligned.distance / aligned.refLength;
}

/**
 * Inserted hypothesis characters over the hypothesis length.
 * An empty hypothesis has rate 0: there is no character to call invented.
 */
export function hallucinatedCharacterRate(reference: string, hypothesis: string): number {
  const aligned = alignmentOf(reference, hypothesis);
  if (aligned.hypLength === 0) return 0;
  return aligned.insertions / aligned.hypLength;
}

/**
 * One count per maximal run. The unit is at least 4 characters, repeated at least
 * 3 times back to back, and the run covers at least 12 characters.
 */
export function repeatLoopCount(text: string): number {
  const value = collapseOcrText(text);
  let count = 0;
  let index = 0;
  while (index < value.length) {
    const room = value.length - index;
    const maxPeriod = Math.floor(room / 3);
    let span = 0;
    for (let period = 4; period <= maxPeriod; period += 1) {
      const first = value[index];
      if (first !== value[index + period] || first !== value[index + 2 * period]) continue;
      const unit = value.slice(index, index + period);
      let reps = 1;
      while (value.startsWith(unit, index + reps * period)) reps += 1;
      if (reps >= 3 && period * reps >= 12) {
        span = period * reps;
        break;
      }
    }
    if (span > 0) {
      count += 1;
      index += span;
    } else {
      index += 1;
    }
  }
  return count;
}

/** 1 when the collapsed stamp sits in the text. Null when the page has no stamp. */
export function stampRecall(stamp: string | null, text: string): number | null {
  if (stamp === null) return null;
  const needle = collapseOcrText(stamp);
  if (needle === '') return null;
  return collapseOcrText(text).includes(needle) ? 1 : 0;
}

function cellLabel(text: string, rowspan: number, colspan: number): string {
  const body = collapseOcrText(text);
  if (rowspan === 1 && colspan === 1) return `td:${body}`;
  return `td:${rowspan}x${colspan}:${body}`;
}

export function cellsOf(table: BenchmarkTable): PlacedCell[] {
  const occupied = new Set<string>();
  const mergeAt = new Map<string, CellMerge>();
  for (const merge of table.merges) mergeAt.set(`${merge.row},${merge.col}`, merge);
  const placed: PlacedCell[] = [];
  for (let row = 0; row < table.rows.length; row += 1) {
    let col = 0;
    for (const text of table.rows[row] ?? []) {
      while (occupied.has(`${row},${col}`)) col += 1;
      const merge = mergeAt.get(`${row},${col}`) ?? { row, col, rowspan: 1, colspan: 1 };
      placed.push({
        row,
        col,
        rowspan: merge.rowspan,
        colspan: merge.colspan,
        text,
      });
      for (let r = 0; r < merge.rowspan; r += 1) {
        for (let c = 0; c < merge.colspan; c += 1) occupied.add(`${row + r},${col + c}`);
      }
      col += merge.colspan;
    }
  }
  return placed;
}

function tableTree(cells: readonly PlacedCell[]): TNode {
  const rows = new Map<number, PlacedCell[]>();
  for (const cell of cells) {
    const list = rows.get(cell.row) ?? [];
    list.push(cell);
    rows.set(cell.row, list);
  }
  const rowNodes = [...rows.keys()]
    .sort((a, b) => a - b)
    .map((row) => ({
      label: 'tr',
      children: (rows.get(row) ?? [])
        .sort((a, b) => a.col - b.col)
        .map((cell) => ({
          label: cellLabel(cell.text, cell.rowspan, cell.colspan),
          children: [],
        })),
    }));
  return { label: 'table', children: rowNodes };
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function attribute(tag: string, name: string): number {
  const match = new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, 'i').exec(tag);
  const parsed = match ? Number(match[1]) : 1;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

/**
 * Cell text in document order, one cell a line, with any text that sat before the table.
 * Tags are not kept. A hypothesis with no table is returned unchanged.
 */
export function tableMarkupToPlain(hypothesis: string): string {
  const start = hypothesis.toLowerCase().indexOf('<table');
  if (start < 0) return hypothesis;
  const lead = hypothesis
    .slice(0, start)
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const cells = parseTableHtml(hypothesis.slice(start)) ?? [];
  return [...lead, ...cells.map((cell) => cell.text.trim())].join('\n');
}

/** Reads the first HTML table. Returns null when there is no table. */
export function parseTableHtml(html: string): PlacedCell[] | null {
  const start = html.toLowerCase().indexOf('<table');
  if (start < 0) return null;
  const slice = html.slice(start);
  const tokens = slice.matchAll(/<\/?([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g);
  let row = -1;
  let col = 0;
  const occupied = new Set<string>();
  const cells: PlacedCell[] = [];
  let open: { row: number; col: number; rowspan: number; colspan: number; text: string } | null =
    null;
  const skipCol = () => {
    while (occupied.has(`${row},${col}`)) col += 1;
  };
  for (const token of tokens) {
    const name = token[1]?.toLowerCase();
    const attrs = token[2] ?? '';
    const raw = token[3];
    const closing = token[0].startsWith('</');
    if (raw !== undefined) {
      if (open) open.text += decodeEntities(raw);
      continue;
    }
    if (!name) continue;
    if (name === 'table' && closing) break;
    if (name === 'tr' && !closing) {
      row += 1;
      col = 0;
      continue;
    }
    if ((name === 'td' || name === 'th') && !closing) {
      skipCol();
      const rowspan = attribute(attrs, 'rowspan');
      const colspan = attribute(attrs, 'colspan');
      open = { row, col, rowspan, colspan, text: '' };
      continue;
    }
    if ((name === 'td' || name === 'th') && closing && open) {
      cells.push({ ...open, text: open.text });
      for (let r = 0; r < open.rowspan; r += 1) {
        for (let c = 0; c < open.colspan; c += 1) occupied.add(`${open.row + r},${open.col + c}`);
      }
      col += open.colspan;
      open = null;
    }
  }
  return cells;
}

interface ZNode {
  label: string;
  leftmost: number;
}

function prepareTree(root: TNode): { nodes: ZNode[]; keyroots: number[] } {
  const nodes: ZNode[] = [{ label: '', leftmost: 0 }];
  const walk = (node: TNode): number => {
    const childIndexes = node.children.map((child) => walk(child));
    const index = nodes.length;
    const first = childIndexes[0];
    const leftmost = first === undefined ? index : (nodes[first]?.leftmost ?? index);
    nodes.push({ label: node.label, leftmost });
    return index;
  };
  walk(root);
  const seen = new Set<number>();
  const keyroots: number[] = [];
  for (let index = nodes.length - 1; index >= 1; index -= 1) {
    const leftmost = nodes[index]?.leftmost ?? index;
    if (!seen.has(leftmost)) {
      seen.add(leftmost);
      keyroots.push(index);
    }
  }
  keyroots.reverse();
  return { nodes, keyroots };
}

/** Unit-cost ordered tree-edit distance (Zhang and Shasha). */
export function treeEditDistance(left: TNode, right: TNode): number {
  const a = prepareTree(left);
  const b = prepareTree(right);
  const td: number[][] = Array.from({ length: a.nodes.length }, () =>
    Array(b.nodes.length).fill(0),
  );
  for (const i of a.keyroots) {
    for (const j of b.keyroots) {
      const leftMostI = a.nodes[i]?.leftmost ?? 1;
      const leftMostJ = b.nodes[j]?.leftmost ?? 1;
      const fd: number[][] = Array.from({ length: i + 1 }, () => Array(j + 1).fill(0));
      const at = (row: number, col: number) => fd[row]?.[col] ?? 0;
      for (let di = leftMostI; di <= i; di += 1)
        fd[di]![leftMostJ - 1] = at(di - 1, leftMostJ - 1) + 1;
      for (let dj = leftMostJ; dj <= j; dj += 1)
        fd[leftMostI - 1]![dj] = at(leftMostI - 1, dj - 1) + 1;
      for (let di = leftMostI; di <= i; di += 1) {
        for (let dj = leftMostJ; dj <= j; dj += 1) {
          const nodeA = a.nodes[di];
          const nodeB = b.nodes[dj];
          if (!nodeA || !nodeB) continue;
          const relabel = nodeA.label === nodeB.label ? 0 : 1;
          if (nodeA.leftmost === leftMostI && nodeB.leftmost === leftMostJ) {
            fd[di]![dj] = Math.min(
              at(di - 1, dj) + 1,
              at(di, dj - 1) + 1,
              at(di - 1, dj - 1) + relabel,
            );
            td[di]![dj] = at(di, dj);
          } else {
            fd[di]![dj] = Math.min(
              at(di - 1, dj) + 1,
              at(di, dj - 1) + 1,
              at(nodeA.leftmost - 1, nodeB.leftmost - 1) + (td[di]?.[dj] ?? 0),
            );
          }
        }
      }
    }
  }
  return td[a.nodes.length - 1]?.[b.nodes.length - 1] ?? 0;
}

function nodeCount(node: TNode): number {
  return 1 + node.children.reduce((sum, child) => sum + nodeCount(child), 0);
}

function hypothesisTree(html: string | null, text: string): TNode {
  const cells = html ? parseTableHtml(html) : null;
  if (cells && cells.length > 0) return tableTree(cells);
  return { label: `text:${collapseOcrText(text)}`, children: [] };
}

/** 1 minus the edit distance over the larger tree. Identical tables score 1. */
export function tableTeds(table: BenchmarkTable, html: string | null, text = ''): number {
  const truth = tableTree(cellsOf(table));
  const guess = hypothesisTree(html, text);
  const distance = treeEditDistance(truth, guess);
  const scale = Math.max(nodeCount(truth), nodeCount(guess));
  if (scale === 0) return 1;
  return 1 - distance / scale;
}

/** Share of ground-truth cells that equal the parsed hypothesis at the same place. */
export function exactCellMatch(table: BenchmarkTable, html: string | null): number {
  const truth = cellsOf(table);
  if (truth.length === 0) return 1;
  const guess = html ? parseTableHtml(html) : null;
  if (!guess) return 0;
  const key = (cell: PlacedCell) =>
    `${cell.row},${cell.col},${cell.rowspan},${cell.colspan},${collapseOcrText(cell.text)}`;
  const found = new Set(guess.map(key));
  const hits = truth.filter((cell) => found.has(key(cell))).length;
  return hits / truth.length;
}

function group(
  name: string,
  pages: readonly { distance: number; refLength: number; seconds: number }[],
): GroupScore {
  const refLength = pages.reduce((sum, page) => sum + page.refLength, 0);
  const distance = pages.reduce((sum, page) => sum + page.distance, 0);
  const seconds = pages.reduce((sum, page) => sum + page.seconds, 0);
  return {
    name,
    pages: pages.length,
    characterErrorRate: refLength === 0 ? 0 : distance / refLength,
    secondsPerPage: pages.length === 0 ? 0 : seconds / pages.length,
  };
}

/** Micro-averaged rates for one engine on one corpus. */
export function scorePages(truth: readonly PageTruth[], reads: readonly PageRead[]): EngineReport {
  const byId = new Map(reads.map((read) => [read.id, read]));
  const rows: {
    truth: PageTruth;
    read: PageRead;
    distance: number;
    refLength: number;
    insertions: number;
    hypLength: number;
  }[] = [];
  for (const page of truth) {
    const read = byId.get(page.id) ?? { id: page.id, text: '', tableHtml: null, seconds: 0 };
    const aligned = alignmentOf(page.text, read.text);
    rows.push({ truth: page, read, ...aligned });
  }
  const refLength = rows.reduce((sum, row) => sum + row.refLength, 0);
  const distance = rows.reduce((sum, row) => sum + row.distance, 0);
  let infoDistance = 0;
  let infoRef = 0;
  for (const row of rows) {
    if (row.truth.table === null) {
      infoDistance += row.distance;
      infoRef += row.refLength;
      continue;
    }
    const plain = alignmentOf(
      row.truth.text,
      tableMarkupToPlain(row.read.tableHtml ?? row.read.text),
    );
    infoDistance += plain.distance;
    infoRef += plain.refLength;
  }
  const insertions = rows.reduce((sum, row) => sum + row.insertions, 0);
  const hypLength = rows.reduce((sum, row) => sum + row.hypLength, 0);
  const seconds = rows.reduce((sum, row) => sum + row.read.seconds, 0);
  const tables = rows.filter((row) => row.truth.table !== null);
  const stamps = rows.filter((row) => row.truth.stamp !== null);
  let matchedCells = 0;
  let truthCells = 0;
  const tedsValues: number[] = [];
  const tedsByCategory = new Map<string, number[]>();
  let plainDistance = 0;
  let plainRef = 0;
  for (const row of tables) {
    const table = row.truth.table;
    if (!table) continue;
    const teds = tableTeds(table, row.read.tableHtml, row.read.text);
    tedsValues.push(teds);
    const bucket = tedsByCategory.get(row.truth.category) ?? [];
    bucket.push(teds);
    tedsByCategory.set(row.truth.category, bucket);
    const plain = alignmentOf(
      row.truth.text,
      tableMarkupToPlain(row.read.tableHtml ?? row.read.text),
    );
    plainDistance += plain.distance;
    plainRef += plain.refLength;
    const cells = cellsOf(table);
    truthCells += cells.length;
    matchedCells += exactCellMatch(table, row.read.tableHtml) * cells.length;
  }
  let stampsFound = 0;
  for (const row of stamps) {
    const recall = stampRecall(row.truth.stamp, row.read.text);
    if (recall === 1) stampsFound += 1;
  }
  return {
    pages: rows.length,
    characterErrorRate: refLength === 0 ? 0 : distance / refLength,
    byCategory: BENCHMARK_CATEGORIES.map((category) =>
      group(
        category,
        rows
          .filter((row) => row.truth.category === category)
          .map((row) => ({
            distance: row.distance,
            refLength: row.refLength,
            seconds: row.read.seconds,
          })),
      ),
    ).filter((entry) => entry.pages > 0),
    byLanguage: BENCHMARK_LANGUAGES.map((language) =>
      group(
        language,
        rows
          .filter((row) => row.truth.language === language)
          .map((row) => ({
            distance: row.distance,
            refLength: row.refLength,
            seconds: row.read.seconds,
          })),
      ),
    ).filter((entry) => entry.pages > 0),
    tableTeds:
      tedsValues.length === 0
        ? null
        : tedsValues.reduce((sum, value) => sum + value, 0) / tedsValues.length,
    exactCellMatch: truthCells === 0 ? null : matchedCells / truthCells,
    stampRecall: stamps.length === 0 ? null : stampsFound / stamps.length,
    tablePlainTextCharacterErrorRate: plainRef === 0 ? null : plainDistance / plainRef,
    informationalOverallCharacterErrorRate: infoRef === 0 ? 0 : infoDistance / infoRef,
    tableTedsByCategory: [...tedsByCategory.entries()].map(([name, values]) => ({
      name,
      pages: values.length,
      tableTeds: values.reduce((sum, value) => sum + value, 0) / values.length,
    })),
    hallucinatedCharacterRate: hypLength === 0 ? 0 : insertions / hypLength,
    repeatLoops: rows.reduce((sum, row) => sum + repeatLoopCount(row.read.text), 0),
    secondsPerPage: rows.length === 0 ? 0 : seconds / rows.length,
  };
}

function rate(report: EngineReport, language: string): number | null {
  return report.byLanguage.find((entry) => entry.name === language)?.characterErrorRate ?? null;
}

/**
 * Compares a GLM report with the Tesseract baseline.
 * `identical` is true only when IDENTICAL_RUNS transcripts matched.
 */
export function evaluateThresholds(
  tesseract: EngineReport,
  glm: EngineReport,
  identical: boolean,
): ThresholdVerdict {
  const reasons: string[] = [];
  const cerLimit = GLM_CER_MAX_RATIO_OF_TESSERACT * tesseract.characterErrorRate;
  if (!(glm.characterErrorRate <= cerLimit)) {
    reasons.push(
      `character error rate ${glm.characterErrorRate} is above ${cerLimit} (0.5 times Tesseract ${tesseract.characterErrorRate})`,
    );
  }
  for (const language of BENCHMARK_LANGUAGES) {
    const base = rate(tesseract, language);
    const next = rate(glm, language);
    if (base === null && next === null) continue;
    if (base === null || next === null || next - base > GLM_CER_MAX_LANGUAGE_DEFICIT) {
      reasons.push(
        `language ${language} character error rate ${next ?? 'missing'} is more than 0.5 points above Tesseract ${base ?? 'missing'}`,
      );
    }
  }
  if (tesseract.tableTeds !== null || glm.tableTeds !== null) {
    const glmTeds = glm.tableTeds ?? 0;
    const baseTeds = tesseract.tableTeds ?? 0;
    if (glmTeds < GLM_TABLE_TEDS_MIN) {
      reasons.push(`table TEDS ${glmTeds} is below ${GLM_TABLE_TEDS_MIN}`);
    }
    if (glmTeds < baseTeds + GLM_TABLE_TEDS_MARGIN) {
      reasons.push(`table TEDS ${glmTeds} is less than 0.2 above Tesseract ${baseTeds}`);
    }
  }
  if (glm.hallucinatedCharacterRate > GLM_HALLUCINATED_CHAR_RATE_MAX) {
    reasons.push(
      `hallucinated-character rate ${glm.hallucinatedCharacterRate} is above ${GLM_HALLUCINATED_CHAR_RATE_MAX}`,
    );
  }
  if (glm.repeatLoops > GLM_REPEAT_LOOPS_MAX) {
    reasons.push(`repeat loops ${glm.repeatLoops} are above ${GLM_REPEAT_LOOPS_MAX}`);
  }
  if (!identical) reasons.push(`output was not identical across ${IDENTICAL_RUNS} runs`);
  return { pass: reasons.length === 0, reasons };
}
