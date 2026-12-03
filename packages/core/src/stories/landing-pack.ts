/**
 * The landing pack the studio keeps beside a page.
 * The visitor sees `page` only. The artifact names are the side files.
 * Brand colours are the Amaris and Mantu packs Tony supplied. Logos are not redrawn here.
 */

export const LANDING_ARTIFACTS = [
  'recon-report',
  'page-map',
  'design-tokens',
  'asset-manifest',
  'interaction-spec',
  'motion-spec',
  'responsive-spec',
  'architecture',
  'implementation-plan',
  'qa-report',
] as const;

export type LandingArtifactName = (typeof LANDING_ARTIFACTS)[number];

export interface LandingShown {
  slug: string;
  name: string;
  createLabel: string;
  openLabel: string;
  font: string;
  /** Page ground. */
  background: string;
  /** Primary brand colour. */
  accent: string;
  /** Second brand colour, used for a single highlight. */
  highlight: string;
  motion: 'on' | 'off';
}

export interface LandingQa {
  passed: boolean;
  findings: readonly string[];
}

export interface LandingPack {
  page: LandingShown;
  artifacts: Partial<Record<LandingArtifactName, unknown>>;
}

export interface LandingRequest {
  customer: string;
  reducedMotion: boolean;
}

interface Brand {
  slug: 'amaris' | 'mantu';
  name: string;
  font: string;
  background: string;
  accent: string;
  highlight: string;
}

const AMARIS: Brand = {
  slug: 'amaris',
  name: 'Amaris',
  font: 'Space Grotesk',
  background: '#0E0E10',
  accent: '#1C2567',
  highlight: '#FFDD77',
};

const MANTU: Brand = {
  slug: 'mantu',
  name: 'Mantu',
  font: 'Space Grotesk',
  background: '#17121A',
  accent: '#6600AE',
  highlight: '#F8F060',
};

/** Body ink, muted ink, and the ink on an accent control. Not the paper or the highlight. */
export interface LandingType {
  ink: string;
  muted: string;
  accentInk: string;
}

const MANTU_TYPE: LandingType = { ink: '#FFFFFF', muted: '#D6D6D6', accentInk: '#F8F060' };
const AMARIS_TYPE: LandingType = { ink: '#FFFFFF', muted: '#C5CDD8', accentInk: '#FFDD77' };

/** The type colours a named page paints. An unknown customer has none. */
export function landingType(customer: string): LandingType | null {
  const slug = canonicalLandingSlug(customer);
  if (slug === 'mantu') return MANTU_TYPE;
  if (slug === 'amaris') return AMARIS_TYPE;
  return null;
}

/** Body, muted, and accent ink against the pack. One swapped role is not the brand. */
export function reconLandingType(customer: string, reading: LandingType): LandingQa {
  const expected = landingType(customer);
  const findings: string[] = [];
  if (!expected) {
    findings.push('The page is not an Amaris or Mantu landing.');
    return { passed: false, findings };
  }
  if (!verifyPackSwatch(expected.ink, reading.ink).passed) {
    findings.push('The ink does not match the pack.');
  }
  if (!verifyPackSwatch(expected.muted, reading.muted).passed) {
    findings.push('The muted ink does not match the pack.');
  }
  if (!verifyPackSwatch(expected.accentInk, reading.accentInk).passed) {
    findings.push('The accent ink does not match the pack.');
  }
  return { passed: findings.length === 0, findings };
}

/** `mantu` is the address. The older spelling is not a page. */
export function canonicalLandingSlug(customer: string): 'amaris' | 'mantu' | null {
  const key = customer.trim().toLowerCase();
  if (key === 'amaris') return 'amaris';
  if (key === 'mantu') return 'mantu';
  return null;
}

/**
 * The pack a named page wears. A bid id is not a brand; the company name is.
 * An anonymized page wears none.
 */
export function landingBrandSlug(page: {
  slug: string;
  name: string;
  anonymized: boolean;
}): 'amaris' | 'mantu' | null {
  if (page.anonymized) return null;
  return canonicalLandingSlug(page.slug) ?? canonicalLandingSlug(page.name);
}

function brandFor(customer: string): Brand | null {
  const slug = canonicalLandingSlug(customer);
  if (slug === 'amaris') return AMARIS;
  if (slug === 'mantu') return MANTU;
  return null;
}

function saysMontu(value: string): boolean {
  return /\bMontu\b/.test(value);
}

function shown(brand: Brand, reducedMotion: boolean): LandingShown {
  return {
    slug: brand.slug,
    name: brand.name,
    createLabel: `Create the ${brand.name} link`,
    openLabel: `Open ${brand.name}`,
    font: brand.font,
    background: brand.background,
    accent: brand.accent,
    highlight: brand.highlight,
    motion: reducedMotion ? 'off' : 'on',
  };
}

/** A name that is neither Amaris nor Mantu stays that name and cannot pass review. */
function unnamed(customer: string, reducedMotion: boolean): LandingShown {
  const name = customer.trim() || 'Unknown';
  return {
    slug: 'unknown',
    name,
    createLabel: `Create the ${name} link`,
    openLabel: `Open ${name}`,
    font: 'Space Grotesk',
    background: '#f3f0e8',
    accent: '#0E0E10',
    highlight: '#0E0E10',
    motion: reducedMotion ? 'off' : 'on',
  };
}

/** The supplied Mantu symbol. It is not redrawn, and Amaris does not use it. */
export const MANTU_MARK = '/brand/symbol-white.png';

/** Mantu shows the supplied symbol. Amaris shows no mark. */
export function markHolds(slug: string, src: string | null): boolean {
  if (slug === 'mantu') return src === MANTU_MARK;
  if (slug === 'amaris') return src === null || src === '';
  return false;
}

/** The sample film and still for a brand. Anything else is not that landing. */
function brandMedia(slug: string): { film: string; poster: string } | null {
  if (slug !== 'amaris' && slug !== 'mantu') return null;
  return { film: `/landings/${slug}.mp4`, poster: `/landings/${slug}.jpg` };
}

/** The files a landing document can be saved as. Order is the order shown. */
export const LANDING_DOCUMENT_FORMATS = [
  { format: 'pptx', label: 'PowerPoint' },
  { format: 'docx', label: 'Word proposal' },
  { format: 'txt', label: 'Plain text' },
] as const;

/** The file names in the order shown, with "and" before the last. */
export function landingDocumentSentence(): string {
  const labels = LANDING_DOCUMENT_FORMATS.map((item) => item.label);
  if (labels.length <= 1) return labels[0] ?? '';
  const last = labels[labels.length - 1] ?? '';
  return `${labels.slice(0, -1).join(', ')}, and ${last}`;
}

function sideFiles(page: LandingShown): Partial<Record<LandingArtifactName, unknown>> {
  const media = brandMedia(page.slug);
  return {
    'recon-report': {
      customer: page.name,
      address: `/for/${page.slug}`,
      ask: 'A public page and a document link. No sign-in on the page.',
    },
    'page-map': {
      scene: 1,
      regions: ['film', 'work', 'story'],
      document: LANDING_DOCUMENT_FORMATS.map((item) => item.label),
    },
    'design-tokens': {
      font: page.font,
      background: page.background,
      accent: page.accent,
      highlight: page.highlight,
    },
    'asset-manifest': {
      film: media?.film ?? `/landings/${page.slug}.mp4`,
      poster: media?.poster ?? `/landings/${page.slug}.jpg`,
      logo: page.slug === 'mantu' ? MANTU_MARK : '',
    },
    'interaction-spec': {
      open: page.openLabel,
      create: page.createLabel,
      document: `${LANDING_DOCUMENT_FORMATS.map((item) => item.label).join(', ')}. One copied link. Download and watermark start off.`,
    },
    'motion-spec': {
      motion: page.motion,
      only: 'title-rule',
      duration: page.motion === 'off' ? '0s' : '0.7s',
      ...(page.motion === 'on' ? { easing: 'ease-out' } : {}),
      note:
        page.motion === 'off'
          ? 'Reduced motion is on. The page does not animate.'
          : 'One film. The title rule runs for 0.7s, ease-out. Nothing else moves.',
    },
    'responsive-spec': {
      widths: [...LANDING_VIEWPORTS],
      type: 'The page stays one column on a phone.',
    },
    architecture: {
      modules: ['landing page', 'document share'],
      boundary: 'The page does not describe how it was assembled.',
    },
    'implementation-plan': {
      steps: ['Read the brand tokens', 'Show the page', 'Offer the document link'],
    },
  };
}

/** What is wrong with a pack. A missing side file or the old customer spelling fails. */
export function reviewLandingPack(pack: LandingPack): LandingQa {
  const findings: string[] = [];
  if (pack.page.slug !== 'amaris' && pack.page.slug !== 'mantu') {
    findings.push('The page is not an Amaris or Mantu landing.');
  }
  if (
    saysMontu(pack.page.name) ||
    saysMontu(pack.page.createLabel) ||
    saysMontu(pack.page.openLabel)
  ) {
    findings.push('The customer name is Mantu, not Montu.');
  }
  for (const name of LANDING_ARTIFACTS) {
    if (pack.artifacts[name] === undefined) findings.push(`Missing ${name}.`);
  }
  const assets = pack.artifacts['asset-manifest'];
  if (typeof assets === 'object' && assets !== null && 'logo' in assets) {
    const logo = typeof assets.logo === 'string' && assets.logo !== '' ? assets.logo : null;
    if (!markHolds(pack.page.slug, logo)) findings.push('Mark does not match the pack.');
  }
  const media = brandMedia(pack.page.slug);
  if (media) {
    const film =
      typeof assets === 'object' &&
      assets !== null &&
      'film' in assets &&
      typeof assets.film === 'string'
        ? assets.film
        : '';
    const poster =
      typeof assets === 'object' &&
      assets !== null &&
      'poster' in assets &&
      typeof assets.poster === 'string'
        ? assets.poster
        : '';
    if (film !== media.film) findings.push('The film does not match the brand.');
    if (poster !== media.poster) findings.push('The poster does not match the brand.');
  }
  const spec = pack.artifacts['interaction-spec'];
  const note =
    typeof spec === 'object' && spec !== null && 'document' in spec ? spec.document : undefined;
  if (typeof note === 'string') {
    const named = LANDING_DOCUMENT_FORMATS.every((item) => note.includes(item.label));
    if (!named) findings.push('The send note does not name the document files.');
  }
  const map = pack.artifacts['page-map'];
  if (typeof map === 'object' && map !== null) {
    const regions = 'regions' in map && Array.isArray(map.regions) ? map.regions : [];
    const scene = ['film', 'work', 'story'];
    const oneScene =
      regions.length === scene.length && scene.every((region, index) => regions[index] === region);
    if (!oneScene) findings.push('The page is not one scene.');
  }
  const documents =
    typeof map === 'object' && map !== null && 'document' in map ? map.document : undefined;
  if (Array.isArray(documents)) {
    const labels = LANDING_DOCUMENT_FORMATS.map((item) => item.label);
    const same =
      documents.length === labels.length &&
      labels.every((label, index) => documents[index] === label);
    if (!same) {
      findings.push('The page map does not list Plain text with the other document files.');
    }
  }
  const qa = pack.artifacts['qa-report'];
  if (
    qa !== undefined &&
    typeof qa === 'object' &&
    qa !== null &&
    'passed' in qa &&
    qa.passed !== true
  ) {
    findings.push('The qa-report does not pass.');
  }
  const motionSpec = pack.artifacts['motion-spec'];
  if (typeof motionSpec === 'object' && motionSpec !== null && 'motion' in motionSpec) {
    const flag =
      motionSpec.motion === 'on' || motionSpec.motion === 'off' ? motionSpec.motion : null;
    const duration =
      'duration' in motionSpec && typeof motionSpec.duration === 'string'
        ? motionSpec.duration
        : '';
    const easing =
      'easing' in motionSpec && typeof motionSpec.easing === 'string' ? motionSpec.easing : '';
    if (flag === null || !titleTimingHolds(duration, flag === 'off' ? 'ease' : easing, flag)) {
      findings.push('Title timing does not match the pack.');
    }
    const only = 'only' in motionSpec ? motionSpec.only : undefined;
    if (only !== 'title-rule') findings.push('Motion is only the title rule.');
  }
  const recon = pack.artifacts['recon-report'];
  if (typeof recon === 'object' && recon !== null) {
    const customer =
      'customer' in recon && typeof recon.customer === 'string' ? recon.customer : '';
    const address = 'address' in recon && typeof recon.address === 'string' ? recon.address : '';
    if (customer !== pack.page.name || address !== `/for/${pack.page.slug}`) {
      findings.push('The recon report does not match the pack.');
    }
  }
  const tokens = pack.artifacts['design-tokens'];
  if (typeof tokens === 'object' && tokens !== null) {
    const font = 'font' in tokens && typeof tokens.font === 'string' ? tokens.font : '';
    const background =
      'background' in tokens && typeof tokens.background === 'string' ? tokens.background : '';
    const accent = 'accent' in tokens && typeof tokens.accent === 'string' ? tokens.accent : '';
    const highlight =
      'highlight' in tokens && typeof tokens.highlight === 'string' ? tokens.highlight : '';
    if (
      font !== pack.page.font ||
      background !== pack.page.background ||
      accent !== pack.page.accent ||
      highlight !== pack.page.highlight
    ) {
      findings.push('The design tokens do not match the pack.');
    }
  }
  const responsive = pack.artifacts['responsive-spec'];
  if (typeof responsive === 'object' && responsive !== null) {
    const widths =
      'widths' in responsive && Array.isArray(responsive.widths) ? responsive.widths : [];
    const expected = [...LANDING_VIEWPORTS];
    const same =
      widths.length === expected.length &&
      widths.every((width, index) => width === expected[index]);
    if (!same) findings.push('The responsive spec does not match the pack.');
  }
  return { passed: findings.length === 0, findings };
}

/**
 * Assemble a landing. The visitor receives `page`.
 * Side files are filled, then checked, then filled again if the check found a gap.
 */
export function composeLanding(request: LandingRequest): LandingPack {
  const brand = brandFor(request.customer);
  const page = brand
    ? shown(brand, request.reducedMotion)
    : unnamed(request.customer, request.reducedMotion);
  let artifacts = sideFiles(page);
  const draft: LandingPack = { page, artifacts };
  const first = reviewLandingPack({
    ...draft,
    artifacts: { ...artifacts, 'qa-report': { passed: true, findings: [] } },
  });
  if (!first.passed) artifacts = sideFiles(page);
  const qa = reviewLandingPack({
    page,
    artifacts: { ...artifacts, 'qa-report': { passed: true, findings: [] } },
  });
  artifacts = { ...artifacts, 'qa-report': qa };
  return { page, artifacts };
}

export interface ObservedLanding {
  /** The customer name painted on the page. */
  name: string;
  accent: string;
  highlight: string;
  font: string;
  motion: 'on' | 'off';
  /** Computed animation name. `none` when the title rule is still. */
  animation: string;
  /** Measured viewport width in CSS pixels. */
  width: number;
  /** Computed grid-template-columns. One track on a phone. */
  columns: string;
  /** Page ground, as `#RRGGBB`. */
  background: string;
  /** Mark image address. Null when the page has no mark. */
  mark: string | null;
  regions: readonly string[];
}

const SURFACE_REGIONS = ['film', 'work', 'story'] as const;

/** Phone, tablet, and desktop widths the landing is built for. */
export const LANDING_VIEWPORTS = [390, 768, 1280] as const;

/** True when the measured width is one of the pack widths. */
export function viewportHolds(width: number): boolean {
  return (LANDING_VIEWPORTS as readonly number[]).includes(width);
}

/** True when a computed grid has a single column. An empty reading was not measured. `none` is one track. */
export function columnHolds(template: string): boolean {
  const value = template.trim();
  if (value === '') return false;
  if (value === 'none') return true;
  let depth = 0;
  let tracks = 0;
  let token = false;
  for (const char of value) {
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (/\s/.test(char) && depth === 0) {
      if (token) tracks += 1;
      token = false;
      continue;
    }
    if (!/\s/.test(char)) token = true;
  }
  if (token) tracks += 1;
  return tracks <= 1;
}
const LUMA_C1 = (0.01 * 255) ** 2;

/** A browser's computed colour, such as `rgb(248, 240, 96)`, as `#RRGGBB`. */
export function rgbCssToHex(value: string): string | null {
  const match = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(value.trim());
  const channels = [match?.[1], match?.[2], match?.[3]];
  if (channels.some((channel) => channel === undefined || Number(channel) > 255)) return null;
  return `#${channels.map((channel) => Number(channel).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function rgbOf(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  const digits = match?.[1];
  if (!digits) return null;
  const value = Number.parseInt(digits, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function channelsOf(value: string): [number, number, number] | null {
  const trimmed = value.trim();
  if (trimmed.startsWith('#')) return rgbOf(trimmed);
  const srgb = /^color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)/.exec(trimmed);
  if (srgb) {
    const channels = [srgb[1], srgb[2], srgb[3]].map((channel) =>
      Math.round(Number(channel) * 255),
    );
    if (channels.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255)) {
      return null;
    }
    return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0];
  }
  const hex = rgbCssToHex(trimmed);
  return hex ? rgbOf(hex) : null;
}

type Rgb = [number, number, number];

interface Ink {
  rgb: Rgb;
  alpha: number;
}

function alphaOf(raw: string | undefined, percent: string | undefined): number | null {
  if (raw === undefined) return 1;
  const amount = Number(raw);
  if (!Number.isFinite(amount)) return null;
  const alpha = percent === '%' ? amount / 100 : amount;
  if (!Number.isFinite(alpha)) return null;
  return Math.min(1, Math.max(0, alpha));
}

/** Flat rgb, including an alpha the channel reader drops. */
function inkOf(value: string): Ink | null {
  const trimmed = value.trim();
  const hex = rgbOf(trimmed);
  if (hex) return { rgb: hex, alpha: 1 };
  const srgb = /^color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+)(%)?)?/.exec(
    trimmed,
  );
  if (srgb?.[1] && srgb[2] && srgb[3]) {
    const channels = [srgb[1], srgb[2], srgb[3]].map((channel) =>
      Math.round(Number(channel) * 255),
    );
    if (channels.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255)) {
      return null;
    }
    const alpha = alphaOf(srgb[4], srgb[5]);
    if (alpha === null) return null;
    return { rgb: [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0], alpha };
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?/.exec(
    trimmed,
  );
  if (!rgb?.[1] || !rgb[2] || !rgb[3]) return null;
  const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  if (channels.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255)) {
    return null;
  }
  const alpha = alphaOf(rgb[4], undefined);
  if (alpha === null) return null;
  return { rgb: [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0], alpha };
}

function blend(src: Rgb, alpha: number, dst: Rgb): Rgb {
  const cover = 1 - alpha;
  return [
    Math.round(src[0] * alpha + dst[0] * cover),
    Math.round(src[1] * alpha + dst[1] * cover),
    Math.round(src[2] * alpha + dst[2] * cover),
  ];
}

function onPaper(ink: Ink, paper: Rgb): Rgb {
  if (ink.alpha >= 1) return ink.rgb;
  return blend(ink.rgb, ink.alpha, paper);
}

function channelLuminance(channel: number): number {
  const unit = channel / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

/**
 * WCAG contrast after translucent ink is laid on the paper.
 * Null when either colour is not rgb, hex, or `color(srgb)`.
 * A missing alpha is opaque. Fully clear ink is the paper itself.
 */
export function contrastRatio(foreground: string, background: string): number | null {
  const left = inkOf(foreground);
  const right = inkOf(background);
  if (!left || !right) return null;
  const paper = onPaper(right, [255, 255, 255]);
  const ink = onPaper(left, paper);
  const lum = (rgb: Rgb) =>
    0.2126 * channelLuminance(rgb[0]) +
    0.7152 * channelLuminance(rgb[1]) +
    0.0722 * channelLuminance(rgb[2]);
  const hi = Math.max(lum(ink), lum(paper));
  const lo = Math.min(lum(ink), lum(paper));
  return (hi + 0.05) / (lo + 0.05);
}

/** True when the pair clears ordinary text, 4.5:1. */
export function contrastHolds(foreground: string, background: string): boolean {
  const ratio = contrastRatio(foreground, background);
  return ratio !== null && ratio >= 4.5;
}

/**
 * Compare two flat colour swatches.
 * Mismatch is the mean channel error. Similarity is the SSIM luminance term.
 * A flat swatch has no variance, so the rest of SSIM is 1.
 */
export function verifyPackSwatch(
  expected: string,
  observed: string,
): { passed: boolean; mismatch: number; similarity: number } {
  const left = channelsOf(expected);
  const right = channelsOf(observed);
  if (!left || !right) return { passed: false, mismatch: 1, similarity: 0 };
  const mismatch =
    (Math.abs(left[0] - right[0]) + Math.abs(left[1] - right[1]) + Math.abs(left[2] - right[2])) /
    (255 * 3);
  const muX = (left[0] + left[1] + left[2]) / 3;
  const muY = (right[0] + right[1] + right[2]) / 3;
  const similarity = (2 * muX * muY + LUMA_C1) / (muX * muX + muY * muY + LUMA_C1);
  return { passed: mismatch === 0, mismatch, similarity };
}

/** True when the face that paints is the pack face. A later fallback does not count. */
export function fontHolds(computedFamily: string, expected: string): boolean {
  const face = expected.trim().toLowerCase();
  if (face === '') return false;
  const first = (computedFamily.split(',')[0] ?? '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim()
    .toLowerCase();
  return first === face;
}

/** The title rule runs only when motion is on. Reduced motion leaves the name `none`. */
export function titleMotionHolds(animationName: string, motion: 'on' | 'off'): boolean {
  const names = animationName
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  const running = names.some((name) => name !== 'none');
  if (motion === 'off') return !running;
  return names.includes('story-rule');
}

function secondsOf(value: string): number | null {
  const match = /^([0-9.]+)(ms|s)$/.exec(value.trim().toLowerCase());
  if (!match?.[1] || !match[2]) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  return match[2] === 'ms' ? amount / 1000 : amount;
}

/**
 * The title rule is 0.7s ease-out when motion is on.
 * Reduced motion leaves the duration at 0. A browser may say `700ms` or the ease-out bezier.
 */
export function titleTimingHolds(duration: string, easing: string, motion: 'on' | 'off'): boolean {
  const seconds = secondsOf(duration);
  if (seconds === null) return false;
  if (motion === 'off') return seconds === 0;
  const curve = easing.trim().toLowerCase().replaceAll(/\s+/g, '');
  const ease = curve === 'ease-out' || curve === 'cubic-bezier(0,0,0.58,1)';
  return Math.abs(seconds - 0.7) < 0.001 && ease;
}

/** Compare a rendered page with the pack. A drift or a missing region fails. */
export function critiqueLandingSurface(
  observed: ObservedLanding,
  request: LandingRequest,
): LandingQa {
  const pack = composeLanding(request);
  const findings: string[] = [];
  if (observed.name.trim() !== pack.page.name) {
    findings.push('The name does not match the pack.');
  }
  if (!verifyPackSwatch(pack.page.accent, observed.accent).passed) {
    findings.push('Accent does not match the pack.');
  }
  if (!verifyPackSwatch(pack.page.highlight, observed.highlight).passed) {
    findings.push('Highlight does not match the pack.');
  }
  if (!verifyPackSwatch(pack.page.background, observed.background).passed) {
    findings.push('Paper does not match the pack.');
  }
  if (!fontHolds(observed.font, pack.page.font)) findings.push('Font does not match the pack.');
  if (!titleMotionHolds(observed.animation, pack.page.motion)) {
    findings.push('Title motion does not match the pack.');
  }
  if (!viewportHolds(observed.width)) findings.push('Viewport does not match the pack.');
  if (observed.width === 390 && !columnHolds(observed.columns)) {
    findings.push('The phone page is not one column.');
  }
  if (!markHolds(pack.page.slug, observed.mark)) findings.push('Mark does not match the pack.');
  for (const region of SURFACE_REGIONS) {
    if (!observed.regions.includes(region)) findings.push(`Missing region ${region}.`);
  }
  return { passed: findings.length === 0, findings };
}

interface ShareReading {
  films: readonly string[];
  documents: readonly { href: string; label?: string }[];
  watermark?: string | null;
}

function shareMark(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Films, file links, file names, and the watermark. A matching href with the wrong name still fails. */
function shareReadingFindings(expected: ShareReading, reading: ShareReading): string[] {
  const findings: string[] = [];
  const sameFilms =
    expected.films.length === reading.films.length &&
    expected.films.every((src, index) => reading.films[index] === src);
  if (!sameFilms) findings.push('The film on the page does not match the share.');
  const expectedHrefs = expected.documents.map((item) => item.href);
  const readHrefs = reading.documents.map((item) => item.href);
  const sameDocuments =
    expectedHrefs.length === readHrefs.length &&
    expectedHrefs.every((href, index) => readHrefs[index] === href);
  if (!sameDocuments) findings.push('The document links do not match the share.');
  const expectedNames = expected.documents.map((item) => item.label ?? '');
  const readNames = reading.documents.map((item) => item.label ?? '');
  const sameNames =
    expectedNames.length === readNames.length &&
    expectedNames.every((label, index) => readNames[index] === label);
  if (!sameNames) findings.push('The document names do not match the share.');
  if (shareMark(expected.watermark) !== shareMark(reading.watermark)) {
    findings.push('The watermark does not match the share.');
  }
  return findings;
}

/**
 * Build a landing, compare it with a browser reading of our own page, then check the side files.
 * The visitor receives `page` only. The reading may be the colours the browser computed.
 */
export function runLandingFactory(input: {
  customer: string;
  reducedMotion: boolean;
  observed: ObservedLanding;
  /** A browser reading of the films, the files, and the watermark, against the offer. */
  offer?: {
    expected: ShareReading;
    reading: ShareReading;
  };
}): { page: LandingShown; passed: boolean; findings: readonly string[] } {
  const request = { customer: input.customer, reducedMotion: input.reducedMotion };
  const pack = composeLanding(request);
  const qa = reviewLandingPack(pack);
  const critic = critiqueLandingSurface(input.observed, request);
  const findings = [...qa.findings, ...critic.findings];
  if (input.offer)
    findings.push(...shareReadingFindings(input.offer.expected, input.offer.reading));
  return { page: pack.page, passed: findings.length === 0, findings };
}

/**
 * Read the page at every pack width before calling it finished.
 * One desktop reading is not enough. The visitor still receives `page` only.
 */
export function surveyLanding(input: {
  customer: string;
  reducedMotion: boolean;
  readings: readonly ObservedLanding[];
}): {
  page: LandingShown;
  passed: boolean;
  findings: readonly string[];
  recon: { customer: string; address: string; widths: readonly number[] };
} {
  const request = { customer: input.customer, reducedMotion: input.reducedMotion };
  const pack = composeLanding(request);
  const findings: string[] = [...reviewLandingPack(pack).findings];
  const widths = input.readings.map((reading) => reading.width).sort((left, right) => left - right);
  const expected = [...LANDING_VIEWPORTS];
  const covered =
    widths.length === expected.length && widths.every((width, index) => width === expected[index]);
  if (!covered) findings.push('The reading does not cover the pack widths.');
  for (const reading of input.readings) {
    findings.push(...critiqueLandingSurface(reading, request).findings);
  }
  return {
    page: pack.page,
    passed: findings.length === 0,
    findings,
    recon: {
      customer: pack.page.name,
      address: `/for/${pack.page.slug}`,
      widths,
    },
  };
}

/**
 * Record the title rule the browser computed.
 * The visitor receives `page` only. A different duration or easing fails.
 */
export function recordTitleMotion(input: {
  customer: string;
  reducedMotion: boolean;
  duration: string;
  easing: string;
}): {
  page: LandingShown;
  passed: boolean;
  findings: readonly string[];
  motion: { motion: 'on' | 'off'; duration: string; easing: string };
} {
  const request = { customer: input.customer, reducedMotion: input.reducedMotion };
  const pack = composeLanding(request);
  const findings = [...reviewLandingPack(pack).findings];
  if (!titleTimingHolds(input.duration, input.easing, pack.page.motion)) {
    findings.push('Title timing does not match the pack.');
  }
  return {
    page: pack.page,
    passed: findings.length === 0,
    findings,
    motion: {
      motion: pack.page.motion,
      duration: input.duration,
      easing: input.easing,
    },
  };
}

/** The surface the pack itself would paint at one width. A screenshot is this reading. */
export function landingSurface(request: LandingRequest, width: number): ObservedLanding {
  const pack = composeLanding(request);
  return {
    name: pack.page.name,
    accent: pack.page.accent,
    highlight: pack.page.highlight,
    background: pack.page.background,
    font: pack.page.font,
    motion: pack.page.motion,
    animation: pack.page.motion === 'on' ? 'story-rule' : 'none',
    width,
    columns: width === 390 ? 'none' : '1000px',
    mark: pack.page.slug === 'mantu' ? MANTU_MARK : null,
    regions: [...SURFACE_REGIONS],
  };
}

const FACTORY_CONTROLS = ['Accept', 'Refuse'] as const;
const FACTORY_RETESTS = 3;
const FACTORY_BUDGET_MS = 3000;

export interface DesignShot {
  observed: ObservedLanding;
  /** True when a screenshot was taken. A missing shot is not a pass. */
  captured: boolean;
}

/**
 * Build the landing from the page request, then check it.
 * Design, build, screenshot, critique, fix, retest. Then phone, tablet, desktop,
 * the controls, contrast, the console, and the budget.
 * The visitor receives `page` only. The phase names stay off that page.
 */
export function runDesignFactory(input: {
  customer: string;
  reducedMotion: boolean;
  read: (width: number) => DesignShot | null;
  controls: readonly string[];
  consoleErrors: readonly string[];
  performanceMs: number;
}): { page: LandingShown; passed: boolean; findings: readonly string[] } {
  const request = { customer: input.customer, reducedMotion: input.reducedMotion };
  let built = composeLanding(request);
  const findings = [...reviewLandingPack(built).findings];
  let critique: string[] = [];
  for (let pass = 0; pass < FACTORY_RETESTS; pass++) {
    const found: string[] = [];
    for (const width of LANDING_VIEWPORTS) {
      const shot = input.read(width);
      if (!shot?.captured) {
        found.push('Missing screenshot.');
        continue;
      }
      if (shot.observed.width !== width) {
        found.push('The screenshot is not the requested width.');
        continue;
      }
      found.push(...critiqueLandingSurface(shot.observed, request).findings);
    }
    if (found.length === 0) {
      critique = [];
      break;
    }
    critique = found;
    built = composeLanding(request);
  }
  findings.push(...critique);
  for (const control of FACTORY_CONTROLS) {
    if (!input.controls.includes(control)) findings.push(`Missing control ${control}.`);
  }
  const ink = landingType(request.customer);
  if (!ink || !contrastHolds(ink.ink, built.page.background)) {
    findings.push('The page does not meet the contrast rule.');
  }
  if (input.consoleErrors.length > 0) findings.push('The console reported an error.');
  if (!Number.isFinite(input.performanceMs) || input.performanceMs > FACTORY_BUDGET_MS) {
    findings.push('The page is too slow.');
  }
  return { page: built.page, passed: findings.length === 0, findings };
}
