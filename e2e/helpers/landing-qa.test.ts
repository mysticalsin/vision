import { describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';
import { PNG } from 'pngjs';
import {
  auditLandingAcrossViewports,
  captureAndCompareScreenshot,
  comparePngBuffers,
  evaluateMotionTeardown,
  inspectLandingViaCdp,
  type MotionTeardownInput,
} from './landing-qa.js';

type Rgba = readonly [number, number, number, number];

function makePngBuffer(
  width: number,
  height: number,
  fill: Rgba,
  rect?: { x: number; y: number; w: number; h: number; color: Rgba },
): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (width * y + x) << 2;
      const inRect =
        rect !== undefined &&
        x >= rect.x &&
        x < rect.x + rect.w &&
        y >= rect.y &&
        y < rect.y + rect.h;
      const color = inRect ? rect.color : fill;
      png.data[idx] = color[0];
      png.data[idx + 1] = color[1];
      png.data[idx + 2] = color[2];
      png.data[idx + 3] = color[3];
    }
  }
  return PNG.sync.write(png);
}

const MANTU_PAPER: Rgba = [23, 18, 26, 255];
const MANTU_HIGHLIGHT: Rgba = [248, 240, 96, 255];

describe('comparePngBuffers', () => {
  it('passes for identical PNG buffers with zero mismatch', () => {
    const baseline = makePngBuffer(24, 24, MANTU_PAPER);
    const candidate = makePngBuffer(24, 24, MANTU_PAPER);

    const result = comparePngBuffers(baseline, candidate);

    expect(result.passed).toBe(true);
    expect(result.mismatchPixels).toBe(0);
    expect(result.totalPixels).toBe(24 * 24);
    expect(result.mismatchRatio).toBe(0);
    expect(result.width).toBe(24);
    expect(result.height).toBe(24);
    expect(result.dimensionMismatch).toBe(false);
    expect(result.diffPng).toBeUndefined();
  });

  it('fails when altered pixels exceed maxMismatchRatio and returns a valid non-empty diffPng', () => {
    const baseline = makePngBuffer(20, 20, MANTU_PAPER);
    const candidate = makePngBuffer(20, 20, MANTU_PAPER, {
      x: 4,
      y: 4,
      w: 4,
      h: 4,
      color: MANTU_HIGHLIGHT,
    });

    const result = comparePngBuffers(baseline, candidate, {
      threshold: 0.1,
      maxMismatchRatio: 0.01,
    });

    expect(result.passed).toBe(false);
    expect(result.dimensionMismatch).toBe(false);
    expect(result.totalPixels).toBe(400);
    expect(result.mismatchPixels).toBeGreaterThanOrEqual(16);
    expect(result.mismatchRatio).toBeGreaterThan(0.01);
    expect(result.diffPng).toBeDefined();
    expect(result.diffPng?.byteLength).toBeGreaterThan(0);

    const decodedDiff = PNG.sync.read(Buffer.from(result.diffPng!));
    expect(decodedDiff.width).toBe(20);
    expect(decodedDiff.height).toBe(20);
  });

  it('passes when minor alteration stays within maxMismatchRatio and handles Uint8Array slices', () => {
    const baseline = makePngBuffer(20, 20, MANTU_PAPER);
    const candidate = makePngBuffer(20, 20, MANTU_PAPER, {
      x: 2,
      y: 2,
      w: 2,
      h: 2,
      color: MANTU_HIGHLIGHT,
    });

    const padded = new Uint8Array(candidate.byteLength + 8);
    padded.set(candidate, 4);
    const slice = padded.subarray(4, 4 + candidate.byteLength);

    const result = comparePngBuffers(new Uint8Array(baseline), slice, {
      maxMismatchRatio: 0.05,
    });

    expect(result.passed).toBe(true);
    expect(result.mismatchPixels).toBeGreaterThan(0);
    expect(result.mismatchRatio).toBeLessThanOrEqual(0.05);
    expect(result.diffPng).toBeDefined();
  });

  it('handles mismatched dimensions gracefully without throwing', () => {
    const baseline = makePngBuffer(20, 20, MANTU_PAPER);
    const candidate = makePngBuffer(28, 16, MANTU_PAPER);

    const result = comparePngBuffers(baseline, candidate);

    expect(result.dimensionMismatch).toBe(true);
    expect(result.passed).toBe(false);
    expect(result.width).toBe(20);
    expect(result.height).toBe(20);
    expect(result.mismatchRatio).toBe(1);
    expect(result.diffPng).toBeUndefined();
  });
});

describe('captureAndCompareScreenshot', () => {
  it('captures a PNG screenshot from the page and compares against baseline', async () => {
    const baseline = makePngBuffer(16, 16, MANTU_PAPER);
    const screenshot = vi.fn().mockResolvedValue(baseline);
    const fakePage = { screenshot } as unknown as Page;

    const result = await captureAndCompareScreenshot(fakePage, baseline, {
      fullPage: false,
      threshold: 0.05,
      maxMismatchRatio: 0,
    });

    expect(screenshot).toHaveBeenCalledWith({ fullPage: false, type: 'png' });
    expect(result.passed).toBe(true);
    expect(result.mismatchPixels).toBe(0);
  });
});

describe('evaluateMotionTeardown', () => {
  it('passes under normal motion with GPU-composited properties and Vision story-rule', () => {
    const report = evaluateMotionTeardown({
      reducedMotionActive: false,
      samples: [
        {
          target: 'h1.story-title',
          name: 'story-rule',
          durationMs: 700,
          easing: 'ease-out',
          properties: ['borderBottomColor'],
          playState: 'running',
          iterations: 1,
        },
        {
          target: 'section.plp-hero',
          name: 'hero-reveal',
          durationMs: 550,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          properties: ['transform', 'opacity'],
          playState: 'running',
          iterations: 1,
        },
        {
          target: 'div.plp-stage',
          name: 'veil-open',
          durationMs: 420,
          easing: 'ease-out',
          properties: ['clipPath', 'filter'],
          playState: 'running',
          iterations: 1,
        },
      ],
    });

    expect(report.passed).toBe(true);
    expect(report.reducedMotionActive).toBe(false);
    expect(report.nonCompositedTargets).toEqual([]);
    expect(report.findings).toEqual([]);
    expect(report.activeAnimations).toHaveLength(3);
    expect(report.activeAnimations[1]?.compositedOnly).toBe(true);
    expect(report.activeAnimations[2]?.compositedOnly).toBe(true);
  });

  it('fails under reduced motion when active or continuous animations exceed 1ms', () => {
    const report = evaluateMotionTeardown({
      reducedMotionActive: true,
      samples: [
        {
          target: 'div.plp-marquee',
          name: 'marquee-loop',
          durationMs: 12000,
          easing: 'linear',
          properties: ['transform'],
          playState: 'running',
          iterations: Number.POSITIVE_INFINITY,
        },
        {
          target: 'h1.story-title',
          name: 'story-rule',
          durationMs: 700,
          easing: 'ease-out',
          properties: ['border-bottom-color'],
          playState: 'running',
          iterations: 1,
        },
      ],
    });

    expect(report.passed).toBe(false);
    expect(report.reducedMotionActive).toBe(true);
    expect(report.activeAnimations).toHaveLength(2);
    expect(report.findings.join('\n')).toContain('continuous animation "marquee-loop"');
    expect(report.findings.join('\n')).toContain('animation "story-rule"');
  });

  it('passes under reduced motion when animations are stopped, finished, or clamped to <= 1ms', () => {
    const report = evaluateMotionTeardown({
      reducedMotionActive: true,
      samples: [
        {
          target: 'h1.story-title',
          name: 'story-rule',
          durationMs: 0.01,
          easing: 'ease-out',
          properties: ['border-bottom-color'],
          playState: 'running',
          iterations: 1,
        },
        {
          target: 'section.plp-hero',
          name: 'hero-reveal',
          durationMs: 600,
          easing: 'ease-out',
          properties: ['transform', 'opacity'],
          playState: 'finished',
          iterations: 1,
        },
        {
          target: 'div.plp-ambient',
          name: 'ambient-drift',
          durationMs: 4000,
          easing: 'linear',
          properties: ['transform'],
          playState: 'paused',
          iterations: Number.POSITIVE_INFINITY,
        },
      ],
    });

    expect(report.passed).toBe(true);
    expect(report.findings).toEqual([]);
  });

  it('flags non-composited layout-thrashing animations (width, height, top, left)', () => {
    const report = evaluateMotionTeardown({
      reducedMotionActive: false,
      samples: [
        {
          target: 'div.plp-drawer',
          name: 'drawer-expand',
          durationMs: 320,
          easing: 'ease',
          properties: ['width', 'height'],
          playState: 'running',
        },
        {
          target: 'span.plp-cursor',
          name: 'cursor-glide',
          durationMs: 240,
          easing: 'ease-out',
          properties: ['top', 'left'],
          playState: 'running',
        },
        {
          target: 'h1.story-title',
          name: 'story-rule',
          durationMs: 700,
          easing: 'ease-out',
          properties: ['width'],
          playState: 'running',
        },
      ],
    });

    expect(report.passed).toBe(false);
    expect(report.nonCompositedTargets).toEqual([
      'div.plp-drawer',
      'span.plp-cursor',
      'h1.story-title',
    ]);
    expect(report.activeAnimations.every((anim) => !anim.compositedOnly)).toBe(true);
    expect(report.findings).toHaveLength(3);
    expect(report.findings[0]).toContain('width, height');
    expect(report.findings[1]).toContain('top, left');
    expect(report.findings[2]).toContain('width');
  });
});

describe('inspectLandingViaCdp and auditLandingAcrossViewports', () => {
  const cleanDomAudit = {
    horizontalOverflow: {
      scrollWidth: 1280,
      clientWidth: 1280,
      overflowPx: 0,
      passed: true,
    },
    fonts: {
      total: 1,
      loaded: 1,
      failed: 0,
      families: ['Space Grotesk'],
      entries: [{ family: 'Space Grotesk', weight: '600', style: 'normal', status: 'loaded' }],
    },
    images: {
      total: 1,
      broken: 0,
      entries: [
        {
          src: '/brand/symbol-white.png',
          complete: true,
          naturalWidth: 120,
          naturalHeight: 120,
          loaded: true,
        },
      ],
    },
    videos: {
      total: 1,
      missingSource: 0,
      errored: 0,
      ready: 1,
      entries: [
        {
          src: '/landings/mantu.mp4',
          readyState: 4,
          networkState: 1,
          hasSource: true,
          ready: true,
          error: null,
        },
      ],
    },
  };

  it('reads CDP performance metrics when Chromium CDP is supported and detaches the session', async () => {
    const detach = vi.fn().mockResolvedValue(undefined);
    const send = vi.fn(async (method: string) => {
      if (method === 'Performance.getMetrics') {
        return {
          metrics: [
            { name: 'LayoutCount', value: 4 },
            { name: 'RecalcStyleCount', value: 12 },
            { name: 'TaskDuration', value: 0.042 },
            { name: 'JSHeapUsedSize', value: 8_400_000 },
          ],
        };
      }
      return {};
    });

    const fakePage = {
      context: () => ({
        newCDPSession: vi.fn().mockResolvedValue({ send, detach }),
      }),
      evaluate: vi.fn().mockResolvedValue(cleanDomAudit),
    } as unknown as Page;

    const audit = await inspectLandingViaCdp(fakePage);

    expect(audit.cdpSupported).toBe(true);
    expect(audit.metrics).toEqual({
      layoutCount: 4,
      recalcStyleCount: 12,
      taskDuration: 0.042,
      jsHeapUsedSize: 8_400_000,
    });
    expect(audit.passed).toBe(true);
    expect(audit.findings).toEqual([]);
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it('degrades cleanly with cdpSupported: false on WebKit/Firefox while flagging DOM defects', async () => {
    const fakePage = {
      context: () => ({
        newCDPSession: vi
          .fn()
          .mockRejectedValue(new Error('CDP Session is only available in Chromium')),
      }),
      evaluate: vi.fn().mockResolvedValue({
        ...cleanDomAudit,
        horizontalOverflow: {
          scrollWidth: 420,
          clientWidth: 390,
          overflowPx: 30,
          passed: false,
        },
        images: {
          total: 1,
          broken: 1,
          entries: [
            {
              src: '/broken.png',
              complete: true,
              naturalWidth: 0,
              naturalHeight: 0,
              loaded: false,
            },
          ],
        },
      }),
    } as unknown as Page;

    const audit = await inspectLandingViaCdp(fakePage);

    expect(audit.cdpSupported).toBe(false);
    expect(audit.metrics).toBeNull();
    expect(audit.passed).toBe(false);
    expect(audit.findings.join('\n')).toContain('Horizontal overflow');
    expect(audit.findings.join('\n')).toContain('image(s) failed to load');
  });

  it('audits default [390, 768, 1280] viewports and restores original viewport size', async () => {
    const setViewportSize = vi.fn().mockResolvedValue(undefined);
    const cleanMotion: MotionTeardownInput = {
      reducedMotionActive: false,
      samples: [
        {
          target: 'h1.story-title',
          name: 'story-rule',
          durationMs: 700,
          easing: 'ease-out',
          properties: ['border-bottom-color'],
          playState: 'running',
        },
      ],
    };

    let evalCount = 0;
    const evaluate = vi.fn(async () => {
      evalCount += 1;
      const step = (evalCount - 1) % 3;
      if (step === 0) return undefined; // rAF settle
      if (step === 1) return cleanDomAudit; // inspectLandingViaCdp
      return cleanMotion; // teardownLandingMotion
    });

    const fakePage = {
      viewportSize: () => ({ width: 1440, height: 900 }),
      setViewportSize,
      context: () => ({
        newCDPSession: vi.fn().mockRejectedValue(new Error('WebKit')),
      }),
      evaluate,
    } as unknown as Page;

    const report = await auditLandingAcrossViewports(fakePage);

    expect(report.passed).toBe(true);
    expect(report.findings).toEqual([]);
    expect(report.viewports.map((v) => v.width)).toEqual([390, 768, 1280]);
    expect(report.viewports.every((v) => v.overflowPx === 0)).toBe(true);
    expect(setViewportSize).toHaveBeenNthCalledWith(1, { width: 390, height: 900 });
    expect(setViewportSize).toHaveBeenNthCalledWith(2, { width: 768, height: 900 });
    expect(setViewportSize).toHaveBeenNthCalledWith(3, { width: 1280, height: 900 });
    expect(setViewportSize).toHaveBeenLastCalledWith({ width: 1440, height: 900 });
  });
});
