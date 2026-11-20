/**
 * PP-DocLayout-V3 boxes. The official graph emits 300 rows of
 * [label, score, x1, y1, x2, y2, order] in the 800×800 input.
 * draw_threshold 0.5 is the value in the official inference.yml.
 */

export const LAYOUT_SIDE = 800;
/** From PaddlePaddle/PP-DocLayoutV3_onnx inference.yml. */
export const LAYOUT_DRAW_THRESHOLD = 0.5;
/**
 * Table class only. Borderless tables on the benchmark score 0.358 to 0.496,
 * under the official 0.5 cutoff, and the box still covers the grid.
 * The highest table score on a non-table page is 0.079. This floor sits in that gap.
 */
export const LAYOUT_TABLE_DRAW_THRESHOLD = 0.3;

export const LAYOUT_LABELS = [
  'abstract',
  'algorithm',
  'aside_text',
  'chart',
  'content',
  'display_formula',
  'doc_title',
  'figure_title',
  'footer',
  'footer_image',
  'footnote',
  'formula_number',
  'header',
  'header_image',
  'image',
  'inline_formula',
  'number',
  'paragraph_title',
  'reference',
  'reference_content',
  'seal',
  'table',
  'text',
  'vertical_text',
  'vision_footnote',
] as const;

const SKIPPED = new Set(['image', 'header_image', 'footer_image', 'chart']);

export interface LayoutRegion {
  label: string;
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
  order: number;
  prompt: 'Text Recognition:' | 'Table Recognition:';
}

export interface LayoutBox {
  x: number;
  y: number;
  width: number;
  height: number;
  /** `body` hides stamp ink. `stamp` hides body ink. */
  keep?: 'body' | 'stamp';
}

/** A region plus the page-space rectangles to paint white before it is read. */
export interface ReadingRegion extends LayoutRegion {
  masks: LayoutBox[];
}

export function layoutPrompt(label: string): 'Text Recognition:' | 'Table Recognition:' | null {
  if (SKIPPED.has(label)) return null;
  return label === 'table' ? 'Table Recognition:' : 'Text Recognition:';
}

/** RGB or RGBA pixels, HWC, scaled by 1/255 into CHW for the 800×800 input. */
export function layoutTensor(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
  channels: number,
): Float32Array {
  const out = new Float32Array(3 * width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = (y * width + x) * channels;
      for (let channel = 0; channel < 3; channel += 1) {
        out[channel * width * height + y * width + x] = (pixels[pixel + channel] ?? 0) / 255;
      }
    }
  }
  return out;
}

/** Maps rows above the official threshold back onto the original page. */
export function layoutRegions(
  rows: ArrayLike<number>,
  pageWidth: number,
  pageHeight: number,
): LayoutRegion[] {
  const regions: LayoutRegion[] = [];
  for (let index = 0; index + 6 < rows.length; index += 7) {
    const score = rows[index + 1] ?? 0;
    const label = LAYOUT_LABELS[rows[index] ?? -1] ?? 'text';
    const threshold = label === 'table' ? LAYOUT_TABLE_DRAW_THRESHOLD : LAYOUT_DRAW_THRESHOLD;
    if (score < threshold) continue;
    const prompt = layoutPrompt(label);
    if (!prompt) continue;
    const x1 = ((rows[index + 2] ?? 0) / LAYOUT_SIDE) * pageWidth;
    const y1 = ((rows[index + 3] ?? 0) / LAYOUT_SIDE) * pageHeight;
    const x2 = ((rows[index + 4] ?? 0) / LAYOUT_SIDE) * pageWidth;
    const y2 = ((rows[index + 5] ?? 0) / LAYOUT_SIDE) * pageHeight;
    const width = Math.max(1, x2 - x1);
    const height = Math.max(1, y2 - y1);
    regions.push({
      label,
      score,
      x: x1,
      y: y1,
      width,
      height,
      order: rows[index + 6] ?? index,
      prompt,
    });
  }
  regions.sort((a, b) => a.order - b.order || a.y - b.y || a.x - b.x);
  return regions;
}

function boxIntersection(a: LayoutBox, b: LayoutBox): LayoutBox | null {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 - x1 < 1 || y2 - y1 < 1) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function coversHalfTheSmaller(a: LayoutBox, b: LayoutBox): boolean {
  const hit = boxIntersection(a, b);
  if (!hit) return false;
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  return smaller > 0 && (hit.width * hit.height) / smaller >= 0.5;
}

/** Drops the lower-scoring table when two table boxes cover the same grid. */
function oneTablePerGrid(regions: readonly LayoutRegion[]): LayoutRegion[] {
  const dropped = new Set<LayoutRegion>();
  const tables = regions.filter((region) => region.label === 'table');
  for (const table of tables) {
    for (const other of tables) {
      if (table === other || dropped.has(table) || dropped.has(other)) continue;
      if (!coversHalfTheSmaller(table, other)) continue;
      const loser =
        table.score === other.score
          ? table.width * table.height >= other.width * other.height
            ? table
            : other
          : table.score < other.score
            ? table
            : other;
      dropped.add(loser);
    }
  }
  return regions.filter((region) => !dropped.has(region));
}

function overlapMasks(
  region: LayoutBox,
  others: readonly LayoutBox[],
  keep: 'body' | 'stamp',
): LayoutBox[] {
  return others.flatMap((other) => {
    const hit = boxIntersection(region, other);
    return hit ? [{ ...hit, keep }] : [];
  });
}

/**
 * Where a text box overlaps a seal, the text read hides red stamp ink and the
 * seal read hides body ink. Each is read once. The seal box is not clipped.
 * Two table boxes on the same grid are reduced to the higher score.
 */
export function readingRegions(regions: readonly LayoutRegion[]): ReadingRegion[] {
  const kept = oneTablePerGrid(regions);
  const seals = kept.filter((region) => region.label === 'seal');
  const covered = kept.filter((region) => region.label !== 'seal');
  return kept.map((region) => ({
    ...region,
    masks:
      region.label === 'seal'
        ? overlapMasks(region, covered, 'stamp')
        : overlapMasks(region, seals, 'body'),
  }));
}

function isStampInk(red: number, green: number, blue: number): boolean {
  return red >= 90 && red >= green + 25 && red >= blue + 25;
}

/**
 * Inside a mask, paints body ink white and leaves red stamp ink and paper.
 * Coordinates are page space; origin is the crop's top left.
 */
export function blankMasks(
  pixels: { [index: number]: number; length: number },
  width: number,
  height: number,
  channels: number,
  masks: readonly LayoutBox[],
  originX = 0,
  originY = 0,
): void {
  for (const mask of masks) {
    const x0 = Math.max(0, Math.floor(mask.x - originX));
    const y0 = Math.max(0, Math.floor(mask.y - originY));
    const x1 = Math.min(width, Math.ceil(mask.x + mask.width - originX));
    const y1 = Math.min(height, Math.ceil(mask.y + mask.height - originY));
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const pixel = (y * width + x) * channels;
        const red = pixels[pixel] ?? 0;
        const green = channels > 1 ? (pixels[pixel + 1] ?? 0) : red;
        const blue = channels > 2 ? (pixels[pixel + 2] ?? 0) : red;
        const stamp = isStampInk(red, green, blue);
        const keep = mask.keep ?? 'stamp';
        const hide = keep === 'body' ? stamp : !stamp && (red + green + blue) / 3 < 245;
        if (!hide) continue;
        const painted = Math.min(channels, 3);
        for (let channel = 0; channel < painted; channel += 1) {
          pixels[pixel + channel] = 255;
        }
      }
    }
  }
}
