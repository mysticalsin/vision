/**
 * Personalized landing blueprint model, Vision video relevance ranking,
 * anonymization scrubbing, and ComposedPage bridge for office document export.
 */

import {
  citedFilmSrc,
  documentLine,
  playableVideoSrc,
  publicHttpsUrl,
  type ComposedPage,
  type NewsItem,
  type PageSection,
  type PageSectionKind,
  type PageVideo,
} from './landing.js';
import { canonicalLandingSlug } from './landing-pack.js';

export const LANDING_ARCHETYPES = [
  'cinematic-screening',
  'editorial-dossier',
  'executive-brief',
  'kinetic-showcase',
  'minimal-atelier',
] as const;

export type LandingArchetype = (typeof LANDING_ARCHETYPES)[number];
export type LandingCustomer = 'mantu' | 'amaris';
export type LandingMotionProfile = 'restrained' | 'editorial' | 'kinetic' | 'off';

export type ArchetypeHeroLayout =
  'split-cinema' | 'editorial-dossier' | 'executive-header' | 'kinetic-stage' | 'minimal-frame';

export type ArchetypeAmbientMode =
  'spotlight-vignette' | 'editorial-rule' | 'precision-grid' | 'kinetic-mesh' | 'quiet-surface';

export interface ArchetypeMeta {
  id: LandingArchetype;
  label: string;
  tagline: string;
  description: string;
  bestFor: string;
  heroLayout: ArchetypeHeroLayout;
  motionProfile: Exclude<LandingMotionProfile, 'off'>;
  ambientMode: ArchetypeAmbientMode;
}

export const ARCHETYPE_CATALOG: Readonly<Record<LandingArchetype, ArchetypeMeta>> = {
  'cinematic-screening': {
    id: 'cinematic-screening',
    label: 'Cinematic Screening',
    tagline: 'Film-first private room with chaptered narrative framing.',
    description:
      'Leads with a widescreen video stage, chapter index, and focused proof points arranged for pre-meeting viewing.',
    bestFor: 'Video-led account briefings, client walkthroughs, and multi-film showcases.',
    heroLayout: 'split-cinema',
    motionProfile: 'editorial',
    ambientMode: 'spotlight-vignette',
  },
  'editorial-dossier': {
    id: 'editorial-dossier',
    label: 'Editorial Dossier',
    tagline: 'Structured publication layout for proposals and technical scopes.',
    description:
      'Pairs strong typographic hierarchy and grounded KPI callouts with scannable chapters drawn from proposals and reference documents.',
    bestFor: 'RFP responses, formal proposals, architecture briefs, and multi-document scopes.',
    heroLayout: 'editorial-dossier',
    motionProfile: 'editorial',
    ambientMode: 'editorial-rule',
  },
  'executive-brief': {
    id: 'executive-brief',
    label: 'Executive Brief',
    tagline: 'Decision-ready summary built for leadership alignment.',
    description:
      'Surfaces executive outcomes, quantitative proof, open meeting questions, and confirmed next steps with zero clutter.',
    bestFor: 'Steering committee prep, follow-up summaries, QBR packs, and C-level briefings.',
    heroLayout: 'executive-header',
    motionProfile: 'restrained',
    ambientMode: 'precision-grid',
  },
  'kinetic-showcase': {
    id: 'kinetic-showcase',
    label: 'Kinetic Showcase',
    tagline: 'High-contrast interactive showcase for innovation and product stories.',
    description:
      'Combines dynamic rhythm, spotlight capability cards, and interactive video demonstrations while honoring reduced-motion preferences.',
    bestFor: 'AI and platform demos, transformation launches, and capability showcases.',
    heroLayout: 'kinetic-stage',
    motionProfile: 'kinetic',
    ambientMode: 'kinetic-mesh',
  },
  'minimal-atelier': {
    id: 'minimal-atelier',
    label: 'Minimal Atelier',
    tagline: 'Calm, distilled presentation with disciplined negative space.',
    description:
      'Strips away ornament to focus purely on core value, verified evidence, and confidential or anonymised capability narratives.',
    bestFor: 'Anonymised credentials, concise introductions, and sensitive confidential shares.',
    heroLayout: 'minimal-frame',
    motionProfile: 'restrained',
    ambientMode: 'quiet-surface',
  },
};

export interface LandingVideoChapter {
  title: string;
  startMs: number;
  endMs?: number;
  summary?: string;
}

export interface LandingVideoAttachment {
  id: string;
  kind: 'library' | 'sample' | 'asset' | 'url';
  title: string;
  src: string;
  poster?: string;
  durationMs?: number;
  summary?: string;
  chapters?: readonly LandingVideoChapter[];
  section?: string;
  serviceLine?: string;
  customers?: readonly string[];
  caption?: string;
  featured?: boolean;
  anonymized: boolean;
}

export type LandingSourceKind =
  'document' | 'knowledge' | 'proposal' | 'meeting' | 'fact' | 'news' | 'video' | 'context';

export interface LandingSourceRef {
  id: string;
  kind: LandingSourceKind;
  title: string;
  excerpt?: string;
  url?: string;
}

export interface LandingMetric {
  value: string;
  label: string;
  source?: string;
}

export type LandingNarrativeKind =
  | 'executive'
  | 'proposal'
  | 'document'
  | 'work'
  | 'story'
  | 'outcome'
  | 'meeting'
  | 'news'
  | 'fact';

export interface LandingNarrativeBlock {
  id: string;
  kind: LandingNarrativeKind;
  eyebrow?: string;
  heading: string;
  body: string;
  bullets?: readonly string[];
  sourceLabel?: string;
  url?: string;
}

export interface LandingActionItem {
  label: string;
  owner?: string;
  status?: 'open' | 'answered' | 'next';
}

export interface LandingDesignTokens {
  font: string;
  background: string;
  surface: string;
  surfaceElevated: string;
  ink: string;
  muted: string;
  accent: string;
  accentInk: string;
  highlight: string;
  border: string;
  contrastRatio: number;
  motionProfile: LandingMotionProfile;
}

export interface LandingMotionSpec {
  profile: LandingMotionProfile;
  reducedMotion: boolean;
  titleRuleDurationMs: number;
  titleRuleEasing: string;
  entranceDurationMs: number;
  staggerMs: number;
  easing: string;
  scrollProgress: boolean;
  hoverLiftPx: number;
  note: string;
}

export interface LandingStorySpec {
  title: string;
  summary: string;
  outcome: string;
}

export interface PersonalizedLandingSpec {
  version: 1;
  customer: LandingCustomer;
  customerName: string;
  recipientCompany: string;
  recipientName?: string;
  archetype: LandingArchetype;
  anonymized: boolean;
  eyebrow: string;
  headline: string;
  lede: string;
  executiveSummary: string;
  ctaLabel: string;
  ctaNote: string;
  tokens: LandingDesignTokens;
  videos: readonly LandingVideoAttachment[];
  metrics: readonly LandingMetric[];
  workHighlights: readonly string[];
  story: LandingStorySpec;
  sections: readonly LandingNarrativeBlock[];
  meetingBrief: readonly LandingActionItem[];
  news: readonly NewsItem[];
  sources: readonly LandingSourceRef[];
  motionSpec: LandingMotionSpec;
}

export interface LandingInputDocument {
  id: string;
  title: string;
  text: string;
  kind?: string;
}

export interface LandingInputProposal {
  id: string;
  title: string;
  sections: readonly { id: string; label: string; value: string }[];
  pastWork?: string;
}

export interface LandingInputFact {
  subject: string;
  value: string;
  source?: string;
}

export interface SynthesizeLandingInput {
  customer: LandingCustomer;
  recipientCompany?: string;
  recipientName?: string;
  archetype?: LandingArchetype | 'auto';
  anonymized?: boolean;
  reducedMotion?: boolean;
  context?: string;
  documents?: readonly LandingInputDocument[];
  proposal?: LandingInputProposal;
  meetingNotes?: string;
  meetingQuestions?: readonly string[];
  companyFacts?: readonly LandingInputFact[];
  news?: readonly NewsItem[];
  videos?: readonly LandingVideoAttachment[];
}

export interface VisionVideoCandidate {
  id: string;
  title: string;
  description?: string;
  summary?: string;
  chapters?: readonly LandingVideoChapter[];
  section?: string;
  serviceLine?: string;
  offer?: string;
  useCases?: readonly string[];
  customers?: readonly string[];
  durationMs?: number;
  poster?: string;
  src?: string;
  published?: boolean;
}

export interface RankedVisionVideo {
  candidate: VisionVideoCandidate;
  attachment: LandingVideoAttachment;
  score: number;
  reasons: readonly string[];
}

export interface RankVisionVideosInput {
  candidates: readonly VisionVideoCandidate[];
  customer?: LandingCustomer;
  recipientCompany?: string;
  context?: string;
  documents?: readonly LandingInputDocument[];
  proposal?: LandingInputProposal;
  meetingNotes?: string;
  meetingQuestions?: readonly string[];
  anonymized?: boolean;
  limit?: number;
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const MAX_LANDING_SLUG = 64;

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'over',
  'your',
  'our',
  'their',
  'about',
  'have',
  'will',
  'been',
  'were',
  'are',
  'was',
  'not',
  'but',
  'all',
  'can',
  'how',
  'its',
  'out',
  'use',
  'using',
  'used',
  'more',
  'also',
  'than',
  'then',
  'when',
  'what',
  'which',
  'where',
  'while',
  'each',
  'both',
  'such',
  'only',
  'very',
  'les',
  'des',
  'une',
  'pour',
  'avec',
  'dans',
  'sur',
  'par',
  'est',
  'sont',
  'plus',
]);

const GENERIC_ORG_WORDS = new Set([
  'group',
  'global',
  'international',
  'enterprise',
  'enterprises',
  'company',
  'corporation',
  'corp',
  'limited',
  'holdings',
  'partners',
  'ventures',
  'solutions',
  'services',
  'systems',
  'consulting',
  'technologies',
  'technology',
  'digital',
  'operations',
  'industries',
  'industrial',
  'logistics',
  'energy',
  'health',
  'healthcare',
  'finance',
  'financial',
  'capital',
  'retail',
  'media',
  'labs',
  'studio',
  'cloud',
  'data',
  'analytics',
  'network',
  'networks',
  'manufacturing',
  'mobility',
  'telecom',
  'bank',
  'banking',
  'insurance',
]);

function normalizeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

function tokenizeKeywords(text: string): string[] {
  const matches = normalizeText(text).match(/[a-z0-9]{3,}/g) ?? [];
  const unique = new Set<string>();
  for (const token of matches) {
    if (STOP_WORDS.has(token)) continue;
    unique.add(token);
  }
  return [...unique];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function collectSensitivePhrases(values: readonly (string | undefined)[]): string[] {
  const phrases = new Set<string>(['mantu', 'amaris', 'montu']);
  for (const raw of values) {
    const cleaned = documentLine(raw ?? '');
    if (cleaned.length < 3) continue;
    const lowered = cleaned.toLowerCase();
    phrases.add(lowered);
    const ascii = normalizeText(cleaned).trim();
    if (ascii.length >= 3) phrases.add(ascii);
    const slugForm = ascii.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (slugForm.length >= 3) phrases.add(slugForm);
    // Add distinctive multi-word tokens so short references like "Helios" from "Helios Logistics" are caught.
    for (const part of ascii.split(/[^a-z0-9]+/)) {
      if (part.length >= 4 && !GENERIC_ORG_WORDS.has(part) && !STOP_WORDS.has(part)) {
        phrases.add(part);
      }
    }
  }
  return [...phrases].sort((a, b) => b.length - a.length);
}

function textContainsSensitive(text: string, phrases: readonly string[]): boolean {
  if (text.trim() === '') return false;
  const hay = `${text.toLowerCase()}\n${normalizeText(text)}\n${normalizeText(decodeSafe(text))}`;
  return phrases.some((phrase) => {
    if (phrase.length < 3) return false;
    if (/^[a-z0-9]+$/.test(phrase)) {
      return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(phrase)}(?:[^a-z0-9]|$)`, 'i').test(hay);
    }
    return hay.includes(phrase);
  });
}

function urlContainsSensitive(url: string, phrases: readonly string[]): boolean {
  const hay = `${url.toLowerCase()}\n${decodeSafe(url).toLowerCase()}`;
  return phrases.some((phrase) => phrase.length >= 3 && hay.includes(phrase));
}

function scrubText(
  value: string,
  phrases: readonly string[],
  replacement = 'the organization',
): string {
  let out = documentLine(value);
  if (out === '') return '';
  for (const phrase of phrases) {
    if (phrase.length < 3) continue;
    const pattern = /^[a-z0-9]+$/.test(phrase)
      ? new RegExp(`\\b${escapeRegExp(phrase)}(?:['’]s)?\\b`, 'gi')
      : new RegExp(`${escapeRegExp(phrase)}(?:['’]s)?`, 'gi');
    out = out.replace(pattern, (matched) => {
      const possessive = /['’]s$/i.test(matched);
      if (replacement === '') return '';
      return possessive ? `${replacement}'s` : replacement;
    });
  }
  out = out
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[-–—:,\s]+/, '')
    .trim();
  if (out.length > 0 && /^[a-z]/.test(out) && /^[A-Z]/.test(documentLine(value))) {
    out = out.charAt(0).toUpperCase() + out.slice(1);
  }
  return out;
}

function slugPart(raw: string): string {
  return normalizeText(raw)
    .replace(/&/g, ' and ')
    .replace(/\bmontu\b/g, 'mantu')
    .replace(/montu/g, 'mantu')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Generates a lowercase URL-safe slug (`[a-z0-9-]`, max 64 chars) and never emits `montu`.
 */
export function makeLandingSlug(
  customer: string,
  recipientOrTitle: string,
  idSuffix?: string,
): string {
  const canonical = canonicalLandingSlug(customer);
  const rawCustomer = canonical ?? slugPart(customer);
  const customerSegment = rawCustomer.replace(/montu/g, 'mantu');
  const titleSegment = slugPart(recipientOrTitle).replace(/montu/g, 'mantu');
  const suffixSegment = slugPart(idSuffix ?? '')
    .replace(/montu/g, 'mantu')
    .slice(0, 16);

  const prefix = customerSegment;
  const suffix = suffixSegment;

  const assemble = (mid: string): string =>
    [prefix, mid, suffix]
      .filter((part) => part !== '')
      .join('-')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '');

  let combined = assemble(titleSegment);
  if (combined.length > MAX_LANDING_SLUG) {
    const fixedLen = (prefix ? prefix.length + 1 : 0) + (suffix ? suffix.length + 1 : 0);
    const budget = Math.max(0, MAX_LANDING_SLUG - fixedLen);
    const trimmedMid = titleSegment.slice(0, budget).replace(/-+$/, '');
    combined = assemble(trimmedMid);
  }

  if (combined.length > MAX_LANDING_SLUG) {
    combined = combined.slice(0, MAX_LANDING_SLUG).replace(/-+$/, '');
  }

  combined = combined
    .replace(/montu/g, 'mantu')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return combined === '' ? 'landing' : combined;
}

function candidateToAttachment(
  candidate: VisionVideoCandidate,
  anonymized: boolean,
): LandingVideoAttachment {
  const rawSrc = candidate.src?.trim() ?? '';
  const playable = rawSrc !== '' ? playableVideoSrc(rawSrc) : null;
  const src = playable ?? candidate.id;
  const kind: LandingVideoAttachment['kind'] =
    playable && rawSrc.startsWith('https://')
      ? 'url'
      : playable && rawSrc.startsWith('/landings/')
        ? 'sample'
        : 'library';
  const poster = candidate.poster ? playableVideoSrc(candidate.poster) : null;
  const summary = documentLine(candidate.summary ?? candidate.description ?? '');
  const isAnonSection = candidate.section?.trim().toLowerCase() === 'anonymised';
  const chapters = (candidate.chapters ?? [])
    .map((chapter) => {
      const title = documentLine(chapter.title);
      const chapterSummary = chapter.summary ? documentLine(chapter.summary) : '';
      return {
        title,
        startMs:
          Number.isFinite(chapter.startMs) && chapter.startMs >= 0
            ? Math.round(chapter.startMs)
            : 0,
        ...(chapter.endMs !== undefined && Number.isFinite(chapter.endMs) && chapter.endMs >= 0
          ? { endMs: Math.round(chapter.endMs) }
          : {}),
        ...(chapterSummary !== '' ? { summary: chapterSummary } : {}),
      };
    })
    .filter((chapter) => chapter.title !== '')
    .sort((a, b) => a.startMs - b.startMs);

  return {
    id: candidate.id,
    kind,
    title: documentLine(candidate.title) || 'Vision briefing film',
    src,
    ...(poster ? { poster } : {}),
    ...(candidate.durationMs !== undefined &&
    Number.isFinite(candidate.durationMs) &&
    candidate.durationMs > 0
      ? { durationMs: Math.round(candidate.durationMs) }
      : {}),
    ...(summary !== '' ? { summary } : {}),
    ...(chapters.length > 0 ? { chapters } : {}),
    ...(candidate.section ? { section: candidate.section } : {}),
    ...(candidate.serviceLine ? { serviceLine: candidate.serviceLine } : {}),
    ...(!anonymized && candidate.customers && candidate.customers.length > 0
      ? { customers: [...candidate.customers] }
      : {}),
    anonymized: anonymized || isAnonSection,
  };
}

function candidateHasCustomerName(
  candidate: VisionVideoCandidate,
  phrases: readonly string[],
): boolean {
  const localPhrases = collectSensitivePhrases([...phrases, ...(candidate.customers ?? [])]);
  const textParts = [
    candidate.title,
    candidate.description ?? '',
    candidate.summary ?? '',
    ...(candidate.chapters ?? []).flatMap((ch) => [ch.title, ch.summary ?? '']),
  ];
  if (textParts.some((part) => textContainsSensitive(part, localPhrases))) return true;
  if (candidate.src && urlContainsSensitive(candidate.src, localPhrases)) return true;
  if (candidate.poster && urlContainsSensitive(candidate.poster, localPhrases)) return true;
  return false;
}

/**
 * Ranks published Vision library videos against briefing context, documents, proposal,
 * meeting notes, and recipient company. When `anonymized: true`, strictly filters to
 * `section === 'anonymised'` and drops any customer-named titles or descriptions.
 */
export function rankVisionVideosForContext(input: RankVisionVideosInput): RankedVisionVideo[] {
  const anonymized = input.anonymized === true;
  const limit = input.limit !== undefined && input.limit > 0 ? Math.floor(input.limit) : 6;

  const queryParts: string[] = [];
  if (input.context) queryParts.push(input.context);
  if (input.recipientCompany && !anonymized) queryParts.push(input.recipientCompany);
  for (const doc of input.documents ?? []) {
    queryParts.push(doc.title, doc.text);
  }
  if (input.proposal) {
    queryParts.push(input.proposal.title);
    for (const sec of input.proposal.sections) {
      queryParts.push(sec.label, sec.value);
    }
    if (input.proposal.pastWork) queryParts.push(input.proposal.pastWork);
  }
  if (input.meetingNotes) queryParts.push(input.meetingNotes);
  for (const question of input.meetingQuestions ?? []) {
    queryParts.push(question);
  }

  const queryTokens = new Set(tokenizeKeywords(queryParts.join(' ')));
  const recipientNorm = normalizeText(input.recipientCompany ?? '').trim();
  const customerNorm = input.customer ? input.customer.toLowerCase() : '';
  const sensitivePhrases = anonymized
    ? collectSensitivePhrases([input.customer, input.recipientCompany])
    : [];

  const ranked: RankedVisionVideo[] = [];

  for (const candidate of input.candidates) {
    if (candidate.published === false) continue;
    if (documentLine(candidate.title) === '') continue;

    if (anonymized) {
      if (candidate.section?.trim().toLowerCase() !== 'anonymised') continue;
      if (candidateHasCustomerName(candidate, sensitivePhrases)) continue;
    }

    let score = 0;
    const reasons: string[] = [];

    const customersNorm = (candidate.customers ?? []).map((c) => normalizeText(c).trim());
    if (!anonymized && recipientNorm.length >= 3) {
      if (
        customersNorm.some(
          (c) => c === recipientNorm || c.includes(recipientNorm) || recipientNorm.includes(c),
        )
      ) {
        score += 18;
        reasons.push(`Matched recipient account (${documentLine(input.recipientCompany ?? '')})`);
      } else {
        const overviewNorm = normalizeText(
          `${candidate.title} ${candidate.summary ?? ''} ${candidate.description ?? ''}`,
        );
        if (overviewNorm.includes(recipientNorm)) {
          score += 12;
          reasons.push(
            `Referenced ${documentLine(input.recipientCompany ?? '')} in video overview`,
          );
        }
      }
    }

    if (!anonymized && customerNorm !== '' && customersNorm.some((c) => c.includes(customerNorm))) {
      score += 6;
      reasons.push(`Tagged in ${customerNorm === 'mantu' ? 'Mantu' : 'Amaris'} library`);
    }

    if (queryTokens.size > 0) {
      const overlap = (text: string): string[] =>
        tokenizeKeywords(text).filter((token) => queryTokens.has(token));

      const titleHits = overlap(candidate.title);
      if (titleHits.length > 0) {
        score += Math.min(24, titleHits.length * 4);
        reasons.push(`Title matched topics: ${titleHits.slice(0, 4).join(', ')}`);
      }

      const serviceHits = overlap(`${candidate.serviceLine ?? ''} ${candidate.offer ?? ''}`);
      if (serviceHits.length > 0) {
        score += Math.min(20, serviceHits.length * 5);
        const label = [candidate.serviceLine, candidate.offer].filter(Boolean).join(' / ');
        reasons.push(`Aligned with service line (${documentLine(label)})`);
      }

      const useCaseHits = overlap((candidate.useCases ?? []).join(' '));
      if (useCaseHits.length > 0) {
        score += Math.min(16, useCaseHits.length * 4);
        reasons.push(`Matched use cases: ${useCaseHits.slice(0, 3).join(', ')}`);
      }

      const chapterMatches: string[] = [];
      const chapterTokenHits = new Set<string>();
      for (const chapter of candidate.chapters ?? []) {
        const hits = overlap(`${chapter.title} ${chapter.summary ?? ''}`);
        if (hits.length > 0) {
          chapterMatches.push(documentLine(chapter.title));
          for (const hit of hits) chapterTokenHits.add(hit);
        }
      }
      if (chapterTokenHits.size > 0) {
        score += Math.min(18, chapterTokenHits.size * 3);
        reasons.push(`Chapter coverage: ${chapterMatches.slice(0, 3).join(', ')}`);
      }

      const overviewHits = overlap(`${candidate.summary ?? ''} ${candidate.description ?? ''}`);
      if (overviewHits.length > 0) {
        score += Math.min(12, overviewHits.length * 2);
        reasons.push(`Overview matched: ${overviewHits.slice(0, 4).join(', ')}`);
      }
    }

    if (score > 0 || queryTokens.size === 0) {
      if ((candidate.chapters?.length ?? 0) > 0) score += 1;
      if (documentLine(candidate.summary ?? candidate.description ?? '') !== '') score += 1;
      if (anonymized) {
        score += 1;
        reasons.push('Verified anonymised library section');
      }
    }

    if (reasons.length === 0) {
      reasons.push(
        queryTokens.size === 0
          ? 'Published Vision library video'
          : 'Published Vision catalog candidate',
      );
    }

    ranked.push({
      candidate,
      attachment: candidateToAttachment(candidate, anonymized),
      score,
      reasons,
    });
  }

  return ranked
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.candidate.title.localeCompare(b.candidate.title) ||
        a.candidate.id.localeCompare(b.candidate.id),
    )
    .slice(0, limit);
}

/**
 * Strictly removes customer name, brand slug, `montu`, recipient company/name,
 * non-anonymised videos, and customer-named URLs when `spec.anonymized === true`.
 */
export function scrubAnonymizedSpec(
  spec: PersonalizedLandingSpec,
  extraSensitive: readonly (string | undefined)[] = [],
): PersonalizedLandingSpec {
  if (!spec.anonymized) return spec;

  const phrases = collectSensitivePhrases([
    spec.customer,
    spec.customerName,
    spec.recipientCompany,
    spec.recipientName,
    ...extraSensitive,
  ]);

  const clean = (value: string, replacement = 'the client'): string =>
    scrubText(value, phrases, replacement);

  const videos: LandingVideoAttachment[] = [];
  for (const video of spec.videos) {
    if (!video.anonymized) continue;
    if (video.kind === 'sample' || video.kind === 'asset') continue;
    if (urlContainsSensitive(video.src, phrases)) continue;
    if (video.poster && urlContainsSensitive(video.poster, phrases)) continue;

    const videoSensitive = collectSensitivePhrases([...phrases, ...(video.customers ?? [])]);
    if (textContainsSensitive(video.title, videoSensitive)) continue;
    if (video.summary && textContainsSensitive(video.summary, videoSensitive)) continue;

    const chapters = (video.chapters ?? [])
      .filter(
        (chapter) =>
          !textContainsSensitive(chapter.title, videoSensitive) &&
          !textContainsSensitive(chapter.summary ?? '', videoSensitive),
      )
      .map((chapter) => ({
        ...chapter,
        title: clean(chapter.title, 'the team'),
        ...(chapter.summary ? { summary: clean(chapter.summary, 'the team') } : {}),
      }));

    const caption = video.caption ? clean(video.caption, 'the team') : '';
    const summary = video.summary ? clean(video.summary, 'the team') : '';

    videos.push({
      id: video.id,
      kind: video.kind,
      title: clean(video.title, 'the team') || 'Anonymised briefing film',
      src: video.src,
      ...(video.poster ? { poster: video.poster } : {}),
      ...(video.durationMs !== undefined ? { durationMs: video.durationMs } : {}),
      ...(summary !== '' ? { summary } : {}),
      ...(chapters.length > 0 ? { chapters } : {}),
      ...(video.section ? { section: video.section } : {}),
      ...(video.serviceLine ? { serviceLine: clean(video.serviceLine, '') } : {}),
      ...(caption !== '' ? { caption } : {}),
      ...(video.featured !== undefined ? { featured: video.featured } : {}),
      anonymized: true,
    });
  }

  const news: NewsItem[] = [];
  for (const item of spec.news) {
    const validUrl = publicHttpsUrl(item.url);
    if (!validUrl || urlContainsSensitive(validUrl, phrases)) continue;
    if (textContainsSensitive(item.title, phrases)) continue;
    news.push({
      title: clean(item.title, 'the client'),
      url: validUrl,
      published: documentLine(item.published),
    });
  }

  const sections: LandingNarrativeBlock[] = [];
  for (const section of spec.sections) {
    if (section.id === 'client_claim') continue;
    if (section.url && urlContainsSensitive(section.url, phrases)) continue;
    const validUrl = section.url ? publicHttpsUrl(section.url) : null;
    if (section.url && !validUrl) continue;
    const heading = clean(section.heading, '');
    const body = clean(section.body, 'the client');
    const bullets = (section.bullets ?? [])
      .map((bullet) => clean(bullet, 'the client'))
      .filter((bullet) => bullet !== '');
    if (heading === '' && body === '' && bullets.length === 0) continue;
    const eyebrow = section.eyebrow ? clean(section.eyebrow, '') : '';
    const sourceLabel = section.sourceLabel ? clean(section.sourceLabel, 'Reference brief') : '';
    sections.push({
      id: section.id,
      kind: section.kind,
      ...(eyebrow !== '' ? { eyebrow } : {}),
      heading: heading || 'Capability overview',
      body,
      ...(bullets.length > 0 ? { bullets } : {}),
      ...(sourceLabel !== '' ? { sourceLabel } : {}),
      ...(validUrl ? { url: validUrl } : {}),
    });
  }

  const sources: LandingSourceRef[] = [];
  for (const source of spec.sources) {
    if (source.url && urlContainsSensitive(source.url, phrases)) continue;
    const validUrl = source.url ? publicHttpsUrl(source.url) : null;
    if (source.url && !validUrl) continue;
    const title = clean(source.title, 'Briefing source');
    const excerpt = source.excerpt ? clean(source.excerpt, 'the client') : '';
    if (title === '') continue;
    sources.push({
      id: source.id,
      kind: source.kind,
      title,
      ...(excerpt !== '' ? { excerpt } : {}),
      ...(validUrl ? { url: validUrl } : {}),
    });
  }

  const metrics: LandingMetric[] = spec.metrics
    .map((metric) => {
      const value = clean(metric.value, '');
      const label = clean(metric.label, 'the client');
      const source = metric.source ? clean(metric.source, '') : '';
      return {
        value,
        label,
        ...(source !== '' ? { source } : {}),
      };
    })
    .filter((metric) => metric.value !== '' && metric.label !== '');

  const workHighlights = spec.workHighlights
    .map((item) => clean(item, 'the team'))
    .filter((item) => item !== '');

  const meetingBrief: LandingActionItem[] = spec.meetingBrief
    .map((item) => {
      const label = clean(item.label, 'the client');
      const owner = item.owner ? clean(item.owner, '') : '';
      return {
        label,
        ...(owner !== '' && !textContainsSensitive(owner, phrases) ? { owner } : {}),
        ...(item.status ? { status: item.status } : {}),
      };
    })
    .filter((item) => item.label !== '');

  const eyebrow = clean(spec.eyebrow, '') || 'Anonymised Briefing';
  const headline = clean(spec.headline, '') || 'Tailored capability briefing';
  const lede =
    clean(spec.lede, 'the client') ||
    'Selected deliverables, verified evidence, and structured next steps prepared for review.';
  const executiveSummary = clean(spec.executiveSummary, 'the client') || lede;
  const ctaLabel = clean(spec.ctaLabel, '') || 'Review the briefing';
  const ctaNote =
    clean(spec.ctaNote, 'the client') || 'Shared as an anonymised executive reference.';

  const story: LandingStorySpec = {
    title: clean(spec.story.title, '') || 'Selected engagement outcome',
    summary:
      clean(spec.story.summary, 'the client') ||
      'Structured delivery combining technical depth, measurable milestones, and clear governance.',
    outcome:
      clean(spec.story.outcome, 'the client') ||
      'Decision-ready documentation and curated briefing material kept in one view.',
  };

  const { recipientName: _omitted, ...rest } = spec;
  void _omitted;

  return {
    ...rest,
    customerName: '',
    recipientCompany: '',
    anonymized: true,
    eyebrow,
    headline,
    lede,
    executiveSummary,
    ctaLabel,
    ctaNote,
    videos,
    metrics,
    workHighlights,
    story,
    sections,
    meetingBrief,
    news,
    sources,
  };
}

function mapNarrativeKind(kind: LandingNarrativeKind): PageSectionKind {
  if (
    kind === 'work' ||
    kind === 'story' ||
    kind === 'outcome' ||
    kind === 'meeting' ||
    kind === 'news'
  ) {
    return kind;
  }
  return 'bid';
}

/**
 * Converts a `PersonalizedLandingSpec` into a `ComposedPage` for PPTX/DOCX/TXT export
 * via `landingOfficeDocument` and fallback `CustomerLanding` rendering.
 */
export function specToComposedPage(rawSpec: PersonalizedLandingSpec): ComposedPage {
  const spec = rawSpec.anonymized ? scrubAnonymizedSpec(rawSpec) : rawSpec;
  const sections: PageSection[] = [];

  spec.workHighlights.forEach((line, index) => {
    const body = documentLine(line);
    if (body === '') return;
    sections.push({
      id: `work-${index + 1}`,
      kind: 'work',
      heading: '',
      body,
    });
  });

  if (documentLine(spec.story.summary) !== '' || documentLine(spec.story.title) !== '') {
    sections.push({
      id: 'story',
      kind: 'story',
      heading: documentLine(spec.story.title),
      body: documentLine(spec.story.summary),
    });
  }

  if (documentLine(spec.story.outcome) !== '') {
    sections.push({
      id: 'outcome',
      kind: 'outcome',
      heading: '',
      body: documentLine(spec.story.outcome),
    });
  }

  const execSummary = documentLine(spec.executiveSummary);
  if (execSummary !== '' && execSummary !== documentLine(spec.lede)) {
    sections.push({
      id: 'executive-summary',
      kind: 'bid',
      heading: 'Executive summary',
      body: execSummary,
    });
  }

  if (spec.metrics.length > 0) {
    const metricLine = spec.metrics
      .map((metric) => {
        const base = `${documentLine(metric.value)} — ${documentLine(metric.label)}`;
        const src = metric.source ? documentLine(metric.source) : '';
        return src !== '' ? `${base} (${src})` : base;
      })
      .filter((entry) => entry !== ' — ')
      .join(' | ');
    if (metricLine !== '') {
      sections.push({
        id: 'key-metrics',
        kind: 'bid',
        heading: 'Key figures',
        body: metricLine,
      });
    }
  }

  const usedIds = new Set(sections.map((section) => section.id));
  spec.sections.forEach((block, index) => {
    const mappedKind = mapNarrativeKind(block.kind);
    if (mappedKind === 'work' || mappedKind === 'story' || mappedKind === 'outcome') return;
    const baseBody = documentLine(block.body);
    const bulletText = (block.bullets ?? [])
      .map((bullet) => documentLine(bullet))
      .filter((bullet) => bullet !== '')
      .join('; ');
    const body = [baseBody, bulletText].filter((part) => part !== '').join(' — ');
    const heading = documentLine(block.heading);
    if (heading === '' && body === '') return;
    const validUrl = block.url ? publicHttpsUrl(block.url) : null;
    let id = block.id.trim() || `section-${index + 1}`;
    if (usedIds.has(id)) id = `${id}-${index + 1}`;
    usedIds.add(id);
    sections.push({
      id,
      kind: mappedKind,
      heading,
      body,
      ...(validUrl ? { url: validUrl } : {}),
    });
  });

  spec.meetingBrief.forEach((item, index) => {
    const label = documentLine(item.label);
    if (label === '') return;
    const suffixParts: string[] = [];
    if (item.owner) suffixParts.push(`Owner: ${documentLine(item.owner)}`);
    if (item.status) suffixParts.push(`Status: ${item.status}`);
    const body = suffixParts.length > 0 ? `${label} (${suffixParts.join(', ')})` : label;
    sections.push({
      id: `meeting-${index + 1}`,
      kind: 'meeting',
      heading: 'Meeting',
      body,
    });
  });

  spec.news.forEach((item, index) => {
    const title = documentLine(item.title);
    const url = publicHttpsUrl(item.url);
    if (title === '' || !url) return;
    sections.push({
      id: `news-${index + 1}`,
      kind: 'news',
      heading: title,
      body: documentLine(item.published),
      url,
    });
  });

  const videos: PageVideo[] = [];
  const seenSrc = new Set<string>();
  for (const video of spec.videos) {
    if (spec.anonymized && !video.anonymized) continue;
    const title = documentLine(video.title);
    if (title === '') continue;
    const src =
      video.kind === 'library'
        ? (playableVideoSrc(video.src) ??
          (ULID.test(video.src.trim()) ? video.src.trim() : citedFilmSrc(video.id)))
        : playableVideoSrc(video.src);
    if (!src || seenSrc.has(src)) continue;
    seenSrc.add(src);
    const poster = video.poster ? playableVideoSrc(video.poster) : null;
    videos.push({
      id: video.id,
      kind: video.kind,
      title,
      src,
      ...(poster ? { poster } : {}),
      anonymized: video.anonymized,
    });
  }

  return {
    origin: 'bid',
    slug: spec.anonymized ? 'briefing' : spec.customer,
    name: spec.anonymized ? '' : spec.customerName,
    headline: documentLine(spec.headline),
    lede: documentLine(spec.lede),
    sections,
    videos,
    anonymized: spec.anonymized,
  };
}
