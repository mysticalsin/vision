import type { LandingArchetype, LandingCustomer } from '@vision/core';
import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from './useSmoothScroll';

export interface AmbientStageCanvasProps {
  customer: LandingCustomer;
  archetype: LandingArchetype;
  anonymized: boolean;
  enabled: boolean;
  className?: string;
}

interface PaletteConfig {
  base: [number, number, number];
  mid: [number, number, number];
  accent: [number, number, number];
  lightMode: number;
}

interface ArchetypeShaderConfig {
  mode: number;
  speed: number;
  intensity: number;
}

const ARCHETYPE_SHADER: Readonly<Record<LandingArchetype, ArchetypeShaderConfig>> = {
  'cinematic-screening': { mode: 0, speed: 0.14, intensity: 0.52 },
  'editorial-dossier': { mode: 1, speed: 0.1, intensity: 0.36 },
  'executive-brief': { mode: 2, speed: 0.08, intensity: 0.3 },
  'kinetic-showcase': { mode: 3, speed: 0.19, intensity: 0.6 },
  'minimal-atelier': { mode: 4, speed: 0.06, intensity: 0.2 },
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

function paletteFor(customer: LandingCustomer, anonymized: boolean): PaletteConfig {
  if (anonymized) {
    return {
      base: hexToRgb('#F5F2EB'),
      mid: hexToRgb('#E2DACB'),
      accent: hexToRgb('#7A4E1D'),
      lightMode: 1,
    };
  }
  if (customer === 'amaris') {
    return {
      base: hexToRgb('#0E0E10'),
      mid: hexToRgb('#1C2567'),
      accent: hexToRgb('#FFDD77'),
      lightMode: 0,
    };
  }
  return {
    base: hexToRgb('#17121A'),
    mid: hexToRgb('#6600AE'),
    accent: hexToRgb('#F8F060'),
    lightMode: 0,
  };
}

function supportsWebGL(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  return (
    typeof window.WebGL2RenderingContext !== 'undefined' ||
    typeof window.WebGLRenderingContext !== 'undefined'
  );
}

const VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Architectural velvet lightfield shader: domain-warped low-frequency caustics,
 * archetype-specific beam geometry, and micro-dithering to eliminate dark-surface banding.
 */
const FRAGMENT_SHADER = `
precision mediump float;

varying vec2 vUv;

uniform float uTime;
uniform vec2 uResolution;
uniform vec3 uBase;
uniform vec3 uMid;
uniform vec3 uAccent;
uniform float uIntensity;
uniform float uMode;
uniform float uLightMode;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    value += amp * noise(p);
    p = rot * p * 1.92 + vec2(1.3, 0.7);
    amp *= 0.5;
  }
  return value;
}

void main() {
  vec2 aspect = vec2(max(uResolution.x / max(uResolution.y, 1.0), 0.5), 1.0);
  vec2 p = (vUv - 0.5) * aspect;
  float t = uTime;

  vec2 warp = vec2(
    fbm(p * 1.35 + vec2(t * 0.45, -t * 0.25)),
    fbm(p * 1.45 + vec2(-t * 0.30, t * 0.40) + 3.1)
  );
  float field = fbm(p * 1.6 + warp * 0.85 + vec2(t * 0.12, -t * 0.08));
  float caustic = smoothstep(0.42, 0.82, field);

  float veil = 0.0;
  float glint = 0.0;

  if (uMode < 0.5) {
    // Cinematic screening: diagonal upper-right projector bloom + velvet fold
    float beam = exp(-pow((p.x * 0.72 - p.y * 0.55 - 0.22), 2.0) * 3.8);
    float dome = exp(-length(p - vec2(0.32, 0.24)) * 2.1);
    veil = (beam * 0.55 + dome * 0.65) * (0.65 + 0.55 * caustic);
    glint = smoothstep(0.66, 0.92, field) * beam * 0.24;
  } else if (uMode < 1.5) {
    // Editorial dossier: architectural horizontal silk band
    float band = exp(-pow(p.y - 0.14 + (warp.x - 0.5) * 0.24, 2.0) * 6.0);
    veil = band * (0.55 + 0.5 * caustic) * 0.72;
    glint = smoothstep(0.70, 0.94, field) * band * 0.18;
  } else if (uMode < 2.5) {
    // Executive brief: disciplined vertical column of calm light
    float col = exp(-pow(p.x - 0.36, 2.0) * 4.5) * exp(-pow(p.y - 0.08, 2.0) * 2.4);
    veil = col * (0.6 + 0.4 * caustic) * 0.7;
    glint = smoothstep(0.72, 0.94, field) * col * 0.15;
  } else if (uMode < 3.5) {
    // Kinetic showcase: dual-harmonic liquid silk wave with sharp highlight ridge
    float ridge = sin(p.x * 2.8 + warp.y * 3.4 - t * 1.2) * 0.5 + 0.5;
    float radial = exp(-length(p - vec2(0.18, 0.10)) * 1.65);
    veil = radial * (0.5 + 0.6 * ridge * caustic);
    glint = pow(ridge, 3.0) * radial * smoothstep(0.54, 0.88, field) * 0.30;
  } else {
    // Minimal atelier: serene atmospheric vignette
    float calm = exp(-length(p - vec2(0.24, 0.22)) * 2.3);
    veil = calm * (0.55 + 0.35 * field) * 0.55;
    glint = smoothstep(0.76, 0.96, field) * calm * 0.10;
  }

  float edgeFade = smoothstep(1.25, 0.18, length(p));
  veil *= edgeFade * uIntensity;
  glint *= edgeFade * uIntensity;

  vec3 color = mix(uBase, uMid, clamp(veil, 0.0, 0.62));
  float accentMix = uLightMode > 0.5 ? glint * 0.22 : glint * 0.42;
  color = mix(color, uAccent, clamp(accentMix, 0.0, 0.22));

  // Subtle film-grain dithering removes 8-bit gradient banding on dark OLED panels.
  float grain = (hash(gl_FragCoord.xy + fract(t) * 19.0) - 0.5) * 0.012;
  color = clamp(color + grain, 0.0, 1.0);

  // Soft bottom fade into page ground so the hero blends seamlessly into body sections.
  float alpha = smoothstep(0.0, 0.32, vUv.y);
  gl_FragColor = vec4(color, alpha * 0.94);
}
`;

/**
 * Lazy-loaded Three.js WebGL ambient stage rendered strictly behind the hero.
 * Falls back transparently to the pure CSS backdrop when reduced motion is active,
 * WebGL is unavailable, or inside jsdom/SSR.
 */
export function AmbientStageCanvas({
  customer,
  archetype,
  anonymized,
  enabled,
  className,
}: AmbientStageCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reducedMotion = useReducedMotion();
  const [webglActive, setWebglActive] = useState(false);

  const shouldRenderWebGL = enabled && !reducedMotion && supportsWebGL();

  useEffect(() => {
    if (!shouldRenderWebGL) {
      setWebglActive(false);
      return;
    }

    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    let cancelled = false;
    let rafId: number | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let onWindowResize: (() => void) | null = null;
    let onVisibilityChange: (() => void) | null = null;
    let disposeResources: (() => void) | null = null;

    const palette = paletteFor(customer, anonymized);
    const shaderConfig = ARCHETYPE_SHADER[archetype];

    void import('three')
      .then((THREE) => {
        if (cancelled) return;

        let renderer: InstanceType<typeof THREE.WebGLRenderer>;
        try {
          renderer = new THREE.WebGLRenderer({
            canvas,
            alpha: true,
            antialias: false,
            depth: false,
            stencil: false,
            powerPreference: 'low-power',
          });
        } catch {
          setWebglActive(false);
          return;
        }

        const scene = new THREE.Scene();
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        const geometry = new THREE.PlaneGeometry(2, 2);

        const uniforms = {
          uTime: { value: 0 },
          uResolution: { value: new THREE.Vector2(1, 1) },
          uBase: { value: new THREE.Vector3(...palette.base) },
          uMid: { value: new THREE.Vector3(...palette.mid) },
          uAccent: { value: new THREE.Vector3(...palette.accent) },
          uIntensity: { value: shaderConfig.intensity },
          uMode: { value: shaderConfig.mode },
          uLightMode: { value: palette.lightMode },
        };

        const material = new THREE.ShaderMaterial({
          vertexShader: VERTEX_SHADER,
          fragmentShader: FRAGMENT_SHADER,
          uniforms,
          transparent: true,
          depthWrite: false,
          depthTest: false,
        });

        const mesh = new THREE.Mesh(geometry, material);
        scene.add(mesh);

        const syncSize = () => {
          const width = Math.max(host.clientWidth, 1);
          const height = Math.max(host.clientHeight, 1);
          const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
          renderer.setPixelRatio(dpr);
          renderer.setSize(width, height, false);
          uniforms.uResolution.value.set(width * dpr, height * dpr);
        };

        syncSize();

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(syncSize);
          resizeObserver.observe(host);
        } else {
          onWindowResize = syncSize;
          window.addEventListener('resize', syncSize);
        }

        let elapsed = 0;
        let lastFrame = performance.now();

        const renderFrame = (now: number) => {
          if (cancelled || document.hidden) {
            rafId = null;
            return;
          }
          const deltaSec = Math.min((now - lastFrame) / 1000, 0.1);
          lastFrame = now;
          elapsed += deltaSec * shaderConfig.speed;
          uniforms.uTime.value = elapsed;
          renderer.render(scene, camera);
          rafId = requestAnimationFrame(renderFrame);
        };

        const startLoop = () => {
          if (!cancelled && !document.hidden && rafId === null) {
            lastFrame = performance.now();
            rafId = requestAnimationFrame(renderFrame);
          }
        };

        onVisibilityChange = () => {
          if (document.hidden) {
            if (rafId !== null) {
              cancelAnimationFrame(rafId);
              rafId = null;
            }
          } else {
            startLoop();
          }
        };

        document.addEventListener('visibilitychange', onVisibilityChange);
        disposeResources = () => {
          geometry.dispose();
          material.dispose();
          renderer.dispose();
        };

        setWebglActive(true);
        startLoop();
      })
      .catch(() => {
        if (!cancelled) setWebglActive(false);
      });

    return () => {
      cancelled = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      if (onWindowResize) {
        window.removeEventListener('resize', onWindowResize);
      }
      if (onVisibilityChange) {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (disposeResources) {
        disposeResources();
      }
    };
  }, [anonymized, archetype, customer, shouldRenderWebGL]);

  return (
    <div
      ref={hostRef}
      className={className ? `plp-ambient ${className}` : 'plp-ambient'}
      aria-hidden="true"
      data-ambient-mode={archetype}
      data-ambient-engine={webglActive ? 'webgl' : 'css'}
    >
      {shouldRenderWebGL ? <canvas ref={canvasRef} className="plp-ambient-canvas" /> : null}
    </div>
  );
}
