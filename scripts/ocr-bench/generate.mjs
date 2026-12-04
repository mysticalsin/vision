/**
 * Deterministic synthetic pages for the recognition check.
 * Liberation Sans is drawn by ffmpeg. Noise uses a fixed seed.
 * Run: node scripts/ocr-bench/generate.mjs
 */
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDir = join(root, 'e2e', 'fixtures', 'ocr');
const font = '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf';

const CLEAN = 'The quick brown fox jumps over the log';
const COLUMNS = 'Alpha keeps the note proposal stays Bravo keeps the note second column stays';
const TABLE = 'Item | Qty Bolt | 12 Nut | 4';
const SMALL = 'The quick brown fox jumps';
const PAGES = 'Page one keeps the note Page two keeps the note';

function run(args) {
  const result = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr.toString() || 'ffmpeg failed');
  }
  return result.stdout;
}

function draw(file, { width, height, background, color, lines, size }) {
  const filters = lines.map((line) => {
    const y = line.y;
    const x = line.x;
    return `drawtext=fontfile=${font}:fontsize=${size}:fontcolor=${color}:text='${line.text}':x=${x}:y=${y}`;
  });
  const boxes = (lines[0] && lines[0].boxes ? lines.flatMap((line) => line.boxes ?? []) : []).map(
    (box) => `drawbox=${box}:c=black@1:t=3`,
  );
  const chain = [...boxes, ...filters].join(',');
  run([
    '-f',
    'lavfi',
    '-i',
    `color=c=${background}:s=${width}x${height}`,
    '-vf',
    chain,
    '-frames:v',
    '1',
    file,
  ]);
}

function rotate(source, dest, degrees) {
  const rad = `${degrees}*PI/180`;
  run(['-i', source, '-vf', `rotate=${rad}:c=white:ow=rotw(${rad}):oh=roth(${rad})`, dest]);
}

function rawSize(file) {
  const png = readFileSync(file);
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function readRgb(file) {
  const { width, height } = rawSize(file);
  const stdout = run(['-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  if (stdout.length !== width * height * 3) {
    throw new Error(`raw ${file} is ${stdout.length}, expected ${width * height * 3}`);
  }
  return { width, height, rgb: stdout };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function addNoise(source, dest) {
  const { width, height, rgb } = readRgb(source);
  const pixels = Buffer.from(rgb);
  const random = mulberry32(21);
  const count = Math.floor(width * height * 0.02);
  for (let index = 0; index < count; index += 1) {
    const pixel = Math.floor(random() * width * height) * 3;
    const value = random() < 0.5 ? 0 : 255;
    pixels[pixel] = value;
    pixels[pixel + 1] = value;
    pixels[pixel + 2] = value;
  }
  const result = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      `${width}x${height}`,
      '-i',
      'pipe:0',
      dest,
    ],
    { input: pixels, maxBuffer: 32 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(result.stderr?.toString() || 'noise encode failed');
}

function pdfBytes(pages) {
  const parts = [Buffer.from('%PDF-1.4\n')];
  let size = parts[0].length;
  const offsets = [];
  const add = (buf) => {
    parts.push(buf);
    size += buf.length;
  };
  const obj = (id, header, binary) => {
    offsets[id] = size;
    add(Buffer.from(`${id} 0 obj\n${header}`));
    if (binary) {
      add(binary);
      add(Buffer.from('\nendstream\nendobj\n'));
    } else add(Buffer.from('\nendobj\n'));
  };
  const imageIds = [];
  const contentIds = [];
  const pageIds = [];
  let next = 3;
  for (let index = 0; index < pages.length; index += 1) {
    imageIds.push(next);
    contentIds.push(next + 1);
    pageIds.push(next + 2);
    next += 3;
  }
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(
    2,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
  );
  pages.forEach((page, index) => {
    const imageId = imageIds[index];
    const contentId = contentIds[index];
    const pageId = pageIds[index];
    const compressed = deflateSync(page.rgb);
    const content = `q ${page.width} 0 0 ${page.height} 0 0 cm /Im Do Q\n`;
    obj(
      imageId,
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
      compressed,
    );
    obj(contentId, `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`);
    obj(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /XObject << /Im ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
  });
  const xrefAt = size;
  let xref = `xref\n0 ${next}\n0000000000 65535 f \n`;
  for (let id = 1; id < next; id += 1)
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  add(
    Buffer.from(`${xref}trailer\n<< /Size ${next} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`),
  );
  return Buffer.concat(parts);
}

mkdirSync(outDir, { recursive: true });

const clean = join(outDir, 'clean.png');
draw(clean, {
  width: 1280,
  height: 280,
  background: 'white',
  color: 'black',
  size: 52,
  lines: [
    { text: 'The quick brown fox', x: 48, y: 70 },
    { text: 'jumps over the log', x: 48, y: 150 },
  ],
});
rotate(clean, join(outDir, 'skewed.png'), 5);
draw(join(outDir, 'low-contrast.png'), {
  width: 1280,
  height: 280,
  background: '0xB4B4B4',
  color: '0xA4A4A4',
  size: 52,
  lines: [
    { text: 'The quick brown fox', x: 48, y: 70 },
    { text: 'jumps over the log', x: 48, y: 150 },
  ],
});
addNoise(clean, join(outDir, 'noisy.png'));
draw(join(outDir, 'columns.png'), {
  width: 1200,
  height: 420,
  background: 'white',
  color: 'black',
  size: 42,
  lines: [
    { text: 'Alpha keeps the note', x: 40, y: 60 },
    { text: 'pro-', x: 40, y: 130 },
    { text: 'posal stays', x: 40, y: 200 },
    { text: 'Bravo keeps the note', x: 680, y: 60 },
    { text: 'second column stays', x: 680, y: 130 },
  ],
});
draw(join(outDir, 'table.png'), {
  width: 640,
  height: 360,
  background: 'white',
  color: 'black',
  size: 36,
  lines: [
    {
      text: 'Item',
      x: 60,
      y: 90,
      boxes: [
        'x=20:y=20:w=600:h=2',
        'x=20:y=120:w=600:h=2',
        'x=20:y=220:w=600:h=2',
        'x=20:y=320:w=600:h=2',
        'x=20:y=20:w=2:h=300',
        'x=310:y=20:w=2:h=300',
        'x=618:y=20:w=2:h=300',
      ],
    },
    { text: 'Qty', x: 360, y: 90 },
    { text: 'Bolt', x: 60, y: 190 },
    { text: '12', x: 360, y: 190 },
    { text: 'Nut', x: 60, y: 290 },
    { text: '4', x: 360, y: 290 },
  ],
});
draw(join(outDir, 'small.png'), {
  width: 720,
  height: 80,
  background: 'white',
  color: 'black',
  size: 11,
  lines: [{ text: SMALL, x: 16, y: 34 }],
});
draw(join(outDir, 'page-1.png'), {
  width: 900,
  height: 160,
  background: 'white',
  color: 'black',
  size: 42,
  lines: [{ text: 'Page one keeps the note', x: 36, y: 60 }],
});
draw(join(outDir, 'page-2.png'), {
  width: 900,
  height: 160,
  background: 'white',
  color: 'black',
  size: 42,
  lines: [{ text: 'Page two keeps the note', x: 36, y: 60 }],
});

const page1 = readRgb(join(outDir, 'page-1.png'));
const page2 = readRgb(join(outDir, 'page-2.png'));
writeFileSync(join(outDir, 'pages.pdf'), pdfBytes([page1, page2]));

const manifest = {
  generator: 'scripts/ocr-bench/generate.mjs',
  font: 'Liberation Sans Regular',
  skewDegrees: 5,
  runs: 5,
  fixtures: [
    {
      name: 'clean',
      file: 'clean.png',
      mime: 'image/png',
      kind: 'clean',
      expect: 'hold',
      reference: CLEAN,
    },
    {
      name: 'skewed',
      file: 'skewed.png',
      mime: 'image/png',
      kind: 'degraded',
      expect: 'improve',
      reference: CLEAN,
    },
    {
      name: 'low-contrast',
      file: 'low-contrast.png',
      mime: 'image/png',
      kind: 'degraded',
      expect: 'hold',
      reference: CLEAN,
    },
    {
      name: 'noisy',
      file: 'noisy.png',
      mime: 'image/png',
      kind: 'degraded',
      expect: 'improve',
      reference: CLEAN,
    },
    {
      name: 'columns',
      file: 'columns.png',
      mime: 'image/png',
      kind: 'degraded',
      expect: 'improve',
      reference: COLUMNS,
    },
    {
      name: 'table',
      file: 'table.png',
      mime: 'image/png',
      kind: 'degraded',
      expect: 'improve',
      reference: TABLE,
    },
    {
      name: 'small',
      file: 'small.png',
      mime: 'image/png',
      kind: 'degraded',
      expect: 'improve',
      reference: SMALL,
    },
    {
      name: 'pages',
      file: 'pages.pdf',
      mime: 'application/pdf',
      kind: 'clean',
      expect: 'hold',
      reference: PAGES,
    },
  ],
};
writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${outDir}`);
