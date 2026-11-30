import { describe, expect, it } from 'vitest';
import {
  DESIGN_LICENSE_EXCLUSIONS,
  DESIGN_RUNTIME_STACK,
  DESIGN_SKILLS_REGISTRY,
  buildDesignSkillsPromptSection,
  buildImpeccableCritiqueRubricSection,
  designEngineSummary,
} from '../index.js';
import {
  buildCritiquePrompt,
  buildLandingPrompt,
  synthesizePersonalizedLanding,
} from './landing-design-engine.js';

const FORBIDDEN_PERSONAS = ['Art Director', 'Visual Critic', 'UX Architect', 'Frontend Builder'];

describe('DESIGN_SKILLS_REGISTRY', () => {
  it('registers all 5 active permissively-licensed design skills with Apache-2.0 or MIT SPDX licenses', () => {
    expect(DESIGN_SKILLS_REGISTRY).toHaveLength(5);

    const expected = [
      { id: 'frontend-design', repo: 'anthropics/skills', license: 'Apache-2.0' },
      { id: 'web-design-guidelines', repo: 'vercel-labs/agent-skills', license: 'MIT' },
      { id: 'ui-ux-pro-max', repo: 'nextlevelbuilder/ui-ux-pro-max-skill', license: 'MIT' },
      { id: 'impeccable', repo: 'pbakaus/impeccable', license: 'Apache-2.0' },
      { id: 'motion-replica', repo: 'ishaankalra2103/creative-skills', license: 'MIT' },
    ] as const;

    for (const item of expected) {
      const skill = DESIGN_SKILLS_REGISTRY.find((entry) => entry.id === item.id);
      expect(skill).toBeDefined();
      expect(skill?.license).toBe(item.license);
      expect(['Apache-2.0', 'MIT']).toContain(skill?.license);
      expect(skill?.repo).toContain(item.repo);
      expect(skill?.corePrinciples.length).toBeGreaterThanOrEqual(4);
      expect(skill?.antiPatternBans.length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('DESIGN_RUNTIME_STACK & DESIGN_LICENSE_EXCLUSIONS', () => {
  it('documents permissive runtime libraries, QA toolchain, and clean-room recon patterns', () => {
    const names = new Set(DESIGN_RUNTIME_STACK.map((entry) => entry.name));

    // Installed permissive runtime libraries
    for (const lib of ['motion', 'lenis', 'three']) {
      const entry = DESIGN_RUNTIME_STACK.find((item) => item.name === lib);
      expect(entry).toBeDefined();
      expect(entry?.category).toBe('runtime-library');
      expect(entry?.license).toBe('MIT');
      expect(entry?.status).toBe('installed');
    }

    // Visual & motion QA toolchain
    for (const qaTool of [
      'Playwright',
      'Chrome DevTools Protocol',
      'pixelmatch',
      'pngjs',
      'Chromatic',
      'UX Motion Teardown',
    ]) {
      expect(names.has(qaTool)).toBe(true);
    }

    // Multi-stage recon & artifact architecture patterns
    for (const pattern of [
      'UI Clone Skills',
      'MIMIC',
      'Mirrorframe',
      'Morph',
      'True Web Clone',
      'Ditto',
      'Site Deep Clone',
      'Browser Use',
      'Agent Browser',
      'Crawl4AI',
    ]) {
      expect(names.has(pattern)).toBe(true);
    }
  });

  it('explicitly documents excluded repositories and non-permissive or CSP-blocked dependencies', () => {
    const lotfb = DESIGN_LICENSE_EXCLUSIONS.find((e) => e.name === 'lotfb86/web-design-skills');
    expect(lotfb).toBeDefined();
    expect(lotfb?.status).toBe('excluded');
    expect(lotfb?.licenseStatus.toLowerCase()).toContain('no license file');

    const singleFile = DESIGN_LICENSE_EXCLUSIONS.find((e) => e.name === 'SingleFile');
    expect(singleFile).toBeDefined();
    expect(singleFile?.status).toBe('excluded');
    expect(singleFile?.licenseStatus).toContain('AGPL-3.0');

    const gsap = DESIGN_LICENSE_EXCLUSIONS.find((e) => e.name === 'GSAP');
    expect(gsap).toBeDefined();
    expect(gsap?.status).toBe('excluded');
    expect(gsap?.licenseStatus.toLowerCase()).toContain('greensock');

    const wasm = DESIGN_LICENSE_EXCLUSIONS.find((e) => e.name.includes('Rive'));
    expect(wasm).toBeDefined();
    expect(wasm?.status).toBe('excluded');
    expect(wasm?.reason).toContain("script-src 'self'");
  });

  it('returns a safe designEngineSummary with zero internal persona names and zero brand typos', () => {
    const summary = designEngineSummary();
    expect(summary.skills).toBe(DESIGN_SKILLS_REGISTRY);
    expect(summary.stack).toBe(DESIGN_RUNTIME_STACK);
    expect(summary.exclusions).toBe(DESIGN_LICENSE_EXCLUSIONS);

    const serialized = JSON.stringify(summary);
    for (const persona of FORBIDDEN_PERSONAS) {
      expect(serialized).not.toContain(persona);
    }
    expect(serialized).not.toMatch(/\bMontu\b/i);
  });
});

describe('buildLandingPrompt & buildCritiquePrompt design rubric integration', () => {
  it('embeds authentic taste, anti-slop, Craft Floor, cognitive-load, contrast, active-voice, and reduced-motion rules', () => {
    const input = {
      customer: 'mantu' as const,
      recipientCompany: 'Helios Aerospace',
      context: 'Digital twin deployment cutting prototype validation cycles by 35%.',
    };
    const { spec, quality } = synthesizePersonalizedLanding(input);

    const pass1 = buildLandingPrompt(input);
    const pass2 = buildCritiquePrompt(spec, quality);
    const anonPass1 = buildLandingPrompt({ ...input, anonymized: true, reducedMotion: true });

    // Direct rubric sections are embedded in system prompts
    expect(pass1.system).toContain(buildDesignSkillsPromptSection());
    expect(pass2.system).toContain(buildImpeccableCritiqueRubricSection());

    // Pass 1 taste & craft rules
    expect(pass1.system).toMatch(/anti-slop/i);
    expect(pass1.system).toMatch(/SaaS card grids/i);
    expect(pass1.system).toMatch(/ALL-CAPS eyebrow/i);
    expect(pass1.system).toMatch(/single-word headline/i);
    expect(pass1.system).toMatch(/middle-dot/i);
    expect(pass1.system).toMatch(/active-voice/i);
    expect(pass1.system).toMatch(/Working Memory Rule/i);
    expect(pass1.system).toContain('<= 4');
    expect(pass1.system).toContain('4.5:1');
    expect(pass1.system).toMatch(/ghost cards/i);
    expect(pass1.system).toMatch(/gradient text/i);
    expect(pass1.system).toMatch(/one-sided vertical border stripes/i);
    expect(pass1.system).toMatch(/prefers-reduced-motion/i);
    expect(pass1.system).toContain(':focus-visible');
    expect(pass1.system).toContain('45–75ch');

    // Pass 2 Impeccable critique rubric rules
    expect(pass2.system).toContain(
      'Critique -> Distill -> Clarify -> Colorize -> Animate -> Adapt -> Harden',
    );
    expect(pass2.system).toMatch(/Craft Floor/i);
    expect(pass2.system).toMatch(/Working Memory/i);
    expect(pass2.system).toContain('<= 4');
    expect(pass2.system).toContain('4.5:1');
    expect(pass2.system).toMatch(/anti-slop/i);
    expect(pass2.system).toMatch(/active-voice/i);
    expect(pass2.system).toMatch(/prefers-reduced-motion/i);

    // Zero internal persona names and zero Montu across all prompt variants
    const combined = [
      pass1.system,
      pass1.user,
      pass2.system,
      pass2.user,
      anonPass1.system,
      anonPass1.user,
    ].join('\n');

    for (const persona of FORBIDDEN_PERSONAS) {
      expect(combined).not.toContain(persona);
    }
    expect(combined).not.toMatch(/\bMontu\b/i);
  });
});
