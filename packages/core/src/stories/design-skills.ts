/**
 * Permissively-licensed Design Skills Registry, runtime/QA stack inventory,
 * explicit license-exclusion compliance record, and distilled LLM prompt rubrics
 * for the Vision Landing Design Factory.
 *
 * All rules are clean-room engineering distilled exclusively from Apache-2.0 and MIT
 * skill sources. Non-permissive, unlicensed, copyleft, or CSP-incompatible projects
 * are recorded strictly as excluded compliance entries.
 */

export type DesignSkillId =
  'frontend-design' | 'web-design-guidelines' | 'ui-ux-pro-max' | 'impeccable' | 'motion-replica';

export type DesignSkillLicense = 'Apache-2.0' | 'MIT';

export interface DesignSkillModule {
  readonly id: DesignSkillId;
  readonly name: string;
  readonly repo: string;
  readonly author: string;
  readonly license: DesignSkillLicense;
  readonly focus: string;
  readonly corePrinciples: readonly string[];
  readonly antiPatternBans: readonly string[];
}

export type DesignStackCategory = 'runtime-library' | 'qa-toolchain' | 'recon-architecture';

export type DesignStackStatus = 'installed' | 'integrated-workflow' | 'architecture-pattern';

export interface DesignRuntimeStackEntry {
  readonly id: string;
  readonly name: string;
  readonly category: DesignStackCategory;
  readonly license: string;
  readonly status: DesignStackStatus;
  readonly source: string;
  readonly role: string;
}

export interface DesignLicenseExclusion {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly licenseStatus: string;
  readonly status: 'excluded';
  readonly reason: string;
  readonly replacement: string;
}

export interface DesignEngineSummary {
  readonly skills: readonly DesignSkillModule[];
  readonly stack: readonly DesignRuntimeStackEntry[];
  readonly exclusions: readonly DesignLicenseExclusion[];
}

/**
 * The five active, permissively-licensed design skill modules powering Vision's
 * landing synthesis, critique, and front-end craft standards.
 */
export const DESIGN_SKILLS_REGISTRY: readonly DesignSkillModule[] = [
  {
    id: 'frontend-design',
    name: 'Frontend Design',
    repo: 'anthropics/skills',
    author: 'Anthropic',
    license: 'Apache-2.0',
    focus:
      'Distinctive subject-grounded aesthetic direction, focused restraint, typographic voice, and plain active-voice copy.',
    corePrinciples: [
      'Ground palette, rhythm, and editorial framing directly in the client subject matter and verified briefing evidence rather than category templates.',
      'Spend boldness in one memorable focal element—such as the opening screening film or thesis headline—and keep surrounding surfaces quiet and disciplined.',
      'Apply Chanel restraint before shipping: inspect every section and remove one redundant label, border, or decorative accessory that does not serve comprehension.',
      'Use structural markers (borders, dividers, 01/02/03 numbering) strictly to encode true hierarchy or genuine sequences, never as ornament.',
      'Reserve non-user-triggered motion for a single orchestrated entry moment rather than repeating identical scroll entrances across every block.',
      'Write plain, sentence-case, active-voice copy from the reader perspective so every CTA names the exact outcome it triggers and every element does one job.',
    ],
    antiPatternBans: [
      'Identical SaaS card grids (uniform rounded boxes of icon + heading + paragraph under soft grey shadows and decorative gradient washes).',
      'Tracked-out ALL-CAPS eyebrow spam stacked above every heading.',
      'Single-word headline accent gimmicks (tinting or italicizing one word in a headline as fake emphasis).',
      'Template metadata chrome: middle-dot chains ("A · B · C"), spaced em-dash fragments ("WORD — fragment"), trailing decorative arrows ("→") on CTAs, or monospace used as fake-technical costume.',
      'Generic filler copy or vague CTA verbs ("Submit", "Click here", "Learn more").',
    ],
  },
  {
    id: 'web-design-guidelines',
    name: 'Web Interface Guidelines',
    repo: 'vercel-labs/agent-skills (vercel-labs/web-interface-guidelines)',
    author: 'Vercel Labs',
    license: 'MIT',
    focus:
      'WCAG accessibility compliance, semantic HTML structure, visible keyboard focus, resilient forms, and GPU-composited motion.',
    corePrinciples: [
      'Author semantic HTML landmarks (<header>, <main>, <nav>, <section>, <article>), ordered heading levels, and descriptive accessible names on all controls and media.',
      'Preserve clear, high-contrast :focus-visible focus indicators across every button, link, chapter selector, and video control.',
      'Design forms and interactive inputs with persistent visible labels, field-adjacent inline error recovery messages, and unambiguous loading or disabled states.',
      'Constrain animation to GPU-composited properties (transform, opacity) and honor prefers-reduced-motion cleanly across CSS and interactive scripts.',
      'Prevent layout shift (CLS < 0.1) with explicit media aspect ratios and responsive layouts that hold cleanly down to 390px viewports without horizontal scroll.',
    ],
    antiPatternBans: [
      'Suppressing or obscuring :focus-visible rings or breaking logical keyboard tab order.',
      'Icon-only controls, links, or embedded videos without descriptive accessible labels or captions.',
      'Placeholder-only form labels, generic apology errors without recovery guidance, or hover-only essential interactions.',
      'Animating layout-reflow properties (width, height, top, left) or ignoring prefers-reduced-motion.',
    ],
  },
  {
    id: 'ui-ux-pro-max',
    name: 'UI/UX Pro Max',
    repo: 'nextlevelbuilder/ui-ux-pro-max-skill',
    author: 'Next Level Builder',
    license: 'MIT',
    focus:
      'Priority 1–10 UX/UI engineering hierarchy, five curated enterprise landing archetypes, typographic measure discipline, and progressive disclosure.',
    corePrinciples: [
      'Execute UX/UI priorities in strict 1–10 order: Accessibility and Touch/Interaction (>= 44x44px targets, >= 8px gaps) lead Performance, Style Selection, Responsive Layout, Typography/Color, Animation, Forms, Navigation, and Data Viz.',
      'Commit cleanly to one of the 5 curated enterprise landing archetypes (cinematic-screening, editorial-dossier, executive-brief, kinetic-showcase, minimal-atelier) matched to the briefing material.',
      'Maintain readable body measure (45–75ch), >= 16px base body size, balanced multi-line headings, and >= 4.5:1 WCAG AA contrast through semantic design tokens.',
      'Use progressive disclosure so executive summaries, verified proof, and primary actions appear first while deeper chapters, documents, and references remain scannable on demand.',
      'Keep top-level navigation and chapter switches compact (<= 5 primary destinations) with clear active-location cues.',
    ],
    antiPatternBans: [
      'Sub-12px body text, low-contrast gray-on-gray copy, or ad-hoc raw hex values bypassing semantic palette tokens.',
      'Emoji glyphs substituting for an authored SVG icon set.',
      'Overloaded navigation bars (> 5 top-level items), upfront wall-of-text dumps without progressive disclosure, or fixed-width containers that overflow narrow screens.',
      'Conveying state or metrics through color alone without accompanying text or structural contrast.',
    ],
  },
  {
    id: 'impeccable',
    name: 'Impeccable',
    repo: 'pbakaus/impeccable',
    author: 'Paul Bakaus',
    license: 'Apache-2.0',
    focus:
      'Out-of-distribution Craft Floor enforcement, Working Memory cognitive-load limits, and structured multi-pass refinement.',
    corePrinciples: [
      'Craft Floor — Contrast & Ink: enforce >= 4.5:1 contrast for body and placeholder copy and >= 3:1 for large display type; tint secondary ink from the surface hue or foreground rather than flat neutral gray.',
      'Craft Floor — Single-Declared Elevation & Browser Surfaces: declare elevation once (border OR offset shadow with soft blur, never both), hold card radii to 12–16px, and theme native browser surfaces (selection, caret, focus rings, underline offset, tabular numerals, scrollbars) from the palette.',
      'Craft Floor — Spacing & Typography: keep display tracking at or above -0.04em, give headings more space above than below, and validate real copy at every breakpoint against overflow.',
      'Working Memory Rule (Cognitive Load): cap simultaneous options at <= 4 choices per decision point (1 primary CTA + at most 1–2 secondary actions) and eliminate extraneous visual noise, jargon barriers, and memory bridges.',
      'Structured Refinement Loop: iterate through Critique -> Distill -> Clarify -> Colorize -> Animate -> Adapt -> Harden until zero Craft Floor, cognitive-load, or brief-coverage gaps remain.',
      'Material Honesty: ground every claim and number in supplied truth and respect the client brief above stylistic habits.',
    ],
    antiPatternBans: [
      'Ghost cards (combining a 1px border with a wide soft shadow on the same card) or nested card-inside-card layouts.',
      'Gradient text fills, zero-offset colored glow halos, glassmorphism blur used purely as decoration, or hard block shadows outside an explicit neobrutalist brief.',
      'One-sided vertical border stripes (a colored bar down one edge of a rounded card via border-left, inset shadow, or pseudo-element).',
      'Unicode glyphs or emoji standing in for icons, sketchy pseudo-hand-drawn SVG scenes, or unmotivated CSS stripe/grid textures.',
      'Cognitive overload walls (> 4 competing actions at once) or repeating identical fade-and-slide-up animations on every section.',
    ],
  },
  {
    id: 'motion-replica',
    name: 'Motion Replica',
    repo: 'ishaankalra2103/creative-skills',
    author: 'Ishaan Kalra',
    license: 'MIT',
    focus:
      'Measured deterministic timing beats, layered DOM + Three.js WebGL depth, GPU-composited motion verification, and strict reduced-motion parity.',
    corePrinciples: [
      'Anchor choreography to measured timing beats (such as the 700ms ease-out title rule and bounded 200–900ms entrance windows) rather than guessed uniform durations.',
      'Compose spatial depth through explicit layers: crisp semantic DOM typography and controls layered cleanly over lightweight Three.js WebGL ambient canvases in one coordinate system.',
      'Animate from an already-legible default state with exponential ease-out curves so readers are never blocked waiting for fade-in reveals.',
      'Verify motion smoothness across frames and keyframes on GPU-composited properties (transform, opacity), not solely from static screenshots.',
      'Guarantee strict prefers-reduced-motion parity: zero durations, zero staggers, zero hover lifts, and static ambient canvas rendering when reduced motion is active.',
    ],
    antiPatternBans: [
      'Arbitrary or identical transition timings copied indiscriminately across micro-interactions and hero choreography.',
      'Hiding above-the-fold copy behind opacity: 0 delays or multi-second splash choreography.',
      'Unbounded WebGL loops, layout-thrashing animations, or ambient motion that compromises text legibility.',
      'Disregarding prefers-reduced-motion in either DOM transitions or Three.js render frames.',
    ],
  },
] as const;

/**
 * Installed permissive visual/motion runtime libraries, visual & motion QA toolchain,
 * and clean-room multi-stage recon & artifact architecture patterns.
 */
export const DESIGN_RUNTIME_STACK: readonly DesignRuntimeStackEntry[] = [
  // Runtime visual & motion libraries
  {
    id: 'motion',
    name: 'motion',
    category: 'runtime-library',
    license: 'MIT',
    status: 'installed',
    source: 'motiondivision/motion',
    role: 'GPU-composited React choreography and timeline transitions wrapped in reduced-motion-aware MotionConfig.',
  },
  {
    id: 'lenis',
    name: 'lenis',
    category: 'runtime-library',
    license: 'MIT',
    status: 'installed',
    source: 'darkroomengineering/lenis',
    role: 'Smooth inertial page scrolling with automatic prefers-reduced-motion bypass and deterministic cleanup.',
  },
  {
    id: 'three',
    name: 'three',
    category: 'runtime-library',
    license: 'MIT',
    status: 'installed',
    source: 'mrdoob/three.js',
    role: 'Lightweight WebGL ambient stage canvases layered beneath semantic DOM typography with static reduced-motion fallback.',
  },

  // Visual & motion QA toolchain
  {
    id: 'playwright',
    name: 'Playwright',
    category: 'qa-toolchain',
    license: 'Apache-2.0',
    status: 'installed',
    source: 'microsoft/playwright',
    role: 'Automated multi-viewport browser verification (1440px desktop & 390px mobile), accessibility assertions, and motion capture.',
  },
  {
    id: 'cdp',
    name: 'Chrome DevTools Protocol',
    category: 'qa-toolchain',
    license: 'BSD-3-Clause',
    status: 'integrated-workflow',
    source: 'ChromeDevTools/devtools-protocol',
    role: 'Emulated prefers-reduced-motion toggles, computed token verification, and compositor-frame inspection via Playwright CDP.',
  },
  {
    id: 'pixelmatch',
    name: 'pixelmatch',
    category: 'qa-toolchain',
    license: 'ISC',
    status: 'installed',
    source: 'mapbox/pixelmatch',
    role: 'Deterministic pixel-level visual regression comparison across landing viewport renders.',
  },
  {
    id: 'pngjs',
    name: 'pngjs',
    category: 'qa-toolchain',
    license: 'MIT',
    status: 'installed',
    source: 'pngjs/pngjs',
    role: 'Pure-JavaScript PNG decoding and diff artifact encoding for visual QA verification.',
  },
  {
    id: 'chromatic',
    name: 'Chromatic',
    category: 'qa-toolchain',
    license: 'MIT',
    status: 'integrated-workflow',
    source: 'chromaui/chromatic-cli',
    role: 'Visual snapshot baseline and component surface review workflow for cross-archetype parity.',
  },
  {
    id: 'ux-motion-teardown',
    name: 'UX Motion Teardown',
    category: 'qa-toolchain',
    license: 'Clean-room methodology',
    status: 'architecture-pattern',
    source: 'UX Motion Teardown methodology',
    role: 'Beat-by-beat motion audit inspecting timing curves, focal reveal restraint, hover lift ceilings, and reduced-motion parity.',
  },

  // Multi-stage recon & artifact architecture patterns
  {
    id: 'ui-clone-skills',
    name: 'UI Clone Skills',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'UI Clone Skills architecture pattern',
    role: 'Stage-gated decomposition of visual structure into tokens, page maps, interaction contracts, and responsive specs.',
  },
  {
    id: 'mimic',
    name: 'MIMIC',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'MIMIC multi-stage inspection pattern',
    role: 'Multi-pass interface inspection capturing visual hierarchy, vertical rhythm, and interactive state coverage.',
  },
  {
    id: 'mirrorframe',
    name: 'Mirrorframe',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'Mirrorframe viewport comparison pattern',
    role: 'Viewport-locked visual framing checks comparing desktop and narrow mobile renders side by side.',
  },
  {
    id: 'morph',
    name: 'Morph',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'Morph structural adaptation pattern',
    role: 'Re-shaping grounded multi-source briefs into distinct enterprise archetypes while preserving factual accuracy.',
  },
  {
    id: 'true-web-clone',
    name: 'True Web Clone',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'True Web Clone semantic reconstruction pattern',
    role: 'Semantic DOM, real Space Grotesk typography, and interactive controls prioritized over static image stand-ins.',
  },
  {
    id: 'ditto',
    name: 'Ditto',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'Ditto copy & token parity pattern',
    role: 'Deterministic copy, brand-token, and metric parity verification across web rooms and Office exports.',
  },
  {
    id: 'site-deep-clone',
    name: 'Site Deep Clone',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'Site Deep Clone 10-artifact pack pattern',
    role: 'Structured 10-artifact pack emission (recon-report through qa-report) documenting every surface and check.',
  },
  {
    id: 'browser-use',
    name: 'Browser Use',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'Browser Use interactive verification pattern',
    role: 'Automated headless interaction journeys verifying chapter switching, video playback controls, and primary CTAs.',
  },
  {
    id: 'agent-browser',
    name: 'Agent Browser',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'Agent Browser accessibility-tree audit pattern',
    role: 'Structured accessibility-tree, focus-order, and semantic landmark inspection during pre-release verification.',
  },
  {
    id: 'crawl4ai',
    name: 'Crawl4AI',
    category: 'recon-architecture',
    license: 'Clean-room pattern',
    status: 'architecture-pattern',
    source: 'Crawl4AI structured extraction pattern',
    role: 'Clean document text extraction and provenance normalization feeding strictly grounded briefing inputs.',
  },
] as const;

/**
 * Explicit compliance record of evaluated tools and repositories excluded due to
 * missing licenses, copyleft/non-OSI terms, or strict Content-Security-Policy rules.
 */
export const DESIGN_LICENSE_EXCLUSIONS: readonly DesignLicenseExclusion[] = [
  {
    id: 'lotfb86-web-design-skills',
    name: 'lotfb86/web-design-skills',
    source: 'lotfb86/web-design-skills',
    licenseStatus: 'No license file (all rights reserved)',
    status: 'excluded',
    reason:
      'Repository provides no OSI-approved license file; excluded completely to preserve clean-room IP compliance.',
    replacement:
      'Clean-room rules distilled from Apache-2.0 and MIT skills (frontend-design, web-design-guidelines, ui-ux-pro-max, impeccable, motion-replica).',
  },
  {
    id: 'singlefile',
    name: 'SingleFile',
    source: 'gildas-lormeau/SingleFile',
    licenseStatus: 'AGPL-3.0',
    status: 'excluded',
    reason:
      'Network-copyleft AGPL-3.0 terms are incompatible with Vision proprietary deployment boundaries.',
    replacement:
      'Native Vision 10-artifact LandingPack and standalone Office/HTML briefing export pipeline.',
  },
  {
    id: 'gsap',
    name: 'GSAP',
    source: 'greensock/GSAP',
    licenseStatus: 'GreenSock no-charge license (non-OSI)',
    status: 'excluded',
    reason:
      'Proprietary GreenSock no-charge license carries commercial distribution clauses outside standard MIT/Apache-2.0 compliance.',
    replacement:
      'MIT-licensed motion library, Lenis smooth scroll, and GPU-composited CSS transitions.',
  },
  {
    id: 'rive-spline-wasm',
    name: 'Rive / Spline WASM',
    source: 'Rive & Spline WebAssembly runtimes',
    licenseStatus: 'Excluded by public-route CSP policy',
    status: 'excluded',
    reason:
      "WebAssembly runtime execution conflicts with Vision's strict script-src 'self' Content-Security-Policy on public landing routes.",
    replacement:
      "MIT-licensed Three.js WebGL ambient stage and authored SVG/DOM geometry compatible with script-src 'self'.",
  },
] as const;

/**
 * Builds a high-signal, taste-dense system instruction block distilled from all
 * five active permissive design skill modules for Pass 1 LLM blueprint synthesis.
 */
export function buildDesignSkillsPromptSection(): string {
  return [
    'Design intelligence & craft standards (distilled from permissive skills: frontend-design, web-design-guidelines, ui-ux-pro-max, impeccable, motion-replica):',
    '1. Distinctive subject-grounded direction & anti-slop discipline:',
    '   - Ground tone, archetype choice, and narrative structure directly in the client subject matter and verified evidence—never emit category boilerplate.',
    '   - Spend boldness in one dominant focal move (featured screening film, executive thesis, or live walkthrough) and keep surrounding framing quiet; cut any accessory that does not clarify the brief (Chanel rule).',
    '   - Anti-slop bans: never generate identical SaaS card grids (uniform icon + heading + paragraph rows), tracked ALL-CAPS eyebrow spam stacked above every heading, single-word headline color/italic gimmicks, middle-dot metadata chains ("A · B · C"), spaced em-dash label fragments ("WORD — fragment"), decorative trailing arrows ("→") on CTAs, or monospace-as-technical costume.',
    '   - Use numbered markers (01 / 02 / 03) only when the content is genuinely sequential.',
    '   - Write plain, sentence-case, active-voice copy from the reader perspective: every CTA names the exact action it performs (e.g. "Review the proposal scope", never "Submit", "Click here", or "Learn more"), and every written block performs one job.',
    '2. Craft Floor & cognitive-load governance:',
    '   - Contrast & color: enforce WCAG AA >= 4.5:1 contrast for body/placeholder text and >= 3:1 for large display type; tint muted secondary ink from the palette rather than neutral gray.',
    '   - Surfaces & elevation: declare elevation once (border OR offset shadow with soft blur—never ghost cards combining a 1px border with a wide soft shadow), keep card radii disciplined (12–16px), and ban nested cards, gradient text, decorative glassmorphism, one-sided vertical border stripes, zero-offset glow halos, and emoji/glyph stand-ins for icons.',
    '   - Browser surfaces & typography: maintain readable body measure (45–75ch), display tracking >= -0.04em, tighter spacing below headings than above, themed native browser surfaces (selection, caret, focus rings, tabular numerals), and honest source attribution for every figure.',
    '   - Working Memory Rule (cognitive load): cap every decision point, action group, and content chunk at <= 4 simultaneous choices (1 primary CTA + at most 1–2 secondary actions), eliminating extraneous visual noise, jargon barriers, and memory bridges.',
    '3. Priority 1–10 UX hierarchy & Web Interface accessibility:',
    '   - Prioritize Accessibility and Touch/Interaction (>= 44x44px targets, >= 8px gaps) ahead of Performance (CLS < 0.1), Archetype Style Consistency, 390px Mobile-First Responsive Layout, Typography (>= 16px body), Motion, Forms, Compact Navigation (<= 5 items), and Accessible Data Clarity.',
    '   - Commit decisively to one of the 5 curated archetypes (cinematic-screening, editorial-dossier, executive-brief, kinetic-showcase, minimal-atelier) using progressive disclosure from executive summary to grounded proof.',
    '   - Ensure semantic headings on every section, descriptive titles and captions on every video, persistent accessible labels with inline error-recovery phrasing where interactive cues appear, and unobstructed :focus-visible keyboard navigation.',
    '4. Motion discipline & layered depth:',
    '   - Anchor choreography to measured timing beats (700ms ease-out brand title rule; one orchestrated hero moment from an already-visible default rather than identical fade-and-slide-up entrances on every section).',
    '   - Layer crisp semantic DOM over lightweight Three.js WebGL ambient depth, animate GPU-composited transform/opacity only, and enforce strict prefers-reduced-motion parity (zero durations, zero stagger, zero hover lift).',
  ].join('\n');
}

/**
 * Builds the Impeccable Craft Floor + Working Memory cognitive-load + Web Interface
 * Guidelines critique rubric for Pass 2 blueprint refinement.
 */
export function buildImpeccableCritiqueRubricSection(): string {
  return [
    'Multi-pass refinement rubric (Critique -> Distill -> Clarify -> Colorize -> Animate -> Adapt -> Harden):',
    '1. Craft Floor verification:',
    '   - Confirm WCAG AA contrast >= 4.5:1 (body, muted, accent pairs) and >= 3:1 (large display); keep secondary ink tinted from the brand surface rather than neutral gray.',
    '   - Keep elevation single-declared (no ghost cards, no nested cards), typography crisp (45–75ch body measure, headline <= 86 chars, lede <= 230 chars, tracking >= -0.04em), and browser surfaces themed from the palette.',
    '   - Strip all anti-slop tells: remove redundant tracked ALL-CAPS eyebrows, single-word headline color gimmicks, middle-dot meta chrome ("A · B · C"), spaced em-dash label fragments, gradient text, one-sided vertical border stripes, emoji-as-icons, decorative arrows, and identical SaaS-card bloat.',
    '   - Enforce material honesty: every metric, quote, video ID, and HTTPS URL must stay grounded in supplied sources with zero invented claims.',
    '2. Cognitive load & Working Memory audit:',
    '   - Enforce the Working Memory Rule: <= 4 items or choices at any decision point (1 primary active-voice CTA, <= 4 crisp bullets per section, scannable executive highlights).',
    '   - Eliminate extraneous cognitive load: cut jargon barriers, duplicate headline/lede phrasing, wall-of-options sprawl, and visual noise where every element competes at equal weight.',
    '   - Apply Chanel restraint: remove one redundant phrase, label, or detail wherever the briefing reads sharper without it.',
    '3. Web Interface Guidelines & motion parity:',
    '   - Verify semantic headings on every section, descriptive video titles and captions, active-voice non-generic CTA labels (never "Click here", "Submit", or "Learn more"), visible :focus-visible readiness, and plain text free of HTML markup.',
    '   - Verify 390px mobile resilience (no unbreakable long display tokens, disciplined section count) and GPU-composited motion with strict prefers-reduced-motion zero-motion parity.',
  ].join('\n');
}

/**
 * Returns a clean, read-only summary of active permissive design skills, runtime/QA
 * stack entries, and excluded-license compliance records for staff Studio UI display.
 */
export function designEngineSummary(): DesignEngineSummary {
  return {
    skills: DESIGN_SKILLS_REGISTRY,
    stack: DESIGN_RUNTIME_STACK,
    exclusions: DESIGN_LICENSE_EXCLUSIONS,
  };
}
