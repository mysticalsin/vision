import type { Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export interface PixelDiffOptions {
  threshold?: number;
  maxMismatchRatio?: number;
  includeAA?: boolean;
}

export interface PixelDiffResult {
  passed: boolean;
  mismatchPixels: number;
  totalPixels: number;
  mismatchRatio: number;
  width: number;
  height: number;
  dimensionMismatch: boolean;
  diffPng?: Uint8Array;
}

export interface CaptureScreenshotOptions extends PixelDiffOptions {
  fullPage?: boolean;
}

export interface CdpPerformanceMetrics {
  layoutCount: number;
  recalcStyleCount: number;
  taskDuration: number;
  jsHeapUsedSize: number;
}

export interface FontAuditEntry {
  family: string;
  weight: string;
  style: string;
  status: string;
}

export interface ImageAuditEntry {
  src: string;
  complete: boolean;
  naturalWidth: number;
  naturalHeight: number;
  loaded: boolean;
}

export interface VideoAuditEntry {
  src: string;
  readyState: number;
  networkState: number;
  hasSource: boolean;
  ready: boolean;
  error: number | null;
}

export interface CdpLandingAudit {
  cdpSupported: boolean;
  metrics: CdpPerformanceMetrics | null;
  horizontalOverflow: {
    scrollWidth: number;
    clientWidth: number;
    overflowPx: number;
    passed: boolean;
  };
  fonts: {
    total: number;
    loaded: number;
    failed: number;
    families: string[];
    entries: FontAuditEntry[];
  };
  images: {
    total: number;
    broken: number;
    entries: ImageAuditEntry[];
  };
  videos: {
    total: number;
    missingSource: number;
    errored: number;
    ready: number;
    entries: VideoAuditEntry[];
  };
  passed: boolean;
  findings: string[];
}

export interface MotionAnimationSample {
  target: string;
  name: string;
  durationMs: number;
  easing: string;
  /** CSS properties animated by keyframes or transitions (kebab-case or camelCase). */
  properties: readonly string[];
  /** Animation play state (e.g. 'running', 'paused', 'finished', 'idle'). Defaults to 'running'. */
  playState?: string;
  /** Iteration count (e.g. Infinity for continuous CSS animations, 1 for one-shot). */
  iterations?: number;
  /** Origin of the sampled animation. */
  source?: 'waapi' | 'css-animation' | 'css-transition';
}

export interface MotionTeardownInput {
  reducedMotionActive: boolean;
  samples: readonly MotionAnimationSample[];
}

export interface MotionAnimationEntry {
  target: string;
  name: string;
  durationMs: number;
  easing: string;
  compositedOnly: boolean;
}

export interface MotionTeardownReport {
  reducedMotionActive: boolean;
  activeAnimations: MotionAnimationEntry[];
  nonCompositedTargets: string[];
  passed: boolean;
  findings: string[];
}

export interface ViewportAuditEntry {
  width: number;
  overflowPx: number;
  cdp: CdpLandingAudit;
  motion: MotionTeardownReport;
}

export interface MultiViewportAuditReport {
  passed: boolean;
  viewports: ViewportAuditEntry[];
  findings: string[];
}

const DEFAULT_PIXEL_THRESHOLD = 0.1;
const DEFAULT_MAX_MISMATCH_RATIO = 0.001;
const DEFAULT_AUDIT_WIDTHS = [390, 768, 1280] as const;

/** GPU-composited CSS properties that avoid layout reflow and main-thread repaint. */
const COMPOSITED_PROPERTIES = new Set([
  'transform',
  'translate',
  'rotate',
  'scale',
  'opacity',
  'filter',
  'backdrop-filter',
  'clip-path',
  'offset-distance',
  'offset-rotate',
  'offset-path',
]);

/** Properties that trigger layout/geometry recalculation (reflow) when animated. */
const LAYOUT_THRASHING_PROPERTIES = new Set([
  'width',
  'min-width',
  'max-width',
  'height',
  'min-height',
  'max-height',
  'top',
  'right',
  'bottom',
  'left',
  'inset',
  'inset-block',
  'inset-inline',
  'inset-block-start',
  'inset-block-end',
  'inset-inline-start',
  'inset-inline-end',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'margin-block',
  'margin-inline',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'padding-block',
  'padding-inline',
  'font-size',
  'line-height',
  'letter-spacing',
  'border-width',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'flex-basis',
  'gap',
  'row-gap',
  'column-gap',
  'grid-template-columns',
  'grid-template-rows',
  'all',
]);

/** Non-CSS metadata keys returned by `KeyframeEffect.getKeyframes()`. */
const WAAPI_KEYFRAME_META_KEYS = new Set(['offset', 'computed-offset', 'easing', 'composite']);

function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function normalizeCssProperty(property: string): string {
  return property
    .trim()
    .replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)
    .toLowerCase();
}

/**
 * Compare two PNG buffers pixel-by-pixel with `pixelmatch` and `pngjs`.
 * Handles dimension mismatches cleanly without throwing.
 */
export function comparePngBuffers(
  baseline: Uint8Array,
  candidate: Uint8Array,
  options: PixelDiffOptions = {},
): PixelDiffResult {
  const threshold = options.threshold ?? DEFAULT_PIXEL_THRESHOLD;
  const maxMismatchRatio = options.maxMismatchRatio ?? DEFAULT_MAX_MISMATCH_RATIO;
  const includeAA = options.includeAA ?? false;

  const basePng = PNG.sync.read(toBuffer(baseline));
  const candPng = PNG.sync.read(toBuffer(candidate));

  if (basePng.width !== candPng.width || basePng.height !== candPng.height) {
    const totalPixels = Math.max(basePng.width * basePng.height, candPng.width * candPng.height);
    return {
      passed: false,
      mismatchPixels: totalPixels,
      totalPixels,
      mismatchRatio: totalPixels > 0 ? 1 : 0,
      width: basePng.width,
      height: basePng.height,
      dimensionMismatch: true,
    };
  }

  const { width, height } = basePng;
  const totalPixels = width * height;
  const diff = new PNG({ width, height });

  const mismatchPixels = pixelmatch(basePng.data, candPng.data, diff.data, width, height, {
    threshold,
    includeAA,
  });

  const mismatchRatio = totalPixels === 0 ? 0 : mismatchPixels / totalPixels;
  const passed = mismatchRatio <= maxMismatchRatio;

  const result: PixelDiffResult = {
    passed,
    mismatchPixels,
    totalPixels,
    mismatchRatio,
    width,
    height,
    dimensionMismatch: false,
  };

  if (mismatchPixels > 0) {
    result.diffPng = PNG.sync.write(diff);
  }

  return result;
}

/**
 * Capture a PNG screenshot of `page` and compare it against `baselinePng`.
 */
export async function captureAndCompareScreenshot(
  page: Page,
  baselinePng: Uint8Array,
  options: CaptureScreenshotOptions = {},
): Promise<PixelDiffResult> {
  const { fullPage = true, threshold, maxMismatchRatio, includeAA } = options;
  const candidate = await page.screenshot({ fullPage, type: 'png' });
  const diffOptions: PixelDiffOptions = {};
  if (threshold !== undefined) diffOptions.threshold = threshold;
  if (maxMismatchRatio !== undefined) diffOptions.maxMismatchRatio = maxMismatchRatio;
  if (includeAA !== undefined) diffOptions.includeAA = includeAA;
  return comparePngBuffers(baselinePng, candidate, diffOptions);
}

async function readCdpMetrics(
  page: Page,
): Promise<{ cdpSupported: boolean; metrics: CdpPerformanceMetrics | null }> {
  try {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Performance.enable');
      const response = (await cdp.send('Performance.getMetrics')) as {
        metrics?: ReadonlyArray<{ name: string; value: number }>;
      };
      const metricMap = new Map<string, number>();
      for (const entry of response.metrics ?? []) {
        metricMap.set(entry.name, entry.value);
      }
      return {
        cdpSupported: true,
        metrics: {
          layoutCount: metricMap.get('LayoutCount') ?? 0,
          recalcStyleCount: metricMap.get('RecalcStyleCount') ?? 0,
          taskDuration: metricMap.get('TaskDuration') ?? 0,
          jsHeapUsedSize: metricMap.get('JSHeapUsedSize') ?? 0,
        },
      };
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  } catch {
    return { cdpSupported: false, metrics: null };
  }
}

/**
 * Inspect a landing page via Chrome DevTools Protocol (when running on Chromium)
 * plus DOM-level checks for horizontal overflow, web fonts, images, and videos.
 * Cleanly degrades with `cdpSupported: false` on WebKit and Firefox.
 */
export async function inspectLandingViaCdp(page: Page): Promise<CdpLandingAudit> {
  const { cdpSupported, metrics } = await readCdpMetrics(page);

  const domAudit = await page.evaluate(async () => {
    if (document.fonts && 'ready' in document.fonts) {
      await Promise.race([
        document.fonts.ready.catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    }

    const docEl = document.documentElement;
    const scrollWidth = docEl.scrollWidth;
    const clientWidth = docEl.clientWidth;
    const overflowPx = Math.max(0, scrollWidth - clientWidth);
    const horizontalOverflow = {
      scrollWidth,
      clientWidth,
      overflowPx,
      passed: scrollWidth <= clientWidth + 1,
    };

    const fontEntries: FontAuditEntry[] = [];
    const loadedFamilies = new Set<string>();
    let loadedFonts = 0;
    let failedFonts = 0;

    if (document.fonts && typeof document.fonts.forEach === 'function') {
      document.fonts.forEach((face) => {
        const family = face.family.replace(/^['"]|['"]$/g, '').trim();
        const status = face.status;
        fontEntries.push({
          family,
          weight: String(face.weight),
          style: face.style,
          status,
        });
        if (status === 'loaded') {
          loadedFonts += 1;
          if (family !== '') loadedFamilies.add(family);
        } else if (status === 'error') {
          failedFonts += 1;
        }
      });
    }

    const imageEntries: ImageAuditEntry[] = Array.from(document.querySelectorAll('img')).map(
      (img) => {
        const src = img.currentSrc || img.getAttribute('src')?.trim() || '';
        const complete = img.complete;
        const naturalWidth = img.naturalWidth;
        const naturalHeight = img.naturalHeight;
        return {
          src,
          complete,
          naturalWidth,
          naturalHeight,
          loaded: complete && naturalWidth > 0,
        };
      },
    );

    const videoEntries: VideoAuditEntry[] = Array.from(document.querySelectorAll('video')).map(
      (video) => {
        const sourceEl = video.querySelector('source[src]');
        const src =
          video.currentSrc ||
          video.getAttribute('src')?.trim() ||
          sourceEl?.getAttribute('src')?.trim() ||
          '';
        const readyState = video.readyState;
        const networkState = video.networkState;
        const error = video.error ? video.error.code : null;
        return {
          src,
          readyState,
          networkState,
          hasSource: src !== '',
          ready: readyState >= 1,
          error,
        };
      },
    );

    return {
      horizontalOverflow,
      fonts: {
        total: fontEntries.length,
        loaded: loadedFonts,
        failed: failedFonts,
        families: Array.from(loadedFamilies),
        entries: fontEntries,
      },
      images: {
        total: imageEntries.length,
        broken: imageEntries.filter((entry) => !entry.loaded).length,
        entries: imageEntries,
      },
      videos: {
        total: videoEntries.length,
        missingSource: videoEntries.filter((entry) => !entry.hasSource).length,
        errored: videoEntries.filter((entry) => entry.error !== null).length,
        ready: videoEntries.filter((entry) => entry.ready).length,
        entries: videoEntries,
      },
    };
  });

  const findings: string[] = [];

  if (!domAudit.horizontalOverflow.passed) {
    findings.push(
      `Horizontal overflow detected: scrollWidth (${domAudit.horizontalOverflow.scrollWidth}px) exceeds clientWidth (${domAudit.horizontalOverflow.clientWidth}px) by ${domAudit.horizontalOverflow.overflowPx}px.`,
    );
  }
  if (domAudit.fonts.failed > 0) {
    findings.push(`${domAudit.fonts.failed} web font(s) failed to load.`);
  }
  if (domAudit.images.broken > 0) {
    findings.push(`${domAudit.images.broken} image(s) failed to load (naturalWidth === 0).`);
  }
  if (domAudit.videos.missingSource > 0) {
    findings.push(`${domAudit.videos.missingSource} video element(s) are missing a source.`);
  }
  if (domAudit.videos.errored > 0) {
    findings.push(`${domAudit.videos.errored} video element(s) reported a media error.`);
  }

  return {
    cdpSupported,
    metrics,
    ...domAudit,
    passed: findings.length === 0,
    findings,
  };
}

/**
 * Pure evaluator for UX motion teardown samples.
 *
 * - Passes under normal motion when animations stay on GPU-composited properties
 *   or match Vision's allowlisted `story-rule` title rule (`border-bottom-color`).
 * - Flags non-composited and layout-thrashing animations (`width`, `height`, `top`, `left`, etc.).
 * - Fails under reduced motion if any active animation is still running with `durationMs > 1`.
 */
export function evaluateMotionTeardown(input: MotionTeardownInput): MotionTeardownReport {
  const { reducedMotionActive, samples } = input;
  const activeAnimations: MotionAnimationEntry[] = [];
  const nonCompositedSet = new Set<string>();
  const findings: string[] = [];

  for (const sample of samples) {
    const playState = sample.playState ?? 'running';
    if (playState !== 'running' || sample.durationMs <= 0) {
      continue;
    }

    const normalizedProps = Array.from(
      new Set(
        sample.properties
          .map(normalizeCssProperty)
          .filter((prop) => prop !== '' && !WAAPI_KEYFRAME_META_KEYS.has(prop)),
      ),
    );

    const trimmedName = sample.name.trim();
    const isStoryRule =
      trimmedName === 'story-rule' &&
      normalizedProps.every((prop) => prop === 'border-bottom-color');

    const layoutProps = normalizedProps.filter((prop) => LAYOUT_THRASHING_PROPERTIES.has(prop));
    const nonCompositedProps = normalizedProps.filter((prop) => !COMPOSITED_PROPERTIES.has(prop));
    const compositedOnly =
      normalizedProps.length === 0 ? !isStoryRule : nonCompositedProps.length === 0;

    activeAnimations.push({
      target: sample.target,
      name: trimmedName,
      durationMs: sample.durationMs,
      easing: sample.easing,
      compositedOnly,
    });

    if (reducedMotionActive && sample.durationMs > 1) {
      const kind =
        sample.iterations === Number.POSITIVE_INFINITY ? 'continuous animation' : 'animation';
      findings.push(
        `Reduced motion is active, but ${kind} "${trimmedName}" on ${sample.target} is still running (${sample.durationMs}ms).`,
      );
    }

    if (layoutProps.length > 0) {
      nonCompositedSet.add(sample.target);
      findings.push(
        `Layout-thrashing animation "${trimmedName}" on ${sample.target} animates non-composited properties (${layoutProps.join(', ')}).`,
      );
    } else if (!compositedOnly && !isStoryRule) {
      nonCompositedSet.add(sample.target);
      findings.push(
        `Non-composited animation "${trimmedName}" on ${sample.target} animates (${nonCompositedProps.join(', ')}).`,
      );
    }
  }

  const nonCompositedTargets = Array.from(nonCompositedSet);
  return {
    reducedMotionActive,
    activeAnimations,
    nonCompositedTargets,
    passed: findings.length === 0,
    findings,
  };
}

/**
 * Inspect `document.getAnimations()` and computed CSS animations/transitions across
 * `.story-page` and `.plp-page`, then evaluate motion compliance and compositing safety.
 */
export async function teardownLandingMotion(page: Page): Promise<MotionTeardownReport> {
  const input = await page.evaluate((layoutPropsList): MotionTeardownInput => {
    const roots = Array.from(document.querySelectorAll('.story-page, .plp-page'));
    const mediaReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dataMotionOff = roots.some((root) => root.getAttribute('data-motion') === 'off');
    const reducedMotionActive = mediaReduced || dataMotionOff;

    const describeElement = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const classes = Array.from(el.classList)
        .slice(0, 2)
        .map((cls) => `.${cls}`)
        .join('');
      return `${tag}${id}${classes}`;
    };

    const isWithinRoots = (el: Element): boolean => {
      if (roots.length === 0) return true;
      return roots.some((root) => root === el || root.contains(el));
    };

    const parseTimeMs = (raw: string): number => {
      const trimmed = raw.trim().toLowerCase();
      if (trimmed.endsWith('ms')) {
        const value = Number.parseFloat(trimmed.slice(0, -2));
        return Number.isFinite(value) ? value : 0;
      }
      if (trimmed.endsWith('s')) {
        const value = Number.parseFloat(trimmed.slice(0, -1));
        return Number.isFinite(value) ? value * 1000 : 0;
      }
      const value = Number.parseFloat(trimmed);
      return Number.isFinite(value) ? value : 0;
    };

    const parseIterations = (raw: string): number => {
      const trimmed = raw.trim().toLowerCase();
      if (trimmed === 'infinite') return Number.POSITIVE_INFINITY;
      const value = Number.parseFloat(trimmed);
      return Number.isFinite(value) ? value : 1;
    };

    const keyframesMap = new Map<string, string[]>();
    const visitRules = (rules: CSSRuleList): void => {
      for (let i = 0; i < rules.length; i += 1) {
        const rule = rules.item(i);
        if (!rule) continue;
        if (rule.type === CSSRule.KEYFRAMES_RULE) {
          const kfRule = rule as CSSKeyframesRule;
          const props = new Set<string>(keyframesMap.get(kfRule.name) ?? []);
          for (let j = 0; j < kfRule.cssRules.length; j += 1) {
            const frame = kfRule.cssRules.item(j) as CSSKeyframeRule | null;
            if (!frame) continue;
            for (let k = 0; k < frame.style.length; k += 1) {
              const prop = frame.style.item(k);
              if (prop) props.add(prop);
            }
          }
          keyframesMap.set(kfRule.name, Array.from(props));
        } else if ('cssRules' in rule) {
          const grouping = rule as CSSGroupingRule;
          if (grouping.cssRules) visitRules(grouping.cssRules);
        }
      }
    };

    for (let i = 0; i < document.styleSheets.length; i += 1) {
      const sheet = document.styleSheets.item(i);
      if (!sheet) continue;
      try {
        if (sheet.cssRules) visitRules(sheet.cssRules);
      } catch {
        // Cross-origin stylesheet; skip gracefully.
      }
    }

    const layoutTransitionProps = new Set(layoutPropsList);
    const samples: MotionAnimationSample[] = [];
    const seenByElement = new Map<Element, Set<string>>();

    const markSeen = (el: Element, key: string): void => {
      let bucket = seenByElement.get(el);
      if (!bucket) {
        bucket = new Set<string>();
        seenByElement.set(el, bucket);
      }
      bucket.add(key);
    };

    const hasSeen = (el: Element, key: string): boolean => {
      return seenByElement.get(el)?.has(key) ?? false;
    };

    if (typeof document.getAnimations === 'function') {
      const ignoredMeta = new Set(['offset', 'computedOffset', 'easing', 'composite']);
      for (const anim of document.getAnimations()) {
        const effect = anim.effect;
        if (!effect || !('target' in effect)) continue;
        const kfEffect = effect as KeyframeEffect;
        const targetEl = kfEffect.target;
        if (!(targetEl instanceof Element) || !isWithinRoots(targetEl)) continue;

        const target = describeElement(targetEl);
        const cssAnimName =
          'animationName' in anim && typeof anim.animationName === 'string'
            ? anim.animationName
            : null;
        const cssTransProp =
          'transitionProperty' in anim && typeof anim.transitionProperty === 'string'
            ? anim.transitionProperty
            : null;
        const name =
          cssAnimName ?? (cssTransProp ? `transition:${cssTransProp}` : anim.id || 'waapi');

        const propSet = new Set<string>();
        if (typeof kfEffect.getKeyframes === 'function') {
          for (const frame of kfEffect.getKeyframes()) {
            for (const key of Object.keys(frame)) {
              if (!ignoredMeta.has(key) && frame[key] !== undefined) {
                propSet.add(key);
              }
            }
          }
        }
        if (propSet.size === 0 && cssAnimName) {
          for (const prop of keyframesMap.get(cssAnimName) ?? []) {
            propSet.add(prop);
          }
        }
        if (propSet.size === 0 && cssTransProp) {
          propSet.add(cssTransProp);
        }

        const computedTiming = kfEffect.getComputedTiming();
        const timing = kfEffect.getTiming();
        const durationMs =
          typeof computedTiming.duration === 'number' && Number.isFinite(computedTiming.duration)
            ? computedTiming.duration
            : 0;
        const iterations = typeof timing.iterations === 'number' ? timing.iterations : 1;
        const easing = typeof timing.easing === 'string' ? timing.easing : 'linear';

        if (cssAnimName || cssTransProp) {
          markSeen(targetEl, name);
        }

        samples.push({
          target,
          name,
          durationMs,
          easing,
          properties: Array.from(propSet),
          playState: anim.playState,
          iterations,
          source: cssAnimName ? 'css-animation' : cssTransProp ? 'css-transition' : 'waapi',
        });
      }
    }

    const elements: Element[] = [];
    const scopes = roots.length > 0 ? roots : document.body ? [document.body] : [];
    for (const scope of scopes) {
      elements.push(scope);
      const descendants = scope.querySelectorAll('*');
      for (let i = 0; i < descendants.length; i += 1) {
        const node = descendants.item(i);
        if (node) elements.push(node);
      }
    }

    for (const el of elements) {
      const style = getComputedStyle(el);
      const target = describeElement(el);

      const animNames = style.animationName.split(',').map((item) => item.trim());
      const animDurations = style.animationDuration.split(',').map((item) => item.trim());
      const animEasings = style.animationTimingFunction.split(',').map((item) => item.trim());
      const animIterations = style.animationIterationCount.split(',').map((item) => item.trim());
      const animPlayStates = style.animationPlayState.split(',').map((item) => item.trim());

      for (let i = 0; i < animNames.length; i += 1) {
        const name = animNames[i] ?? '';
        if (name === '' || name === 'none') continue;
        const durationMs = parseTimeMs(animDurations[i % animDurations.length] ?? '0s');
        if (durationMs <= 0) continue;
        if (hasSeen(el, name)) continue;
        markSeen(el, name);

        samples.push({
          target,
          name,
          durationMs,
          easing: animEasings[i % animEasings.length] ?? 'ease',
          properties: keyframesMap.get(name) ?? [],
          playState: animPlayStates[i % animPlayStates.length] ?? 'running',
          iterations: parseIterations(animIterations[i % animIterations.length] ?? '1'),
          source: 'css-animation',
        });
      }

      const transProps = style.transitionProperty
        .split(',')
        .map((item) => item.trim().toLowerCase());
      const transDurations = style.transitionDuration.split(',').map((item) => item.trim());
      const transEasings = style.transitionTimingFunction.split(',').map((item) => item.trim());

      for (let i = 0; i < transProps.length; i += 1) {
        const prop = transProps[i] ?? '';
        if (prop === '' || prop === 'none') continue;
        const durationMs = parseTimeMs(transDurations[i % transDurations.length] ?? '0s');
        if (durationMs <= 0) continue;
        if (!layoutTransitionProps.has(prop)) continue;
        const name = `transition:${prop}`;
        if (hasSeen(el, name)) continue;
        markSeen(el, name);

        samples.push({
          target,
          name,
          durationMs,
          easing: transEasings[i % transEasings.length] ?? 'ease',
          properties: [prop],
          playState: 'running',
          iterations: 1,
          source: 'css-transition',
        });
      }
    }

    return { reducedMotionActive, samples };
  }, Array.from(LAYOUT_THRASHING_PROPERTIES));

  return evaluateMotionTeardown(input);
}

/**
 * Audit a landing page across responsive viewport widths (defaults to `[390, 768, 1280]`),
 * combining CDP performance/asset/overflow checks with UX motion teardown at each width.
 */
export async function auditLandingAcrossViewports(
  page: Page,
  widths: readonly number[] = DEFAULT_AUDIT_WIDTHS,
): Promise<MultiViewportAuditReport> {
  if (widths.length === 0) {
    return {
      passed: false,
      viewports: [],
      findings: ['No viewport widths were provided for the audit.'],
    };
  }

  const originalViewport = page.viewportSize();
  const height = originalViewport?.height ?? 900;
  const viewports: ViewportAuditEntry[] = [];
  const findings: string[] = [];

  try {
    for (const width of widths) {
      await page.setViewportSize({ width, height });
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            } else {
              resolve();
            }
          }),
      );

      const cdp = await inspectLandingViaCdp(page);
      const motion = await teardownLandingMotion(page);
      const overflowPx = cdp.horizontalOverflow.overflowPx;

      for (const finding of cdp.findings) {
        findings.push(`[${width}px] ${finding}`);
      }
      for (const finding of motion.findings) {
        findings.push(`[${width}px] ${finding}`);
      }

      viewports.push({ width, overflowPx, cdp, motion });
    }
  } finally {
    if (originalViewport) {
      await page.setViewportSize(originalViewport).catch(() => undefined);
    }
  }

  return {
    passed: findings.length === 0,
    viewports,
    findings,
  };
}
