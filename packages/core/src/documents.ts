import { safeFilename, titleFromFilename } from './storage-keys.js';
import { UPLOAD_PART_SIZE } from './schemas/upload.js';
import type { ByteRange } from './ports.js';

/** Largest shared file (3 GiB). Exactly 384 parts of {@link UPLOAD_PART_SIZE}. */
export const MAX_DOCUMENT_BYTES = 3 * 1024 ** 3;

/** Maximum number of files bundled onto a single document share link. */
export const MAX_DOCUMENT_BUNDLE_FILES = 50;

/** Preview byte caps per format. Larger files stay download-only. */
export const PDF_PREVIEW_MAX_BYTES = 32 * 1024 * 1024;
export const IMAGE_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;
export const VIDEO_PREVIEW_MAX_BYTES = 64 * 1024 * 1024;
export const AUDIO_PREVIEW_MAX_BYTES = 32 * 1024 * 1024;
export const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;

/** Number of leading bytes read from R2 to verify real file magic bytes. */
export const DOCUMENT_MAGIC_BYTES = 64;

/**
 * Known extensions mapped to a safe canonical Content-Type.
 * Active web formats (HTML, SVG, JS, XML) and executables are NEVER given an inline browser-executable
 * MIME type: they are stored and served as `application/octet-stream` (or their non-rendered binary type)
 * with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
 */
export const DOCUMENT_EXTENSIONS = {
  // Documents & Office
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  docm: 'application/vnd.ms-word.document.macroenabled.12',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pptm: 'application/vnd.ms-powerpoint.presentation.macroenabled.12',
  pps: 'application/vnd.ms-powerpoint',
  ppsx: 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroenabled.12',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  key: 'application/vnd.apple.keynote',
  pages: 'application/vnd.apple.pages',
  numbers: 'application/vnd.apple.numbers',
  epub: 'application/epub+zip',

  // Plain text & structured data
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  yaml: 'text/plain',
  yml: 'text/plain',
  toml: 'text/plain',
  ini: 'text/plain',
  log: 'text/plain',

  // Passive raster images (never SVG)
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  bmp: 'image/bmp',
  ico: 'image/x-icon',

  // Audio & video
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',

  // Archives
  zip: 'application/zip',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  bz2: 'application/x-bzip2',
  xz: 'application/x-xz',
  zst: 'application/zstd',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',

  // Installers, disk images & packages (always download-only)
  dmg: 'application/x-apple-diskimage',
  pkg: 'application/octet-stream',
  mpkg: 'application/octet-stream',
  exe: 'application/octet-stream',
  msi: 'application/octet-stream',
  msix: 'application/octet-stream',
  appx: 'application/octet-stream',
  appimage: 'application/octet-stream',
  deb: 'application/vnd.debian.binary-package',
  rpm: 'application/x-rpm',
  apk: 'application/vnd.android.package-archive',
  ipa: 'application/octet-stream',
  iso: 'application/x-iso9660-image',
  img: 'application/octet-stream',
  cab: 'application/vnd.ms-cab-compressed',
} as const;

export type DocumentExtension = keyof typeof DOCUMENT_EXTENSIONS;

export type DocumentFileCategory =
  'document' | 'image' | 'video' | 'audio' | 'archive' | 'installer' | 'code' | 'file';

export type DocumentPreviewKind = 'pdf' | 'image' | 'video' | 'audio' | 'text' | 'none';

export type DocumentSafetyLevel = 'safe' | 'caution' | 'executable';

export interface DocumentSafety {
  level: DocumentSafetyLevel;
  /** Short badge label shown directly on the file card. */
  label: string;
  /** Concise single-line explanation of why this status applies. */
  detail: string;
  /** True when the stored file's leading magic bytes were inspected. */
  verified: boolean;
  /** True when magic bytes or double-extension indicate a disguised or mismatched file. */
  mismatch: boolean;
}

export interface DocumentFileMeta {
  extension: string;
  label: string;
  category: DocumentFileCategory;
}

export interface ResolvedDocumentType {
  extension: string;
  contentType: string;
}

/** Active web MIME types that must never be accepted when paired with a non-web extension. */
const ACTIVE_WEB_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'application/javascript',
  'text/javascript',
]);

const ACTIVE_WEB_EXTENSIONS = new Set([
  'html',
  'htm',
  'xhtml',
  'mhtml',
  'svg',
  'svgz',
  'xml',
  'js',
  'mjs',
  'cjs',
]);

const EXECUTABLE_EXTENSIONS = new Set([
  'dmg',
  'pkg',
  'mpkg',
  'exe',
  'msi',
  'msp',
  'msix',
  'appx',
  'appimage',
  'deb',
  'rpm',
  'apk',
  'ipa',
  'iso',
  'img',
  'cab',
  'app',
  'sh',
  'bash',
  'zsh',
  'bat',
  'cmd',
  'ps1',
  'vbs',
  'vbe',
  'jse',
  'wsf',
  'wsh',
  'scr',
  'com',
  'pif',
  'cpl',
  'dll',
  'so',
  'dylib',
  'jar',
  'war',
  'ear',
  'lnk',
  'reg',
  'hta',
  'command',
  'workflow',
  'action',
  'js',
  'mjs',
  'cjs',
  'py',
  'rb',
  'pl',
]);

const ARCHIVE_EXTENSIONS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar']);

const MACRO_OFFICE_EXTENSIONS = new Set([
  'doc',
  'xls',
  'ppt',
  'pps',
  'docm',
  'xlsm',
  'pptm',
  'dotm',
]);

const SAFE_PASSIVE_EXTENSIONS = new Set([
  'pdf',
  'docx',
  'pptx',
  'ppsx',
  'xlsx',
  'rtf',
  'odt',
  'ods',
  'odp',
  'key',
  'pages',
  'numbers',
  'epub',
  'txt',
  'md',
  'csv',
  'tsv',
  'json',
  'yaml',
  'yml',
  'toml',
  'ini',
  'log',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'tif',
  'tiff',
  'bmp',
  'ico',
  'mp4',
  'm4v',
  'webm',
  'mov',
  'mkv',
  'mp3',
  'wav',
  'ogg',
  'm4a',
  'flac',
  'woff',
  'woff2',
  'ttf',
  'otf',
]);

const INLINE_SAFE_CONTENT_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'audio/mp4',
]);

const TEXT_PREVIEW_CONTENT_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/tab-separated-values',
  'application/json',
]);

const IMAGE_PREVIEW_CONTENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]);

const VIDEO_PREVIEW_CONTENT_TYPES = new Set(['video/mp4', 'video/webm']);

const AUDIO_PREVIEW_CONTENT_TYPES = new Set(['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/mp4']);

const EXTENSION_LABELS: Readonly<Record<string, string>> = {
  pdf: 'PDF Document',
  doc: 'Word Document',
  docx: 'Word Document',
  docm: 'Word Macro Document',
  ppt: 'PowerPoint Presentation',
  pptx: 'PowerPoint Presentation',
  pptm: 'PowerPoint Macro Presentation',
  pps: 'PowerPoint Slideshow',
  ppsx: 'PowerPoint Slideshow',
  xls: 'Excel Spreadsheet',
  xlsx: 'Excel Spreadsheet',
  xlsm: 'Excel Macro Workbook',
  rtf: 'Rich Text Document',
  odt: 'OpenDocument Text',
  ods: 'OpenDocument Spreadsheet',
  odp: 'OpenDocument Presentation',
  key: 'Keynote Presentation',
  pages: 'Pages Document',
  numbers: 'Numbers Spreadsheet',
  epub: 'EPUB Book',
  txt: 'Plain Text',
  md: 'Markdown',
  csv: 'CSV Table',
  tsv: 'TSV Table',
  json: 'JSON Data',
  yaml: 'YAML File',
  yml: 'YAML File',
  toml: 'TOML Config',
  ini: 'Config File',
  log: 'Log File',
  png: 'PNG Image',
  jpg: 'JPEG Image',
  jpeg: 'JPEG Image',
  gif: 'GIF Image',
  webp: 'WebP Image',
  avif: 'AVIF Image',
  tif: 'TIFF Image',
  tiff: 'TIFF Image',
  bmp: 'Bitmap Image',
  ico: 'Icon Image',
  svg: 'SVG Vector',
  svgz: 'Compressed SVG',
  mp4: 'MP4 Video',
  m4v: 'MP4 Video',
  webm: 'WebM Video',
  mov: 'QuickTime Video',
  mkv: 'Matroska Video',
  mp3: 'MP3 Audio',
  wav: 'WAV Audio',
  ogg: 'OGG Audio',
  m4a: 'M4A Audio',
  flac: 'FLAC Audio',
  zip: 'ZIP Archive',
  tar: 'TAR Archive',
  gz: 'GZIP Archive',
  tgz: 'GZIP Archive',
  bz2: 'BZIP2 Archive',
  xz: 'XZ Archive',
  zst: 'Zstandard Archive',
  '7z': '7-Zip Archive',
  rar: 'RAR Archive',
  dmg: 'macOS Disk Image',
  pkg: 'macOS Installer Package',
  mpkg: 'macOS Installer Package',
  exe: 'Windows Executable',
  msi: 'Windows Installer',
  msp: 'Windows Patch',
  msix: 'Windows App Package',
  appx: 'Windows App Package',
  appimage: 'Linux AppImage',
  deb: 'Debian Package',
  rpm: 'RPM Package',
  apk: 'Android Package',
  ipa: 'iOS App Archive',
  iso: 'Disk Image (ISO)',
  img: 'Disk Image',
  cab: 'Windows Cabinet',
  sh: 'Shell Script',
  bash: 'Shell Script',
  zsh: 'Shell Script',
  bat: 'Windows Batch Script',
  cmd: 'Windows Command Script',
  ps1: 'PowerShell Script',
  jar: 'Java Archive',
  html: 'HTML Page',
  htm: 'HTML Page',
  xml: 'XML Document',
  js: 'JavaScript File',
  mjs: 'JavaScript File',
  cjs: 'JavaScript File',
};

function baseFilename(filename: string): string {
  return filename.trim().split(/[/\\]/).pop()?.trim() ?? '';
}

/** The last dotted segment, lower case, or empty when the name has none. */
export function documentExtension(filename: string): string {
  const base = baseFilename(filename);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Resolves the safe storage/serving Content-Type for ANY file.
 * - Rejects only empty / dot-only filenames (`.`, `..`) or clear active-web MIME spoofing
 *   (e.g. declaring `text/html` on a `.pdf` filename).
 * - Never stores or serves active web types (`text/html`, `image/svg+xml`, `text/javascript`):
 *   those and unknown binaries are stored safely as `application/octet-stream`.
 */
export function resolveDocumentType(
  filename: string,
  declared: string,
): ResolvedDocumentType | null {
  const base = baseFilename(filename);
  if (base === '' || base === '.' || base === '..') return null;

  const extension = documentExtension(base);
  const media = (declared.split(';')[0] ?? '').trim().toLowerCase();

  // Refuse explicit active-web MIME spoofing paired with a non-web extension (e.g. `deck.pdf` as `text/html`).
  if (ACTIVE_WEB_MIMES.has(media) && !ACTIVE_WEB_EXTENSIONS.has(extension)) {
    return null;
  }

  const known =
    extension !== '' && extension in DOCUMENT_EXTENSIONS
      ? DOCUMENT_EXTENSIONS[extension as DocumentExtension]
      : undefined;

  return {
    extension,
    contentType: known ?? 'application/octet-stream',
  };
}

/** Human-readable category and format label for UI cards. */
export function describeDocumentFile(filename: string, contentType: string): DocumentFileMeta {
  const extension = documentExtension(filename);
  const label =
    EXTENSION_LABELS[extension] ??
    (extension !== '' ? `${extension.toUpperCase()} File` : 'Binary File');

  let category: DocumentFileCategory = 'file';
  if (EXECUTABLE_EXTENSIONS.has(extension)) {
    category = 'installer';
  } else if (ARCHIVE_EXTENSIONS.has(extension)) {
    category = 'archive';
  } else if (contentType.startsWith('image/') || extension === 'svg' || extension === 'svgz') {
    category = 'image';
  } else if (contentType.startsWith('video/')) {
    category = 'video';
  } else if (contentType.startsWith('audio/')) {
    category = 'audio';
  } else if (
    ACTIVE_WEB_EXTENSIONS.has(extension) ||
    extension === 'json' ||
    extension === 'yaml' ||
    extension === 'yml' ||
    extension === 'toml' ||
    extension === 'ini' ||
    extension === 'log'
  ) {
    category = 'code';
  } else if (
    contentType === 'application/pdf' ||
    contentType.startsWith('text/') ||
    SAFE_PASSIVE_EXTENSIONS.has(extension) ||
    MACRO_OFFICE_EXTENSIONS.has(extension)
  ) {
    category = 'document';
  }

  return { extension, label, category };
}

export type MagicSignature =
  | 'pe_executable'
  | 'elf_executable'
  | 'macho_executable'
  | 'pkg_installer'
  | 'shell_script'
  | 'html_or_svg'
  | 'pdf'
  | 'png'
  | 'jpeg'
  | 'gif'
  | 'webp'
  | 'zip'
  | 'gzip'
  | 'sevenz'
  | 'rar'
  | 'ole2'
  | 'mp4'
  | 'webm'
  | 'unknown';

function startsWithAscii(bytes: Uint8Array, prefix: string): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

/** Inspects leading file bytes (up to 64 B) to detect real executable, markup, archive, or media formats. */
export function detectMagicSignature(bytes: Uint8Array): MagicSignature {
  const n = bytes.byteLength;
  if (n < 2) return 'unknown';

  // Windows PE executable (MZ)
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return 'pe_executable';
  // Linux ELF executable
  if (n >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    return 'elf_executable';
  }
  // macOS Mach-O / Universal binary
  if (n >= 4) {
    const b0 = bytes[0];
    const b1 = bytes[1];
    const b2 = bytes[2];
    const b3 = bytes[3];
    const isMachO =
      (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xce || b3 === 0xcf)) ||
      ((b0 === 0xce || b0 === 0xcf) && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) ||
      (b0 === 0xca && b1 === 0xfe && b2 === 0xba && b3 === 0xbe);
    if (isMachO) return 'macho_executable';
  }
  // macOS XAR installer (.pkg)
  if (startsWithAscii(bytes, 'xar!')) return 'pkg_installer';
  // Unix shebang script (#!)
  if (bytes[0] === 0x23 && bytes[1] === 0x21) return 'shell_script';
  // PDF
  if (startsWithAscii(bytes, '%PDF-')) return 'pdf';
  // PNG
  if (n >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'png';
  }
  // JPEG
  if (n >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  // GIF
  if (startsWithAscii(bytes, 'GIF87a') || startsWithAscii(bytes, 'GIF89a')) return 'gif';
  // WebP
  if (n >= 12 && startsWithAscii(bytes, 'RIFF') && startsWithAscii(bytes.subarray(8), 'WEBP')) {
    return 'webp';
  }
  // ZIP / OOXML / JAR / APK
  if (
    n >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05)
  ) {
    return 'zip';
  }
  // GZIP
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return 'gzip';
  // 7-Zip
  if (
    n >= 6 &&
    bytes[0] === 0x37 &&
    bytes[1] === 0x7a &&
    bytes[2] === 0xbc &&
    bytes[3] === 0xaf &&
    bytes[4] === 0x27 &&
    bytes[5] === 0x1c
  ) {
    return 'sevenz';
  }
  // RAR
  if (startsWithAscii(bytes, 'Rar!')) return 'rar';
  // OLE2 (legacy Office or MSI)
  if (n >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return 'ole2';
  }
  // MP4 / MOV ISO BMFF
  if (n >= 8 && startsWithAscii(bytes.subarray(4), 'ftyp')) return 'mp4';
  // WebM / Matroska EBML
  if (n >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'webm';
  }

  // Active HTML / SVG markup sniffing (catches HTML/SVG renamed to .pdf / .png / .txt)
  const headText = new TextDecoder()
    .decode(bytes.subarray(0, Math.min(n, 64)))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (
    headText.startsWith('<!doctype html') ||
    headText.startsWith('<html') ||
    headText.startsWith('<script') ||
    headText.startsWith('<svg')
  ) {
    return 'html_or_svg';
  }

  return 'unknown';
}

const EXECUTABLE_MAGIC_LABELS: Readonly<Partial<Record<MagicSignature, string>>> = {
  pe_executable: 'Windows executable',
  elf_executable: 'Linux executable',
  macho_executable: 'macOS executable',
  pkg_installer: 'macOS installer package',
  shell_script: 'executable script',
};

/** Detects disguised double extensions such as `invoice.pdf.exe` or `photo.png.dmg`. */
export function detectDoubleExtension(filename: string): { decoy: string; actual: string } | null {
  const base = baseFilename(filename);
  const parts = base.split('.').filter((p) => p !== '');
  if (parts.length < 3) return null;
  const actual = parts[parts.length - 1]!.toLowerCase();
  const decoy = parts[parts.length - 2]!.toLowerCase();
  if (
    EXECUTABLE_EXTENSIONS.has(actual) &&
    (SAFE_PASSIVE_EXTENSIONS.has(decoy) || MACRO_OFFICE_EXTENSIONS.has(decoy))
  ) {
    return { decoy, actual };
  }
  return null;
}

/**
 * Honest, deterministic safety assessment for any shared file.
 * Combines extension classification, double-extension disguise detection, and (when `headBytes`
 * are available from storage) real magic-byte verification to catch spoofed executables or HTML.
 * Never claims antivirus scanning where none exists.
 */
export function assessDocumentSafety(
  filename: string,
  contentType: string,
  headBytes?: Uint8Array | null,
): DocumentSafety {
  const extension = documentExtension(filename);
  const verified = headBytes !== undefined && headBytes !== null && headBytes.byteLength > 0;
  const magic: MagicSignature = verified ? detectMagicSignature(headBytes) : 'unknown';

  // 1. Magic-byte spoofing: file bytes are an executable, but filename does NOT declare an executable.
  const execMagicLabel = EXECUTABLE_MAGIC_LABELS[magic];
  if (execMagicLabel && !EXECUTABLE_EXTENSIONS.has(extension)) {
    const extLabel = extension ? `.${extension}` : 'this file';
    return {
      level: 'executable',
      label: 'File type mismatch',
      detail: `Contents look like a ${execMagicLabel}, not ${extLabel}. Only open if you trust the sender.`,
      verified: true,
      mismatch: true,
    };
  }

  // 2. Magic-byte spoofing: HTML/SVG markup disguised under a non-web extension (e.g. .pdf or .png).
  if (magic === 'html_or_svg' && !ACTIVE_WEB_EXTENSIONS.has(extension)) {
    return {
      level: 'caution',
      label: 'File type mismatch',
      detail: 'Contents look like web markup rather than the declared format. Preview disabled.',
      verified: true,
      mismatch: true,
    };
  }

  // 3. Disguised double extension (e.g. `Q3-Report.pdf.exe` or `Deck.pptx.dmg`).
  const disguised = detectDoubleExtension(filename);
  if (disguised) {
    return {
      level: 'executable',
      label: 'Disguised executable',
      detail: `Ends in .${disguised.actual}, not .${disguised.decoy}. Only run if you trust the sender.`,
      verified,
      mismatch: true,
    };
  }

  // 4. Known executable, disk image, installer, or script.
  if (EXECUTABLE_EXTENSIONS.has(extension)) {
    const meta = describeDocumentFile(filename, contentType);
    return {
      level: 'executable',
      label: 'Executable file',
      detail: `${meta.label} — download only; run only if you trust the sender.`,
      verified,
      mismatch: false,
    };
  }

  // 5. Archives (can contain nested executables).
  if (ARCHIVE_EXTENSIONS.has(extension)) {
    return {
      level: 'caution',
      label: 'Archive',
      detail: 'Inspect extracted files before opening.',
      verified,
      mismatch: false,
    };
  }

  // 6. Macro-capable or legacy Office documents.
  if (MACRO_OFFICE_EXTENSIONS.has(extension)) {
    return {
      level: 'caution',
      label: 'Check before opening',
      detail: 'Legacy or macro-capable Office format — keep macros disabled unless trusted.',
      verified,
      mismatch: false,
    };
  }

  // 7. Web markup files (stored safely as octet-stream, never rendered by Vision).
  if (ACTIVE_WEB_EXTENSIONS.has(extension)) {
    return {
      level: 'caution',
      label: 'Web file',
      detail: 'Downloaded safely as a file — never executed in Vision.',
      verified,
      mismatch: false,
    };
  }

  // 8. Passive safe formats (verify PDF / raster image headers match when inspected).
  if (SAFE_PASSIVE_EXTENSIONS.has(extension)) {
    if (verified) {
      const pdfMismatch = extension === 'pdf' && magic !== 'pdf';
      const pngMismatch = extension === 'png' && magic !== 'png';
      const jpegMismatch = (extension === 'jpg' || extension === 'jpeg') && magic !== 'jpeg';
      const gifMismatch = extension === 'gif' && magic !== 'gif';
      const webpMismatch = extension === 'webp' && magic !== 'webp';
      const mp4Mismatch = (extension === 'mp4' || extension === 'm4v') && magic !== 'mp4';
      const webmMismatch = extension === 'webm' && magic !== 'webm';
      if (
        pdfMismatch ||
        pngMismatch ||
        jpegMismatch ||
        gifMismatch ||
        webpMismatch ||
        mp4Mismatch ||
        webmMismatch
      ) {
        return {
          level: 'caution',
          label: 'Format mismatch',
          detail: `File bytes do not match a standard .${extension} header. Preview disabled.`,
          verified: true,
          mismatch: true,
        };
      }
    }
    return {
      level: 'safe',
      label: verified ? 'Verified format' : 'Standard file',
      detail: verified
        ? 'Format verified — non-executable file.'
        : 'Non-executable standard format.',
      verified,
      mismatch: false,
    };
  }

  // 9. Unknown or extensionless binary file.
  return {
    level: 'caution',
    label: 'Unrecognised type',
    detail: 'Download only — confirm with the sender before opening.',
    verified,
    mismatch: false,
  };
}

/** Which safe preview (if any) a browser may display for this file. */
export function documentPreviewKind(
  contentType: string,
  sizeBytes: number,
  safety?: Pick<DocumentSafety, 'level' | 'mismatch'>,
): DocumentPreviewKind {
  if (sizeBytes <= 0) return 'none';
  if (safety && (safety.level === 'executable' || safety.mismatch)) return 'none';
  if (contentType === 'application/pdf' && sizeBytes <= PDF_PREVIEW_MAX_BYTES) return 'pdf';
  if (IMAGE_PREVIEW_CONTENT_TYPES.has(contentType) && sizeBytes <= IMAGE_PREVIEW_MAX_BYTES) {
    return 'image';
  }
  if (VIDEO_PREVIEW_CONTENT_TYPES.has(contentType) && sizeBytes <= VIDEO_PREVIEW_MAX_BYTES) {
    return 'video';
  }
  if (AUDIO_PREVIEW_CONTENT_TYPES.has(contentType) && sizeBytes <= AUDIO_PREVIEW_MAX_BYTES) {
    return 'audio';
  }
  if (TEXT_PREVIEW_CONTENT_TYPES.has(contentType) && sizeBytes <= TEXT_PREVIEW_MAX_BYTES) {
    return 'text';
  }
  return 'none';
}

/** Default title for a 1-to-N document share when the sender leaves the title blank. */
export function defaultBundleTitle(filenames: readonly string[]): string {
  const first = filenames[0];
  if (!first) return 'Shared files';
  if (filenames.length === 1) return titleFromFilename(first);
  const stem = titleFromFilename(first);
  const extra = filenames.length - 1;
  const suffix = ` + ${extra} more`;
  return `${stem.slice(0, Math.max(1, 200 - suffix.length)).trim()}${suffix}`;
}

/** Worst-severity honest safety summary across a multi-file document bundle. */
export function summarizeBundleSafety(items: readonly DocumentSafety[]): DocumentSafety {
  if (items.length === 0) {
    return {
      level: 'caution',
      label: 'Empty bundle',
      detail: 'No files attached.',
      verified: false,
      mismatch: false,
    };
  }
  if (items.length === 1) return items[0]!;

  const total = items.length;
  const allVerified = items.every((item) => item.verified);
  const mismatches = items.filter((item) => item.mismatch);
  const executables = items.filter((item) => item.level === 'executable');
  const cautions = items.filter((item) => item.level === 'caution');

  if (mismatches.length > 0) {
    const worstExec = mismatches.some((item) => item.level === 'executable');
    return {
      level: worstExec ? 'executable' : 'caution',
      label: 'File type mismatch',
      detail: `${mismatches.length} of ${total} files did not match their declared format. Review each file carefully before opening.`,
      verified: allVerified,
      mismatch: true,
    };
  }

  if (executables.length > 0) {
    return {
      level: 'executable',
      label: executables.length === total ? 'Executable files' : 'Includes executable',
      detail: `${executables.length} of ${total} files ${executables.length === 1 ? 'is an executable or installer' : 'are executables or installers'} — run only if you trust the sender.`,
      verified: allVerified,
      mismatch: false,
    };
  }

  if (cautions.length > 0) {
    return {
      level: 'caution',
      label: 'Check before opening',
      detail: `${cautions.length} of ${total} files ${cautions.length === 1 ? 'requires' : 'require'} review (archive, web, or unrecognised type).`,
      verified: allVerified,
      mismatch: false,
    };
  }

  return {
    level: 'safe',
    label: allVerified ? 'All formats verified' : 'Standard files',
    detail: allVerified
      ? `All ${total} files passed format verification — non-executable files.`
      : `All ${total} files are standard non-executable formats.`,
    verified: allVerified,
    mismatch: false,
  };
}

export function documentPartCount(size: number, partSize: number = UPLOAD_PART_SIZE): number {
  return Math.ceil(size / partSize);
}

/** Bytes part `n` (1-based) occupies. The last part carries the remainder. */
export function documentPartLength(
  size: number,
  partNumber: number,
  partSize: number = UPLOAD_PART_SIZE,
): number {
  const count = documentPartCount(size, partSize);
  return partNumber < count ? partSize : size - (count - 1) * partSize;
}

/** Object key for the original bytes. The name is the safe form used in download headers. */
export function documentObjectKey(documentId: string, filename: string): string {
  return `documents/${documentId}/original/${safeFilename(filename)}`;
}

/**
 * `inline` only for strictly safe passive media/PDF that passed safety verification.
 * Executables, archives, web markup, Office files, and mismatched files are ALWAYS `attachment`.
 */
export function documentDisposition(
  contentType: string,
  inline: boolean,
  safety?: Pick<DocumentSafety, 'level' | 'mismatch'>,
): 'inline' | 'attachment' {
  if (!inline) return 'attachment';
  if (safety && (safety.level === 'executable' || safety.mismatch)) return 'attachment';
  return INLINE_SAFE_CONTENT_TYPES.has(contentType) ? 'inline' : 'attachment';
}

/**
 * Content-Disposition that cannot break out of the header. The name is the safe filename
 * (ASCII), repeated as `filename*` for clients that prefer RFC 5987.
 */
export function contentDisposition(filename: string, kind: 'inline' | 'attachment'): string {
  const name = safeFilename(filename);
  return `${kind}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export type ParsedByteRange =
  | { kind: 'full' }
  | { kind: 'partial'; range: ByteRange; offset: number; length: number }
  | { kind: 'unsatisfiable' };

/**
 * One `Range: bytes=` header. A missing header is the whole object.
 * A present header that is not a single satisfiable range is unsatisfiable (416),
 * including multiple ranges and `bytes=0-` on an empty object.
 */
export function parseByteRange(header: string | undefined, size: number): ParsedByteRange {
  if (header === undefined || header.trim() === '') return { kind: 'full' };
  const value = header.trim().toLowerCase();
  if (!value.startsWith('bytes=') || value.includes(',')) return { kind: 'unsatisfiable' };
  const spec = value.slice('bytes='.length);
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return { kind: 'unsatisfiable' };
  const startText = match[1] ?? '';
  const endText = match[2] ?? '';
  if (startText === '' && endText === '') return { kind: 'unsatisfiable' };
  if (size <= 0) return { kind: 'unsatisfiable' };

  if (startText === '') {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' };
    const length = Math.min(suffix, size);
    return {
      kind: 'partial',
      range: { suffix: length },
      offset: size - length,
      length,
    };
  }

  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { kind: 'unsatisfiable' };
  const end = endText === '' ? size - 1 : Number(endText);
  if (!Number.isSafeInteger(end) || end < start) return { kind: 'unsatisfiable' };
  const last = Math.min(end, size - 1);
  const length = last - start + 1;
  return {
    kind: 'partial',
    range: { offset: start, length },
    offset: start,
    length,
  };
}
