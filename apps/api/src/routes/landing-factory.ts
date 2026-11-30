import { openCredential, sealCredential } from '@vision/cf';
import { proposalDocx, proposalPptx, type OfficeMedia } from '@vision/cf/bids/office';
import { readUpload } from '@vision/cf/knowledge/upload';
import {
  AppError,
  buildCritiquePrompt,
  buildLandingPackForSpec,
  buildLandingPrompt,
  can,
  critiqueAndPolishLanding,
  designEngineSummary,
  designTokensFor,
  enforcePlaybackGrantLimit,
  hasSection,
  ipBucket,
  LANDING_ARCHETYPES,
  LANDING_MARK,
  landingFilmNamesCustomer,
  landingOfficeDocument,
  landingOfficeText,
  llmProvider,
  localLandingFilm,
  localLandingStill,
  makeLandingSlug,
  meetingBrief,
  mergeModelBlueprint,
  motionSpecFor,
  nativeGrantTtlSeconds,
  newId,
  playableVideoSrc,
  PlaybackGrantBody,
  publicHttpsUrl,
  rankVisionVideosForContext,
  resolveRightsGate,
  rightsVerdict,
  ROOM_SETTING_KEYS,
  scrubAnonymizedSpec,
  signGrant,
  specToComposedPage,
  synthesizePersonalizedLanding,
  templateField,
  UPLOAD_TENANT_ID,
  type LandingArchetype,
  type LandingCustomer,
  type LandingInputDocument,
  type LandingInputFact,
  type LandingInputProposal,
  type LandingModelPrompt,
  type LandingVideoAttachment,
  type LlmProviderId,
  type NewsItem,
  type PersonalizedLandingSpec,
  type SynthesizeLandingInput,
  type VisionVideoCandidate,
} from '@vision/core';
import {
  access,
  bidsRepo,
  facts,
  knowledge,
  library,
  personalizedLandingsRepo,
  recordAudit,
  rooms,
  settingsRepo,
  shares,
  videos,
  type PersonalizedLandingRow,
  type PersonalizedLandingStatus,
} from '@vision/db';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser, requireUser } from '../middleware/auth.js';
import type { AppEnv, StaffUser } from '../types.js';
import { idParam, parseJson, parseOptionalJson } from '../validate.js';
import { pastWorkFor, pastWorkText } from './bid-past.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const TEXT = 'text/plain; charset=utf-8';

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const PUBLIC_SLUG_RE = /^[a-z0-9-]{3,80}$/;
const MODEL_ID_RE = /^[a-zA-Z0-9._-]{3,80}$/;

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-4-5';
const GEMINI_DEFAULT_MODEL = 'gemini-2.5-pro';

const STUDIO_MODEL_SETTING = 'landing-model-key';
const LEGACY_LANDING_MODEL_SETTING = 'landing-model-anthropic';
const BID_MODEL_SETTING = 'bid-model-key';

const MAX_UPLOAD_FILES = 5;
const MAX_VIDEO_IDS = 6;
const MAX_KNOWLEDGE_IDS = 8;
const MAX_NEWS_ITEMS = 10;
const MAX_EXTRA_FILMS = 4;
const MAX_CONTEXT_CHARS = 8000;
const MAX_MEETING_NOTES_CHARS = 12000;
const MAX_RECIPIENT_CHARS = 120;
const MAX_MODEL_KEY_CHARS = 500;
const SOURCES_VIDEO_LIMIT = 60;
const DB_BATCH_CONCURRENCY = 6;
const RIGHTS_SLICE = 40;

export type LandingModelProvider = LlmProviderId;

export interface CallLandingProviderModelInput {
  provider: LandingModelProvider;
  apiKey: string;
  prompt: LandingModelPrompt;
  model?: string;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}

export interface LandingFactoryOptions {
  fetchModel?: typeof fetch;
}

interface ResolvedLandingModel {
  key: string;
  provider: LandingModelProvider;
  source: 'landing' | 'bid';
}

function notFound(): never {
  throw new AppError('not_found', 'Not found');
}

function validPublicSlug(raw: string | undefined): string {
  const slug = (raw ?? '').trim();
  if (!PUBLIC_SLUG_RE.test(slug) || slug.includes('montu')) notFound();
  return slug;
}

function fileResponse(bytes: Uint8Array, type: string, filename: string): Response {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '-');
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${safeName}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}

async function mapInBatches<T, R>(
  items: readonly T[],
  batchSize: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    out.push(...(await Promise.all(slice.map((item, offset) => fn(item, i + offset)))));
  }
  return out;
}

async function rightsMapFor(db: AppDeps['db'], videoIds: readonly string[]) {
  const merged = new Map<string, rooms.VideoRightsRow>();
  for (let i = 0; i < videoIds.length; i += RIGHTS_SLICE) {
    const part = await rooms.rightsFor(db, videoIds.slice(i, i + RIGHTS_SLICE));
    for (const [key, value] of part) merged.set(key, value);
  }
  return merged;
}

/**
 * Calls Anthropic Messages API or Google Gemini generateContent with the API key kept
 * strictly in request headers. Returns null on network/HTTP failures or if the response
 * echoes the API key.
 */
export async function callLandingProviderModel(
  input: CallLandingProviderModelInput,
): Promise<string | null> {
  const doFetch = input.fetchImpl ?? globalThis.fetch;
  const maxTokens = input.maxTokens ?? 4096;
  const safeModel = input.model && MODEL_ID_RE.test(input.model) ? input.model : undefined;

  try {
    if (input.provider === 'anthropic') {
      const response = await doFetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': input.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: safeModel ?? ANTHROPIC_DEFAULT_MODEL,
          max_tokens: maxTokens,
          system: input.prompt.system,
          messages: [{ role: 'user', content: input.prompt.user }],
        }),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { content?: { text?: unknown }[] };
      const text = (body.content ?? [])
        .map((part) => (typeof part.text === 'string' ? part.text : ''))
        .join('\n')
        .trim();
      if (text === '' || text.includes(input.apiKey)) return null;
      return text;
    }

    const geminiModel = safeModel ?? GEMINI_DEFAULT_MODEL;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent`;
    const response = await doFetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': input.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: input.prompt.system }] },
        contents: [{ role: 'user', parts: [{ text: input.prompt.user }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          maxOutputTokens: maxTokens,
        },
      }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      candidates?: { content?: { parts?: { text?: unknown }[] } }[];
    };
    const text = (body.candidates ?? [])
      .flatMap((candidate) => candidate.content?.parts ?? [])
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join('\n')
      .trim();
    if (text === '' || text.includes(input.apiKey)) return null;
    return text;
  } catch {
    return null;
  }
}

async function openStoredKey(
  deps: AppDeps,
  settingKey: string,
  rowKey: string,
  defaultProvider: LandingModelProvider | null,
): Promise<{ key: string; provider: LandingModelProvider } | null> {
  const secret = deps.config.secrets.mcpCredentialKey;
  if (!secret) return null;
  const raw = await settingsRepo.get(deps.db, settingKey);
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as { sealed?: unknown; provider?: unknown };
  const sealed = typeof record.sealed === 'string' ? record.sealed : '';
  if (sealed === '') return null;
  const parsedProvider =
    typeof record.provider === 'string' ? (llmProvider(record.provider)?.id ?? null) : null;
  const provider = parsedProvider ?? defaultProvider;
  if (!provider) return null;
  try {
    const key = await openCredential(secret, rowKey, sealed);
    const trimmed = key.trim();
    return trimmed === '' ? null : { key: trimmed, provider };
  } catch {
    return null;
  }
}

async function resolveLandingModelKey(deps: AppDeps): Promise<ResolvedLandingModel | null> {
  const studio = await openStoredKey(deps, STUDIO_MODEL_SETTING, STUDIO_MODEL_SETTING, null);
  if (studio) return { ...studio, source: 'landing' };

  const legacy = await openStoredKey(
    deps,
    LEGACY_LANDING_MODEL_SETTING,
    LEGACY_LANDING_MODEL_SETTING,
    'anthropic',
  );
  if (legacy) return { ...legacy, source: 'landing' };

  const bid = await openStoredKey(deps, BID_MODEL_SETTING, BID_MODEL_SETTING, null);
  if (bid) return { ...bid, source: 'bid' };

  return null;
}

async function studioModelStatus(deps: AppDeps): Promise<{
  saved: boolean;
  provider: LandingModelProvider | null;
  source: 'landing' | 'bid' | null;
}> {
  const resolved = await resolveLandingModelKey(deps);
  return {
    saved: resolved !== null,
    provider: resolved?.provider ?? null,
    source: resolved?.source ?? null,
  };
}

async function knowledgeScope(deps: AppDeps, user: StaffUser) {
  return {
    userId: user.id,
    admin: await access.isActualAdmin(deps.db, user.id, deps.config.secrets.bootstrapAdminEmail),
  };
}

async function officeMediaFor(
  deps: AppDeps,
  document: {
    images: readonly { id: string }[];
    videos: readonly { id: string; name: string }[];
    sections?: readonly { id: string; value: string }[];
  },
): Promise<OfficeMedia[]> {
  const media: OfficeMedia[] = [];
  if (document.images.some((image) => image.id === LANDING_MARK.id)) {
    const bytes = await deps.landingMark?.();
    if (bytes && bytes.byteLength > 0) {
      media.push({
        id: LANDING_MARK.id,
        kind: 'image',
        name: LANDING_MARK.name,
        mediaType: 'image/png',
        bytes,
      });
    }
  }
  for (const video of document.videos) {
    const path = localLandingFilm(video.name);
    if (!path) continue;
    const bytes = await deps.landingAsset?.(path);
    if (!bytes || bytes.byteLength === 0) continue;
    media.push({
      id: video.id,
      kind: 'video',
      name: path,
      mediaType: 'video/mp4',
      bytes,
    });
  }
  for (const section of document.sections ?? []) {
    if (!section.id.startsWith('film-')) continue;
    const poster = localLandingStill(section.value.split('\n')[2] ?? '');
    if (!poster) continue;
    const bytes = await deps.landingAsset?.(poster);
    if (!bytes || bytes.byteLength === 0) continue;
    media.push({
      id: poster,
      kind: 'image',
      name: poster,
      mediaType: 'image/jpeg',
      bytes,
    });
  }
  return media;
}

interface StudioVideoRecord {
  id: string;
  title: string;
  description: string | null;
  section: string | null;
  posterUrl: string | null;
  durationMs: number | null;
  serviceLine: string | null;
  offer: string | null;
  useCases: string[];
  customers: string[];
  summary: string | null;
  chapters: { title: string; startMs: number }[];
  rightsBlock: string | null;
}

async function loadStudioVideos(deps: AppDeps): Promise<StudioVideoRecord[]> {
  const page = await videos.listPublished(deps.db, {
    scope: { kind: 'library' },
    limit: SOURCES_VIDEO_LIMIT,
  });
  if (page.items.length === 0) return [];

  const [cards, details, rightsMap, gateValue] = await Promise.all([
    library.cardsFor(deps.db, page.items),
    mapInBatches(page.items, DB_BATCH_CONCURRENCY, (video) =>
      library.publishedDetail(deps.db, video),
    ),
    rightsMapFor(
      deps.db,
      page.items.map((v) => v.id),
    ),
    settingsRepo.get(deps.db, ROOM_SETTING_KEYS.rightsGate),
  ]);
  const gate = resolveRightsGate(gateValue);
  const now = deps.clock.now();

  return page.items.map((row, index) => {
    const card = cards[index];
    const detail = details[index];
    const rightsRow = rightsMap.get(row.id) ?? null;
    const verdict = rightsVerdict(rightsRow ? rooms.factsOf(rightsRow) : null, gate, now);
    return {
      id: row.id,
      title: card?.title ?? row.title,
      description: row.description ?? null,
      section: card?.section ?? row.section ?? null,
      posterUrl: card?.posterUrl ? `/api/landing-pages/studio/videos/${row.id}/poster` : null,
      durationMs: card?.durationMs ?? null,
      serviceLine: card?.serviceLine?.name ?? null,
      offer: card?.offer?.name ?? null,
      useCases: detail?.useCases.map((u) => u.name) ?? [],
      customers: card?.customers.map((c) => c.name) ?? [],
      summary: detail?.analysis?.summary ?? null,
      chapters: (detail?.analysis?.chapters ?? []).map((ch) => ({
        title: ch.title,
        startMs: ch.startMs,
      })),
      rightsBlock: verdict.block ?? null,
    };
  });
}

function toVideoCandidate(record: StudioVideoRecord): VisionVideoCandidate {
  return {
    id: record.id,
    title: record.title,
    ...(record.description ? { description: record.description } : {}),
    ...(record.summary ? { summary: record.summary } : {}),
    ...(record.chapters.length > 0 ? { chapters: record.chapters } : {}),
    ...(record.section ? { section: record.section } : {}),
    ...(record.serviceLine ? { serviceLine: record.serviceLine } : {}),
    ...(record.offer ? { offer: record.offer } : {}),
    ...(record.useCases.length > 0 ? { useCases: record.useCases } : {}),
    ...(record.customers.length > 0 ? { customers: record.customers } : {}),
    ...(record.durationMs !== null ? { durationMs: record.durationMs } : {}),
    ...(record.posterUrl ? { poster: record.posterUrl } : {}),
    published: true,
  };
}

async function resolveLibraryVideos(
  deps: AppDeps,
  videoIds: readonly string[],
  options: { anonymized: boolean; now: number },
): Promise<LandingVideoAttachment[]> {
  if (videoIds.length === 0) return [];
  const gateValue = await settingsRepo.get(deps.db, ROOM_SETTING_KEYS.rightsGate);
  const gate = resolveRightsGate(gateValue);
  const rightsMap = await rightsMapFor(deps.db, videoIds);
  const attachments: LandingVideoAttachment[] = [];

  for (const videoId of videoIds) {
    const found = await library.findPublished(deps.db, videoId);
    if (!found || !found.version.hlsPrefix) {
      throw new AppError('validation', 'Only published Vision videos can be attached.');
    }
    const rightsRow = rightsMap.get(videoId) ?? null;
    const verdict = rightsVerdict(rightsRow ? rooms.factsOf(rightsRow) : null, gate, options.now);
    if (verdict.block !== null) {
      throw new AppError(
        'conflict',
        'One or more selected videos cannot be attached under their recorded rights.',
        { videoId, reason: verdict.block },
      );
    }
    if (options.anonymized && found.video.section !== 'anonymised') {
      throw new AppError(
        'validation',
        'An anonymized landing page may only attach anonymised Vision videos.',
      );
    }
    const [[card], detail] = await Promise.all([
      library.cardsFor(deps.db, [found.video]),
      library.publishedDetail(deps.db, found.video),
    ]);
    const chapters = (detail.analysis?.chapters ?? []).map((ch) => ({
      title: ch.title,
      startMs: ch.startMs,
    }));
    const summary = detail.analysis?.summary ?? found.video.description ?? undefined;
    attachments.push({
      id: found.video.id,
      kind: 'library',
      title: found.video.title,
      src: found.video.id,
      ...(found.version.posterKey
        ? { poster: `/api/landing-pages/studio/videos/${found.video.id}/poster` }
        : {}),
      ...(found.version.durationMs ? { durationMs: found.version.durationMs } : {}),
      ...(summary ? { summary } : {}),
      ...(chapters.length > 0 ? { chapters } : {}),
      ...(found.video.section ? { section: found.video.section } : {}),
      ...(card?.serviceLine ? { serviceLine: card.serviceLine.name } : {}),
      ...(!options.anonymized && card && card.customers.length > 0
        ? { customers: card.customers.map((cu) => cu.name) }
        : {}),
      anonymized: options.anonymized || found.video.section === 'anonymised',
    });
  }

  return attachments;
}

function normalizeFileForUpload(file: File): Promise<File> {
  if (!file.type.includes(';')) return Promise.resolve(file);
  const baseType = file.type.split(';', 1)[0]?.trim() ?? '';
  return file.arrayBuffer().then((buf) => new File([buf], file.name, { type: baseType }));
}

interface ParsedGenerateRequest {
  customer: LandingCustomer;
  recipientCompany: string;
  recipientName: string;
  archetype: LandingArchetype | 'auto';
  anonymized: boolean;
  reducedMotion: boolean;
  context: string;
  meetingNotes: string;
  bidId: string | null;
  knowledgeIds: string[];
  screeningId: string | null;
  includeCompanyFacts: boolean;
  news: NewsItem[];
  videoIds: string[];
  autoMatchVideos: boolean;
  extraFilms: { url: string; title: string }[];
  files: File[];
  save: boolean;
}

const RecommendVideosBody = z.object({
  customer: z.enum(['mantu', 'amaris']),
  context: z.string().max(MAX_CONTEXT_CHARS).optional(),
  recipientCompany: z.string().max(MAX_RECIPIENT_CHARS).optional(),
  anonymized: z.boolean().optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

const PatchPersonalizedBody = z.object({
  status: z.enum(['draft', 'published', 'archived']).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  archetype: z.enum(LANDING_ARCHETYPES).optional(),
  anonymized: z.boolean().optional(),
  spec: z.record(z.string(), z.unknown()).optional(),
  videoIds: z.array(z.string().regex(ULID_RE, 'Invalid video id')).max(MAX_VIDEO_IDS).optional(),
});

function parseCustomer(raw: unknown): LandingCustomer {
  if (raw === 'mantu' || raw === 'amaris') return raw;
  throw new AppError('validation', 'Customer must be mantu or amaris.');
}

function parseArchetype(raw: unknown): LandingArchetype | 'auto' {
  if (raw === undefined || raw === null || raw === '' || raw === 'auto') return 'auto';
  if (typeof raw === 'string' && (LANDING_ARCHETYPES as readonly string[]).includes(raw)) {
    return raw as LandingArchetype;
  }
  throw new AppError('validation', 'Unknown landing archetype.');
}

function parseBooleanValue(raw: unknown, defaultValue: boolean, fieldName: string): boolean {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  throw new AppError('validation', `${fieldName} must be a boolean.`);
}

function parseOptionalString(raw: unknown, maxLen: number, fieldName: string): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new AppError('validation', `${fieldName} must be text.`);
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) {
    throw new AppError('validation', `${fieldName} exceeds maximum length of ${maxLen}.`);
  }
  return trimmed;
}

function parseOptionalUlid(raw: unknown, fieldName: string): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new AppError('validation', `${fieldName} must be a valid id.`);
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!ULID_RE.test(trimmed)) throw new AppError('validation', `${fieldName} must be a valid id.`);
  return trimmed;
}

function parseUlidList(raw: unknown, maxCount: number, fieldName: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AppError('validation', `${fieldName} must be a list of ids.`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string' || !ULID_RE.test(entry.trim())) {
      throw new AppError('validation', `${fieldName} contains an invalid id.`);
    }
    const clean = entry.trim();
    if (seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  if (out.length > maxCount) {
    throw new AppError('validation', `${fieldName} accepts at most ${maxCount} items.`);
  }
  return out;
}

function parseNewsItems(raw: unknown): NewsItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AppError('validation', 'news must be an array.');
  if (raw.length > MAX_NEWS_ITEMS) {
    throw new AppError('validation', `news accepts at most ${MAX_NEWS_ITEMS} items.`);
  }
  const items: NewsItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new AppError('validation', 'Each news item must be an object.');
    }
    const obj = entry as { title?: unknown; url?: unknown; published?: unknown };
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const urlRaw = typeof obj.url === 'string' ? obj.url.trim() : '';
    const published = typeof obj.published === 'string' ? obj.published.trim() : '';
    const validUrl = publicHttpsUrl(urlRaw);
    if (title === '' || !validUrl) {
      throw new AppError('validation', 'Each news item requires a title and a valid HTTPS URL.');
    }
    items.push({ title: title.slice(0, 200), url: validUrl, published: published.slice(0, 64) });
  }
  return items;
}

function parseExtraFilms(
  raw: unknown,
  customer: LandingCustomer,
  recipientCompany: string,
  anonymized: boolean,
): { url: string; title: string }[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AppError('validation', 'extraFilms must be an array.');
  if (raw.length > MAX_EXTRA_FILMS) {
    throw new AppError('validation', `extraFilms accepts at most ${MAX_EXTRA_FILMS} items.`);
  }
  const customerName = customer === 'mantu' ? 'Mantu' : 'Amaris';
  const out: { url: string; title: string }[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new AppError('validation', 'Each film must be an object.');
    }
    const obj = entry as { url?: unknown; title?: unknown };
    const rawUrl = typeof obj.url === 'string' ? obj.url.trim() : '';
    const playable = playableVideoSrc(rawUrl);
    if (!playable) throw new AppError('validation', 'That film cannot be used.');
    if (anonymized) {
      if (playable.startsWith('/')) {
        throw new AppError('validation', 'An anonymized page cannot use a Vision asset path.');
      }
      if (landingFilmNamesCustomer(rawUrl, customerName, customer)) {
        throw new AppError(
          'validation',
          'An anonymized page cannot use a film that names the customer.',
        );
      }
      if (
        recipientCompany !== '' &&
        landingFilmNamesCustomer(rawUrl, recipientCompany, recipientCompany.toLowerCase())
      ) {
        throw new AppError(
          'validation',
          'An anonymized page cannot use a film that names the customer.',
        );
      }
    }
    const title = typeof obj.title === 'string' && obj.title.trim() !== '' ? obj.title.trim() : '';
    out.push({ url: playable, title: title.slice(0, 140) || 'Briefing film' });
  }
  return out;
}

function formText(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  return typeof value === 'string' ? value : undefined;
}

function formArrayField(form: FormData, key: string): unknown {
  const all = form.getAll(key).filter((entry): entry is string => typeof entry === 'string');
  if (all.length === 0) return undefined;
  if (all.length === 1) {
    const trimmed = (all[0] ?? '').trim();
    if (trimmed === '') return undefined;
    if (trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed) as unknown;
      } catch {
        throw new AppError('validation', `${key} must be valid JSON.`);
      }
    }
    return trimmed
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
  }
  return all.map((item) => item.trim()).filter((item) => item !== '');
}

function formJsonField(form: FormData, key: string): unknown {
  const raw = formText(form, key);
  if (raw === undefined || raw.trim() === '') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError('validation', `${key} must be valid JSON.`);
  }
}

async function parseGenerateRequest(c: Context<AppEnv>): Promise<ParsedGenerateRequest> {
  const contentType = (c.req.header('content-type') ?? '').toLowerCase();
  if (contentType.includes('multipart/form-data')) {
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new AppError('validation', 'Request body must be valid multipart form data.');
    }
    const customer = parseCustomer(formText(form, 'customer'));
    const recipientCompany = parseOptionalString(
      formText(form, 'recipientCompany'),
      MAX_RECIPIENT_CHARS,
      'recipientCompany',
    );
    const recipientName = parseOptionalString(
      formText(form, 'recipientName'),
      MAX_RECIPIENT_CHARS,
      'recipientName',
    );
    const archetype = parseArchetype(formText(form, 'archetype'));
    const anonymized = parseBooleanValue(formText(form, 'anonymized'), false, 'anonymized');
    const reducedMotion = parseBooleanValue(
      formText(form, 'reducedMotion'),
      false,
      'reducedMotion',
    );
    const context = parseOptionalString(formText(form, 'context'), MAX_CONTEXT_CHARS, 'context');
    const meetingNotes = parseOptionalString(
      formText(form, 'meetingNotes'),
      MAX_MEETING_NOTES_CHARS,
      'meetingNotes',
    );
    const bidId = parseOptionalUlid(formText(form, 'bidId'), 'bidId');
    const knowledgeIds = parseUlidList(
      formArrayField(form, 'knowledgeIds'),
      MAX_KNOWLEDGE_IDS,
      'knowledgeIds',
    );
    const screeningId = parseOptionalUlid(formText(form, 'screeningId'), 'screeningId');
    const includeCompanyFacts = parseBooleanValue(
      formText(form, 'includeCompanyFacts'),
      true,
      'includeCompanyFacts',
    );
    const news = parseNewsItems(formJsonField(form, 'news'));
    const videoIds = parseUlidList(formArrayField(form, 'videoIds'), MAX_VIDEO_IDS, 'videoIds');
    const autoMatchVideos = parseBooleanValue(
      formText(form, 'autoMatchVideos'),
      false,
      'autoMatchVideos',
    );
    const extraFilms = parseExtraFilms(
      formJsonField(form, 'extraFilms'),
      customer,
      recipientCompany,
      anonymized,
    );
    const save = parseBooleanValue(formText(form, 'save'), true, 'save');
    const rawFiles = [...form.getAll('files'), ...form.getAll('file')].filter(
      (entry): entry is File => entry instanceof File && entry.size > 0,
    );
    if (rawFiles.length > MAX_UPLOAD_FILES) {
      throw new AppError('validation', `Upload at most ${MAX_UPLOAD_FILES} files.`);
    }
    return {
      customer,
      recipientCompany,
      recipientName,
      archetype,
      anonymized,
      reducedMotion,
      context,
      meetingNotes,
      bidId,
      knowledgeIds,
      screeningId,
      includeCompanyFacts,
      news,
      videoIds,
      autoMatchVideos,
      extraFilms,
      files: rawFiles,
      save,
    };
  }

  let body: Record<string, unknown>;
  try {
    const raw: unknown = await c.req.json();
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new AppError('validation', 'Request body must be a JSON object.');
    }
    body = raw as Record<string, unknown>;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('validation', 'Request body must be valid JSON.');
  }

  const customer = parseCustomer(body.customer);
  const recipientCompany = parseOptionalString(
    body.recipientCompany,
    MAX_RECIPIENT_CHARS,
    'recipientCompany',
  );
  const recipientName = parseOptionalString(
    body.recipientName,
    MAX_RECIPIENT_CHARS,
    'recipientName',
  );
  const archetype = parseArchetype(body.archetype);
  const anonymized = parseBooleanValue(body.anonymized, false, 'anonymized');
  const reducedMotion = parseBooleanValue(body.reducedMotion, false, 'reducedMotion');
  const context = parseOptionalString(body.context, MAX_CONTEXT_CHARS, 'context');
  const meetingNotes = parseOptionalString(
    body.meetingNotes,
    MAX_MEETING_NOTES_CHARS,
    'meetingNotes',
  );
  const bidId = parseOptionalUlid(body.bidId, 'bidId');
  const knowledgeIds = parseUlidList(body.knowledgeIds, MAX_KNOWLEDGE_IDS, 'knowledgeIds');
  const screeningId = parseOptionalUlid(body.screeningId, 'screeningId');
  const includeCompanyFacts = parseBooleanValue(
    body.includeCompanyFacts,
    true,
    'includeCompanyFacts',
  );
  const news = parseNewsItems(body.news);
  const videoIds = parseUlidList(body.videoIds, MAX_VIDEO_IDS, 'videoIds');
  const autoMatchVideos = parseBooleanValue(body.autoMatchVideos, false, 'autoMatchVideos');
  const extraFilms = parseExtraFilms(body.extraFilms, customer, recipientCompany, anonymized);
  const save = parseBooleanValue(body.save, true, 'save');

  return {
    customer,
    recipientCompany,
    recipientName,
    archetype,
    anonymized,
    reducedMotion,
    context,
    meetingNotes,
    bidId,
    knowledgeIds,
    screeningId,
    includeCompanyFacts,
    news,
    videoIds,
    autoMatchVideos,
    extraFilms,
    files: [],
    save,
  };
}

function mergeEditableSpecFields(
  base: PersonalizedLandingSpec,
  patch: Record<string, unknown>,
  nextArchetype: LandingArchetype,
  nextAnonymized: boolean,
): PersonalizedLandingSpec {
  const str = (key: string, fallback: string): string =>
    typeof patch[key] === 'string' ? (patch[key] as string) : fallback;

  const recipientCompany = nextAnonymized
    ? ''
    : typeof patch.recipientCompany === 'string'
      ? patch.recipientCompany.trim().slice(0, MAX_RECIPIENT_CHARS)
      : base.recipientCompany;

  const recipientName = nextAnonymized
    ? undefined
    : typeof patch.recipientName === 'string'
      ? patch.recipientName.trim().slice(0, MAX_RECIPIENT_CHARS) || undefined
      : base.recipientName;

  const workHighlights = Array.isArray(patch.workHighlights)
    ? patch.workHighlights.filter((item): item is string => typeof item === 'string')
    : base.workHighlights;

  let story = base.story;
  if (typeof patch.story === 'object' && patch.story !== null && !Array.isArray(patch.story)) {
    const rawStory = patch.story as Record<string, unknown>;
    story = {
      title: typeof rawStory.title === 'string' ? rawStory.title : base.story.title,
      summary: typeof rawStory.summary === 'string' ? rawStory.summary : base.story.summary,
      outcome: typeof rawStory.outcome === 'string' ? rawStory.outcome : base.story.outcome,
    };
  }

  let metrics = base.metrics;
  if (Array.isArray(patch.metrics)) {
    metrics = patch.metrics.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
      const m = entry as Record<string, unknown>;
      if (typeof m.value !== 'string' || typeof m.label !== 'string') return [];
      return [
        {
          value: m.value,
          label: m.label,
          ...(typeof m.source === 'string' && m.source.trim() !== '' ? { source: m.source } : {}),
        },
      ];
    });
  }

  let sections = base.sections;
  if (Array.isArray(patch.sections)) {
    sections = patch.sections.flatMap((entry, index) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
      const s = entry as Record<string, unknown>;
      if (typeof s.heading !== 'string' || typeof s.body !== 'string') return [];
      const kind =
        s.kind === 'executive' ||
        s.kind === 'proposal' ||
        s.kind === 'document' ||
        s.kind === 'work' ||
        s.kind === 'story' ||
        s.kind === 'outcome' ||
        s.kind === 'meeting' ||
        s.kind === 'news' ||
        s.kind === 'fact'
          ? s.kind
          : 'document';
      const bullets = Array.isArray(s.bullets)
        ? s.bullets.filter((b): b is string => typeof b === 'string')
        : undefined;
      const validUrl = typeof s.url === 'string' ? publicHttpsUrl(s.url) : null;
      return [
        {
          id: typeof s.id === 'string' && s.id.trim() !== '' ? s.id.trim() : `section-${index + 1}`,
          kind,
          ...(typeof s.eyebrow === 'string' && s.eyebrow.trim() !== ''
            ? { eyebrow: s.eyebrow }
            : {}),
          heading: s.heading,
          body: s.body,
          ...(bullets && bullets.length > 0 ? { bullets } : {}),
          ...(typeof s.sourceLabel === 'string' && s.sourceLabel.trim() !== ''
            ? { sourceLabel: s.sourceLabel }
            : {}),
          ...(validUrl ? { url: validUrl } : {}),
        },
      ];
    });
  }

  let meetingBriefItems = base.meetingBrief;
  if (Array.isArray(patch.meetingBrief)) {
    meetingBriefItems = patch.meetingBrief.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
      const item = entry as Record<string, unknown>;
      if (typeof item.label !== 'string') return [];
      const status =
        item.status === 'open' || item.status === 'answered' || item.status === 'next'
          ? item.status
          : undefined;
      return [
        {
          label: item.label,
          ...(typeof item.owner === 'string' && item.owner.trim() !== ''
            ? { owner: item.owner }
            : {}),
          ...(status ? { status } : {}),
        },
      ];
    });
  }

  let news = base.news;
  if (Array.isArray(patch.news)) {
    news = patch.news.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
      const item = entry as Record<string, unknown>;
      const validUrl = typeof item.url === 'string' ? publicHttpsUrl(item.url) : null;
      if (typeof item.title !== 'string' || !validUrl) return [];
      return [
        {
          title: item.title,
          url: validUrl,
          published: typeof item.published === 'string' ? item.published : '',
        },
      ];
    });
  }

  const reducedMotion = base.motionSpec.reducedMotion;
  const tokens = designTokensFor(base.customer, nextArchetype, nextAnonymized, reducedMotion);
  const motionSpec = motionSpecFor(nextArchetype, reducedMotion);

  const { recipientName: _prevRecipient, ...restBase } = base;
  void _prevRecipient;

  return {
    ...restBase,
    version: 1,
    customer: base.customer,
    customerName: nextAnonymized ? '' : base.customer === 'mantu' ? 'Mantu' : 'Amaris',
    recipientCompany,
    ...(recipientName ? { recipientName } : {}),
    archetype: nextArchetype,
    anonymized: nextAnonymized,
    eyebrow: str('eyebrow', base.eyebrow),
    headline: str('headline', base.headline),
    lede: str('lede', base.lede),
    executiveSummary: str('executiveSummary', base.executiveSummary),
    ctaLabel: str('ctaLabel', base.ctaLabel),
    ctaNote: str('ctaNote', base.ctaNote),
    tokens,
    motionSpec,
    workHighlights,
    story,
    metrics,
    sections,
    meetingBrief: meetingBriefItems,
    news,
  };
}

function presentPersonalizedDetail(
  deps: AppDeps,
  row: PersonalizedLandingRow,
  attached: readonly personalizedLandingsRepo.PersonalizedLandingVideoRow[],
) {
  const spec = row.specJson as unknown as PersonalizedLandingSpec;
  const page = specToComposedPage(spec);
  return {
    id: row.id,
    slug: row.slug,
    customer: row.customer,
    recipientCompany: row.recipientCompany,
    title: row.title,
    status: row.status,
    archetype: row.archetype,
    anonymized: row.anonymized,
    engine: row.engine,
    spec,
    page,
    pack: row.packJson,
    quality: row.qualityJson,
    sources: row.sourcesJson,
    videos: attached.map((v) => ({
      videoId: v.videoId,
      position: v.position,
      caption: v.caption,
      featured: v.featured,
    })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    publishedAt: row.publishedAt,
    publicUrl: row.status === 'published' ? `${deps.config.appOrigin}/p/${row.slug}` : null,
  };
}

async function allocateUniqueSlug(
  deps: AppDeps,
  customer: LandingCustomer,
  recipientOrTitle: string,
  id: string,
  anonymized: boolean,
): Promise<string> {
  const prefix = anonymized ? 'brief' : customer;
  const baseSlug = makeLandingSlug(prefix, recipientOrTitle, id.slice(-6).toLowerCase());
  const existing = await personalizedLandingsRepo.findBySlug(deps.db, baseSlug);
  if (!existing) return baseSlug;
  return makeLandingSlug(prefix, recipientOrTitle, id.slice(-10).toLowerCase());
}

/**
 * Personalized Landing Page Factory: multi-source Vision context ingestion,
 * multi-pass design synthesis (deterministic + optional Anthropic/Gemini refinement),
 * personalized landing lifecycle & office exports, and public revocable HLS playback grants.
 */
export function landingFactoryRoutes(
  deps: AppDeps,
  options: LandingFactoryOptions = {},
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  const requireBidSection = async (c: Context<AppEnv>, next: () => Promise<void>) => {
    if (!hasSection(currentUser(c).sections, 'bid')) notFound();
    await next();
  };

  app.use('/api/landing-pages/studio/*', requireUser, requireBidSection);
  app.use('/api/landing-pages/personalized', requireUser, requireBidSection);
  app.use('/api/landing-pages/personalized/*', requireUser, requireBidSection);

  // ------------------------------------------------------------------ Studio model key

  app.get('/api/landing-pages/studio/model-key', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(await studioModelStatus(deps));
  });

  app.put('/api/landing-pages/studio/model-key', async (c) => {
    let body: { provider?: unknown; key?: unknown };
    try {
      body = (await c.req.json()) as { provider?: unknown; key?: unknown };
    } catch {
      throw new AppError('validation', 'Request body must be valid JSON');
    }
    if (typeof body.key !== 'string') {
      throw new AppError('validation', 'Enter a key, or leave it empty.');
    }
    const value = body.key.trim();
    if (value.length > MAX_MODEL_KEY_CHARS) {
      throw new AppError('validation', 'That key is too long.');
    }
    const secret = deps.config.secrets.mcpCredentialKey;
    if (value !== '' && secret === null) {
      throw new AppError('unavailable', 'A key cannot be saved on this server.');
    }
    const providerInput = body.provider === undefined ? 'anthropic' : body.provider;
    const chosen = typeof providerInput === 'string' ? llmProvider(providerInput) : null;
    if (value !== '' && !chosen) {
      throw new AppError('validation', 'Choose a provider.');
    }
    const now = deps.clock.now();
    const sealed =
      value === '' || secret === null || !chosen
        ? null
        : await sealCredential(secret, STUDIO_MODEL_SETTING, value);
    const provider = sealed && chosen ? chosen.id : null;
    await settingsRepo.put(
      deps.db,
      STUDIO_MODEL_SETTING,
      { provider, sealed },
      auditFor(deps, c, {
        action: 'landing.model',
        targetType: 'landing_page',
        targetId: 'studio-model-key',
        metadata: { saved: sealed !== null, provider },
        at: now,
      }),
    );
    if (value === '') {
      const legacy = await settingsRepo.get(deps.db, LEGACY_LANDING_MODEL_SETTING);
      if (legacy !== undefined) {
        await settingsRepo.put(
          deps.db,
          LEGACY_LANDING_MODEL_SETTING,
          { sealed: null },
          auditFor(deps, c, {
            action: 'landing.model',
            targetType: 'landing_page',
            targetId: 'mantu',
            metadata: { saved: false },
            at: now,
          }),
        );
      }
    }
    c.header('Cache-Control', 'no-store');
    return c.json(await studioModelStatus(deps));
  });

  // ------------------------------------------------------------------ Studio sources

  app.get('/api/landing-pages/studio/sources', async (c) => {
    const user = currentUser(c);
    const [studioVideos, bidRows, factRows, model] = await Promise.all([
      loadStudioVideos(deps),
      bidsRepo.listBids(deps.db),
      facts.listFacts(deps.db, { admin: true, sections: user.sections }),
      studioModelStatus(deps),
    ]);

    const bidList = await mapInBatches(bidRows.slice(0, 50), DB_BATCH_CONCURRENCY, async (row) => {
      const fields = await bidsRepo.fieldsFor(deps.db, row.id);
      return {
        id: row.id,
        title: row.title,
        company: row.company,
        updatedAt: row.updatedAt,
        coverage: bidsRepo.meter(fields),
      };
    });

    let knowledgeList: {
      id: string;
      title: string;
      kind: string;
      label: string;
      client: string | null;
      sector: string | null;
      year: number | null;
    }[] = [];
    if (hasSection(user.sections, 'knowledge')) {
      const scope = await knowledgeScope(deps, user);
      const items = await knowledge.listKnowledge(deps.db, UPLOAD_TENANT_ID, scope);
      knowledgeList = items.slice(0, 60).map((item) => ({
        id: item.id,
        title: item.title,
        kind: item.kind,
        label: item.label,
        client: item.client,
        sector: item.sector,
        year: item.year,
      }));
    }

    let screeningList: {
      id: string;
      title: string | null;
      createdAt: number;
      questionCount: number;
    }[] = [];
    if (
      hasSection(user.sections, 'shares') &&
      (can(user, 'share.read_all') || can(user, 'share.read_own'))
    ) {
      const page = await shares.list(deps.db, {
        limit: 40,
        now: deps.clock.now(),
        ...(can(user, 'share.read_all') ? {} : { createdBy: user.id }),
      });
      screeningList = await mapInBatches(page.items, DB_BATCH_CONCURRENCY, async (item) => {
        const questions = await rooms.questionsOfShare(deps.db, item.id, 100);
        return {
          id: item.id,
          title: item.title,
          createdAt: item.createdAt,
          questionCount: questions.length,
        };
      });
    }

    const companyFacts = factRows
      .filter((row) => row.company === 'mantu' || row.company === 'amaris')
      .map((row) => ({
        id: row.id,
        company: row.company,
        kind: row.kind,
        subject: row.subject,
        value: row.value,
        source: row.source,
      }));

    c.header('Cache-Control', 'no-store');
    return c.json({
      videos: studioVideos.map((v) => ({
        id: v.id,
        title: v.title,
        section: v.section,
        posterUrl: v.posterUrl,
        durationMs: v.durationMs,
        serviceLine: v.serviceLine,
        offer: v.offer,
        customers: v.customers,
        summary: v.summary,
        chapters: v.chapters,
        rightsBlock: v.rightsBlock,
      })),
      bids: bidList,
      knowledge: knowledgeList,
      screenings: screeningList,
      facts: companyFacts,
      model,
      designEngine: designEngineSummary(),
    });
  });

  // ------------------------------------------------------------------ Recommend Vision videos

  app.post('/api/landing-pages/studio/recommend-videos', async (c) => {
    const body = await parseJson(c, RecommendVideosBody);
    const anonymized = body.anonymized === true;
    const allVideos = await loadStudioVideos(deps);
    const cleanCandidates = allVideos
      .filter((video) => video.rightsBlock === null)
      .map(toVideoCandidate);

    const ranked = rankVisionVideosForContext({
      candidates: cleanCandidates,
      customer: body.customer,
      ...(body.recipientCompany !== undefined ? { recipientCompany: body.recipientCompany } : {}),
      ...(body.context !== undefined ? { context: body.context } : {}),
      anonymized,
      limit: body.limit ?? 6,
    });

    c.header('Cache-Control', 'no-store');
    return c.json({
      items: ranked.map((entry) => ({
        id: entry.candidate.id,
        title: entry.candidate.title,
        section: entry.candidate.section ?? null,
        posterUrl: entry.candidate.poster ?? null,
        durationMs: entry.candidate.durationMs ?? null,
        serviceLine: entry.candidate.serviceLine ?? null,
        offer: entry.candidate.offer ?? null,
        customers: anonymized ? [] : (entry.candidate.customers ?? []),
        summary: entry.candidate.summary ?? null,
        chapters: entry.candidate.chapters ?? [],
        score: entry.score,
        reasons: entry.reasons,
      })),
    });
  });

  // ------------------------------------------------------------------ Generate personalized landing

  app.post('/api/landing-pages/studio/generate', async (c) => {
    const user = currentUser(c);
    const input = await parseGenerateRequest(c);
    const now = deps.clock.now();

    const documents: LandingInputDocument[] = [];
    for (const [index, rawFile] of input.files.entries()) {
      const file = await normalizeFileForUpload(rawFile);
      const draft = await readUpload(
        file,
        {
          kind: 'other',
          label: 'sales_knowledge',
          confidentiality: 'internal',
        },
        user.id,
        now,
      );
      if (draft.item.text.trim() !== '') {
        documents.push({
          id: `upload-${index + 1}`,
          title: draft.item.provenance.title,
          text: draft.item.text,
          kind: 'Uploaded Document',
        });
      }
    }

    let proposal: LandingInputProposal | undefined;
    if (input.bidId) {
      const bid = await bidsRepo.findBid(deps.db, input.bidId);
      if (!bid) throw new AppError('not_found', 'Bid not found');
      const [fields, _assets, pastWork] = await Promise.all([
        bidsRepo.fieldsFor(deps.db, bid.id),
        bidsRepo.assetsFor(deps.db, bid.id),
        pastWorkFor(deps, bid.company),
      ]);
      void _assets;
      const sections = fields
        .filter((field) => typeof field.value === 'string' && field.value.trim() !== '')
        .map((field) => ({
          id: field.fieldId,
          label: templateField(field.fieldId)?.label ?? field.fieldId,
          value: field.value?.trim() ?? '',
        }));
      const pastWorkSummary = pastWorkText(pastWork).trim();
      proposal = {
        id: bid.id,
        title: bid.title,
        sections,
        ...(pastWorkSummary !== '' ? { pastWork: pastWorkSummary } : {}),
      };
      if (bid.rfpText.trim() !== '') {
        documents.push({
          id: `bid-rfp-${bid.id}`,
          title: `${bid.title} — RFP`,
          text: bid.rfpText,
          kind: 'RFP',
        });
      }
      if (bid.context.trim() !== '') {
        documents.push({
          id: `bid-context-${bid.id}`,
          title: `${bid.title} — Context`,
          text: bid.context,
          kind: 'Bid Context',
        });
      }
    }

    if (input.knowledgeIds.length > 0 && hasSection(user.sections, 'knowledge')) {
      const scope = await knowledgeScope(deps, user);
      for (const kid of input.knowledgeIds) {
        const item = await knowledge.findKnowledgeById(deps.db, UPLOAD_TENANT_ID, kid, scope);
        if (!item) continue;
        const preview = await knowledge.knowledgePreview(deps.db, item.id);
        if (preview.text.trim() === '') continue;
        documents.push({
          id: item.id,
          title: item.title,
          text: preview.text,
          kind: item.kind,
        });
      }
    }

    const meetingQuestions: string[] = [];
    if (input.screeningId && hasSection(user.sections, 'shares')) {
      const share = await shares.findPublicById(deps.db, input.screeningId);
      const own = share?.createdBy === user.id;
      if (share && (own ? can(user, 'share.read_own') : can(user, 'share.read_all'))) {
        const qRows = await rooms.questionsOfShare(deps.db, share.id, 100);
        const brief = meetingBrief(
          qRows.map((q) => ({
            id: q.id,
            askedBy: q.askedBy,
            videoTitle: q.videoTitle,
            body: q.body,
            status: q.status,
            answer: q.answer,
            createdAt: q.createdAt,
          })),
        );
        for (const q of brief.open) meetingQuestions.push(q.body);
        for (const q of brief.awaitingConfirmation) {
          meetingQuestions.push(q.answer ? `${q.body} (Answered: ${q.answer})` : q.body);
        }
        for (const q of brief.resolved) {
          meetingQuestions.push(q.answer ? `${q.body} (Resolved: ${q.answer})` : q.body);
        }
      }
    }

    let companyFacts: LandingInputFact[] = [];
    if (input.includeCompanyFacts) {
      const factRows = await facts.listFacts(deps.db, { admin: true, sections: user.sections });
      companyFacts = factRows
        .filter((row) => row.company === input.customer)
        .map((row) => ({
          subject: row.subject,
          value: row.value,
          source: row.source,
        }));
    }

    let attachedVideos = await resolveLibraryVideos(deps, input.videoIds, {
      anonymized: input.anonymized,
      now,
    });

    if (attachedVideos.length === 0 && input.autoMatchVideos) {
      const allVideos = await loadStudioVideos(deps);
      const candidates = allVideos.filter((v) => v.rightsBlock === null).map(toVideoCandidate);
      const matched = rankVisionVideosForContext({
        candidates,
        customer: input.customer,
        ...(input.recipientCompany ? { recipientCompany: input.recipientCompany } : {}),
        ...(input.context ? { context: input.context } : {}),
        ...(documents.length > 0 ? { documents } : {}),
        ...(proposal ? { proposal } : {}),
        ...(input.meetingNotes ? { meetingNotes: input.meetingNotes } : {}),
        ...(meetingQuestions.length > 0 ? { meetingQuestions } : {}),
        anonymized: input.anonymized,
        limit: 2,
      });
      attachedVideos = matched.map((m) => m.attachment);
    }

    const extraAttachments: LandingVideoAttachment[] = input.extraFilms.map((film) => ({
      id: film.url,
      kind: film.url.startsWith('https://') ? 'url' : 'asset',
      title: film.title,
      src: film.url,
      anonymized: input.anonymized,
    }));

    const combinedVideos = [...attachedVideos, ...extraAttachments];

    const synthInput: SynthesizeLandingInput = {
      customer: input.customer,
      ...(input.recipientCompany ? { recipientCompany: input.recipientCompany } : {}),
      ...(input.recipientName ? { recipientName: input.recipientName } : {}),
      archetype: input.archetype,
      anonymized: input.anonymized,
      reducedMotion: input.reducedMotion,
      ...(input.context ? { context: input.context } : {}),
      ...(documents.length > 0 ? { documents } : {}),
      ...(proposal ? { proposal } : {}),
      ...(input.meetingNotes ? { meetingNotes: input.meetingNotes } : {}),
      ...(meetingQuestions.length > 0 ? { meetingQuestions } : {}),
      ...(companyFacts.length > 0 ? { companyFacts } : {}),
      ...(input.news.length > 0 ? { news: input.news } : {}),
      ...(combinedVideos.length > 0 ? { videos: combinedVideos } : {}),
    };

    const baseline = synthesizePersonalizedLanding(synthInput);
    let currentSpec = baseline.spec;
    let engine: 'deterministic' | LandingModelProvider = 'deterministic';

    const resolvedModel = await resolveLandingModelKey(deps);
    if (resolvedModel !== null) {
      const doFetch = options.fetchModel ?? globalThis.fetch;
      const pass1Prompt = buildLandingPrompt(synthInput);
      const rawPass1 = await callLandingProviderModel({
        provider: resolvedModel.provider,
        apiKey: resolvedModel.key,
        prompt: pass1Prompt,
        fetchImpl: doFetch,
      });
      if (rawPass1 !== null) {
        const merged1 = mergeModelBlueprint(baseline.spec, rawPass1, synthInput, {
          forbiddenSecrets: [resolvedModel.key],
        });
        if (merged1 !== null) {
          currentSpec = merged1.spec;
          engine = resolvedModel.provider;
          const needsRefine =
            merged1.quality.score < 95 ||
            merged1.quality.findings.length > 0 ||
            merged1.quality.repairsApplied.length > 0;
          if (needsRefine) {
            const pass2Prompt = buildCritiquePrompt(currentSpec, merged1.quality);
            const rawPass2 = await callLandingProviderModel({
              provider: resolvedModel.provider,
              apiKey: resolvedModel.key,
              prompt: pass2Prompt,
              fetchImpl: doFetch,
            });
            if (rawPass2 !== null) {
              const merged2 = mergeModelBlueprint(currentSpec, rawPass2, synthInput, {
                forbiddenSecrets: [resolvedModel.key],
              });
              if (merged2 !== null) {
                currentSpec = merged2.spec;
              }
            }
          }
        }
      }
    }

    const polished = critiqueAndPolishLanding(currentSpec, {
      ...(input.recipientCompany ? { recipientCompany: input.recipientCompany } : {}),
      ...(input.recipientName ? { recipientName: input.recipientName } : {}),
    });
    const finalSpec = polished.spec;
    const finalQuality = polished.quality;
    const finalPage = specToComposedPage(finalSpec);
    const finalPack = buildLandingPackForSpec(finalSpec, finalQuality);

    const libraryVideos: personalizedLandingsRepo.PersonalizedLandingVideoInput[] = finalSpec.videos
      .filter((v) => v.kind === 'library' && ULID_RE.test(v.id))
      .map((v, position) => ({
        videoId: v.id,
        position,
        caption: v.caption ?? null,
        featured: v.featured === true,
      }));

    if (!input.save) {
      const previewSlug = makeLandingSlug(
        input.anonymized ? 'brief' : input.customer,
        input.anonymized ? finalSpec.headline : input.recipientCompany || finalSpec.headline,
      );
      c.header('Cache-Control', 'no-store');
      return c.json({
        id: null,
        slug: previewSlug,
        status: 'draft',
        engine,
        spec: finalSpec,
        page: finalPage,
        pack: finalPack,
        quality: finalQuality,
        saved: false,
      });
    }

    const id = newId(now);
    const slug = await allocateUniqueSlug(
      deps,
      input.customer,
      input.anonymized ? finalSpec.headline : input.recipientCompany || finalSpec.headline,
      id,
      input.anonymized,
    );

    const created = await personalizedLandingsRepo.insertLanding(deps.db, {
      id,
      slug,
      customer: input.customer,
      recipientCompany: input.anonymized ? '' : input.recipientCompany,
      title: finalSpec.headline,
      status: 'draft',
      archetype: finalSpec.archetype,
      anonymized: input.anonymized,
      specJson: finalSpec as unknown as Record<string, unknown>,
      packJson: finalPack as unknown as Record<string, unknown>,
      qualityJson: finalQuality as unknown as Record<string, unknown>,
      sourcesJson: [...finalSpec.sources],
      engine,
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
      videos: libraryVideos,
    });

    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'landing.generate',
        targetType: 'personalized_landing',
        targetId: created.id,
        metadata: {
          customer: created.customer,
          archetype: created.archetype,
          anonymized: created.anonymized,
          engine,
          videos: libraryVideos.length,
        },
        at: now,
      }),
    );

    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        id: created.id,
        slug: created.slug,
        status: created.status,
        engine,
        spec: finalSpec,
        page: finalPage,
        pack: finalPack,
        quality: finalQuality,
        saved: true,
      },
      201,
    );
  });

  // ------------------------------------------------------------------ Personalized CRUD

  app.get('/api/landing-pages/personalized', async (c) => {
    const customerQuery = c.req.query('customer');
    const statusQuery = c.req.query('status');
    const limitRaw = c.req.query('limit');
    const customer =
      customerQuery === 'mantu' || customerQuery === 'amaris' ? customerQuery : undefined;
    const status: PersonalizedLandingStatus | undefined =
      statusQuery === 'draft' || statusQuery === 'published' || statusQuery === 'archived'
        ? statusQuery
        : undefined;
    const parsedLimit = limitRaw ? Number(limitRaw) : 50;
    const limit =
      Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 100 ? parsedLimit : 50;

    const rows = await personalizedLandingsRepo.listLandings(deps.db, {
      ...(customer ? { customer } : {}),
      ...(status ? { status } : {}),
      limit,
    });

    const items = await mapInBatches(rows, DB_BATCH_CONCURRENCY, async (row) => {
      const attached = await personalizedLandingsRepo.listVideosForLanding(deps.db, row.id);
      const score = (row.qualityJson as { score?: unknown }).score;
      return {
        id: row.id,
        slug: row.slug,
        customer: row.customer,
        recipientCompany: row.recipientCompany,
        title: row.title,
        status: row.status,
        archetype: row.archetype,
        anonymized: row.anonymized,
        engine: row.engine,
        videoCount: attached.length,
        qualityScore: typeof score === 'number' ? score : null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        publishedAt: row.publishedAt,
        publicUrl: row.status === 'published' ? `${deps.config.appOrigin}/p/${row.slug}` : null,
      };
    });

    c.header('Cache-Control', 'no-store');
    return c.json({ items });
  });

  app.get('/api/landing-pages/personalized/:id', async (c) => {
    const id = idParam(c, 'id');
    const row = await personalizedLandingsRepo.findById(deps.db, id);
    if (!row) notFound();
    const attached = await personalizedLandingsRepo.listVideosForLanding(deps.db, row.id);
    c.header('Cache-Control', 'no-store');
    return c.json(presentPersonalizedDetail(deps, row, attached));
  });

  app.patch('/api/landing-pages/personalized/:id', async (c) => {
    const id = idParam(c, 'id');
    const existing = await personalizedLandingsRepo.findById(deps.db, id);
    if (!existing) notFound();

    const body = await parseJson(c, PatchPersonalizedBody);
    const now = deps.clock.now();
    const currentSpec = existing.specJson as unknown as PersonalizedLandingSpec;
    const nextAnonymized = body.anonymized ?? existing.anonymized;
    const nextArchetype: LandingArchetype = body.archetype ?? currentSpec.archetype;
    const nextStatus: PersonalizedLandingStatus = body.status ?? existing.status;

    let draftSpec: PersonalizedLandingSpec = body.spec
      ? mergeEditableSpecFields(currentSpec, body.spec, nextArchetype, nextAnonymized)
      : {
          ...currentSpec,
          archetype: nextArchetype,
          anonymized: nextAnonymized,
          customerName: nextAnonymized ? '' : existing.customer === 'mantu' ? 'Mantu' : 'Amaris',
          recipientCompany: nextAnonymized ? '' : currentSpec.recipientCompany,
          tokens: designTokensFor(
            existing.customer,
            nextArchetype,
            nextAnonymized,
            currentSpec.motionSpec.reducedMotion,
          ),
          motionSpec: motionSpecFor(nextArchetype, currentSpec.motionSpec.reducedMotion),
        };

    if (body.title !== undefined) {
      draftSpec = { ...draftSpec, headline: body.title };
    }

    const shouldRevalidateVideos =
      body.videoIds !== undefined || body.anonymized !== undefined || nextStatus === 'published';

    let nextLibraryVideos: personalizedLandingsRepo.PersonalizedLandingVideoInput[] | undefined;

    if (shouldRevalidateVideos) {
      const existingAttached = await personalizedLandingsRepo.listVideosForLanding(
        deps.db,
        existing.id,
      );
      const effectiveVideoIds =
        body.videoIds !== undefined
          ? [...new Set(body.videoIds)]
          : existingAttached.map((row) => row.videoId);

      const validatedLibrary = await resolveLibraryVideos(deps, effectiveVideoIds, {
        anonymized: nextAnonymized,
        now,
      });

      const prevById = new Map(currentSpec.videos.map((v) => [v.id, v]));
      const mergedLibrary = validatedLibrary.map((attachment, index) => {
        const previous = prevById.get(attachment.id);
        return {
          ...attachment,
          ...(previous?.caption ? { caption: previous.caption } : {}),
          featured: previous?.featured ?? index === 0,
        };
      });

      const preservedNonLibrary = currentSpec.videos.filter((video) => {
        if (video.kind === 'library') return false;
        if (
          nextAnonymized &&
          (!video.anonymized || video.kind === 'sample' || video.kind === 'asset')
        ) {
          return false;
        }
        return true;
      });

      const combined = [...mergedLibrary, ...preservedNonLibrary];
      if (combined.length > 0 && !combined.some((video) => video.featured)) {
        const first = combined[0];
        if (first) combined[0] = { ...first, featured: true };
      }

      draftSpec = { ...draftSpec, videos: combined };
      nextLibraryVideos = combined
        .filter((v) => v.kind === 'library' && ULID_RE.test(v.id))
        .map((v, position) => ({
          videoId: v.id,
          position,
          caption: v.caption ?? null,
          featured: v.featured === true,
        }));
    }

    if (nextAnonymized) {
      draftSpec = scrubAnonymizedSpec(draftSpec, [
        existing.recipientCompany,
        currentSpec.recipientCompany,
        currentSpec.recipientName,
      ]);
    }

    const polished = critiqueAndPolishLanding(draftSpec, {
      ...(existing.recipientCompany ? { recipientCompany: existing.recipientCompany } : {}),
      ...(currentSpec.recipientName ? { recipientName: currentSpec.recipientName } : {}),
    });
    const finalSpec = polished.spec;
    const finalQuality = polished.quality;
    const finalPack = buildLandingPackForSpec(finalSpec, finalQuality);
    const nextTitle = body.title !== undefined && !nextAnonymized ? body.title : finalSpec.headline;

    let updated = await personalizedLandingsRepo.updateLanding(deps.db, existing.id, {
      title: nextTitle,
      recipientCompany: nextAnonymized ? '' : finalSpec.recipientCompany,
      archetype: finalSpec.archetype,
      anonymized: nextAnonymized,
      specJson: finalSpec as unknown as Record<string, unknown>,
      packJson: finalPack as unknown as Record<string, unknown>,
      qualityJson: finalQuality as unknown as Record<string, unknown>,
      sourcesJson: [...finalSpec.sources],
      updatedAt: now,
      ...(nextLibraryVideos !== undefined ? { videos: nextLibraryVideos } : {}),
    });
    if (!updated) notFound();

    if (body.status !== undefined && body.status !== existing.status) {
      const transitioned = await personalizedLandingsRepo.setStatus(
        deps.db,
        existing.id,
        body.status,
        now,
      );
      if (!transitioned) notFound();
      updated = transitioned;
    }

    const action =
      body.status === 'published' && existing.status !== 'published'
        ? 'landing.publish'
        : body.status === 'archived' && existing.status !== 'archived'
          ? 'landing.archive'
          : 'landing.update';

    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action,
        targetType: 'personalized_landing',
        targetId: updated.id,
        metadata: {
          status: updated.status,
          archetype: updated.archetype,
          anonymized: updated.anonymized,
        },
        at: now,
      }),
    );

    const attached = await personalizedLandingsRepo.listVideosForLanding(deps.db, updated.id);
    c.header('Cache-Control', 'no-store');
    return c.json(presentPersonalizedDetail(deps, updated, attached));
  });

  app.delete('/api/landing-pages/personalized/:id', async (c) => {
    const id = idParam(c, 'id');
    const deleted = await personalizedLandingsRepo.deleteLanding(deps.db, id);
    if (!deleted) notFound();
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'landing.archive',
        targetType: 'personalized_landing',
        targetId: id,
        metadata: { deleted: true },
        at: deps.clock.now(),
      }),
    );
    return c.body(null, 204);
  });

  app.get('/api/landing-pages/personalized/:id/:format{docx|pptx|txt}', async (c) => {
    const id = idParam(c, 'id');
    const row = await personalizedLandingsRepo.findById(deps.db, id);
    if (!row) notFound();
    const asked = c.req.param('format');
    const format: 'docx' | 'pptx' | 'txt' = asked === 'pptx' || asked === 'txt' ? asked : 'docx';
    const spec = row.specJson as unknown as PersonalizedLandingSpec;
    const page = specToComposedPage(spec);
    const document = landingOfficeDocument(page, null);
    const media = await officeMediaFor(deps, document);
    const bytes =
      format === 'txt'
        ? new TextEncoder().encode(landingOfficeText(document))
        : format === 'docx'
          ? await proposalDocx(document, media)
          : await proposalPptx(document, media);
    const now = deps.clock.now();
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'landing.share',
        targetType: 'personalized_landing',
        targetId: row.id,
        metadata: { format, bytes: bytes.byteLength },
        at: now,
      }),
    );
    const type = format === 'txt' ? TEXT : format === 'docx' ? DOCX : PPTX;
    const filename = row.anonymized ? `briefing.${format}` : `${row.slug}.${format}`;
    return fileResponse(bytes, type, filename);
  });

  // ------------------------------------------------------------------ Studio video preview

  app.post('/api/landing-pages/studio/videos/:videoId/playback-grant', async (c) => {
    const user = currentUser(c);
    await enforcePlaybackGrantLimit(deps.rateLimiter, `user:${user.id}`);
    const videoId = idParam(c, 'videoId');
    const found = await library.findPublished(deps.db, videoId);
    if (!found?.version.hlsPrefix) throw new AppError('not_found', 'Video not found');
    const body = await parseOptionalJson(c, PlaybackGrantBody);
    const ttlSeconds = body.native
      ? nativeGrantTtlSeconds(found.version.durationMs)
      : deps.config.playbackGrantTtlSeconds;
    const now = deps.clock.now();
    const exp = now + ttlSeconds * 1000;
    const grant = await signGrant(
      {
        sub: `user:${user.id}`,
        videoId: found.video.id,
        versionId: found.version.id,
        exp,
      },
      deps.config.secrets.playbackSecret,
    );
    c.header('Cache-Control', 'private, no-store');
    return c.json({ grant, exp, now, base: `/api/play/${grant}/` });
  });

  app.get('/api/landing-pages/studio/videos/:videoId/poster', async (c) => {
    const videoId = idParam(c, 'videoId');
    const found = await library.findPublished(deps.db, videoId);
    const key = found?.version.posterKey;
    const poster = key ? await deps.storage.get(key) : null;
    if (!poster) throw new AppError('not_found', 'Poster not found');
    return new Response(poster.body, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Length': String(poster.size),
        'Cache-Control': 'private, max-age=300',
      },
    });
  });

  // ------------------------------------------------------------------ Public personalized routes

  app.get('/api/public/p/:slug', async (c) => {
    const slug = validPublicSlug(c.req.param('slug'));
    const landing = await personalizedLandingsRepo.findPublishedBySlug(deps.db, slug);
    if (!landing) notFound();

    const rawSpec = landing.specJson as unknown as PersonalizedLandingSpec;
    const [attachedRows, gateValue] = await Promise.all([
      personalizedLandingsRepo.listVideosForLanding(deps.db, landing.id),
      settingsRepo.get(deps.db, ROOM_SETTING_KEYS.rightsGate),
    ]);
    const attachedSet = new Set(attachedRows.map((row) => row.videoId));
    const gate = resolveRightsGate(gateValue);
    const now = deps.clock.now();

    const playableVideos: LandingVideoAttachment[] = [];
    for (const video of rawSpec.videos) {
      if (video.kind === 'library') {
        if (!attachedSet.has(video.id)) continue;
        const found = await library.findPublished(deps.db, video.id);
        if (!found?.version.hlsPrefix) continue;
        if (landing.anonymized && found.video.section !== 'anonymised') continue;
        const rightsRow = await rooms.rightsOf(deps.db, video.id);
        const verdict = rightsVerdict(rightsRow ? rooms.factsOf(rightsRow) : null, gate, now);
        if (verdict.block !== null) continue;
        const { poster: _oldPoster, ...restVideo } = video;
        void _oldPoster;
        playableVideos.push({
          ...restVideo,
          ...(found.version.posterKey
            ? { poster: `/api/public/p/${landing.slug}/videos/${video.id}/poster` }
            : {}),
          ...(landing.anonymized ? { anonymized: true } : {}),
        });
      } else {
        if (
          landing.anonymized &&
          (!video.anonymized || video.kind === 'sample' || video.kind === 'asset')
        ) {
          continue;
        }
        playableVideos.push(video);
      }
    }

    if (playableVideos.length > 0 && !playableVideos.some((v) => v.featured)) {
      const first = playableVideos[0];
      if (first) playableVideos[0] = { ...first, featured: true };
    }

    const filteredSpec: PersonalizedLandingSpec = landing.anonymized
      ? scrubAnonymizedSpec({ ...rawSpec, videos: playableVideos })
      : { ...rawSpec, videos: playableVideos };

    const composedPage = specToComposedPage(filteredSpec);
    const publicSpec = landing.anonymized
      ? {
          ...filteredSpec,
          customer: '' as unknown as LandingCustomer,
          customerName: '',
          recipientCompany: '',
        }
      : filteredSpec;
    const publicPage = landing.anonymized ? { ...composedPage, slug: '', name: '' } : composedPage;

    c.header('Cache-Control', 'no-store');
    return c.json({
      slug: landing.slug,
      spec: publicSpec,
      page: publicPage,
    });
  });

  app.post('/api/public/p/:slug/videos/:videoId/playback-grant', async (c) => {
    const rawSlug = (c.req.param('slug') ?? '').trim().slice(0, 80);
    const ip = c.req.header('CF-Connecting-IP');
    const limiterSubject = ip ? `landing:${ipBucket(ip)}:${rawSlug}` : `landing:${rawSlug}`;
    await enforcePlaybackGrantLimit(deps.rateLimiter, limiterSubject);

    const slug = validPublicSlug(c.req.param('slug'));
    const videoId = idParam(c, 'videoId');

    const landing = await personalizedLandingsRepo.findPublishedBySlug(deps.db, slug);
    if (!landing) notFound();

    const attached = await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
      deps.db,
      landing.id,
      videoId,
    );
    if (!attached) notFound();

    const found = await library.findPublished(deps.db, videoId);
    if (!found?.version.hlsPrefix) notFound();

    if (landing.anonymized && found.video.section !== 'anonymised') notFound();

    const [rightsRow, gateValue] = await Promise.all([
      rooms.rightsOf(deps.db, videoId),
      settingsRepo.get(deps.db, ROOM_SETTING_KEYS.rightsGate),
    ]);
    const verdict = rightsVerdict(
      rightsRow ? rooms.factsOf(rightsRow) : null,
      resolveRightsGate(gateValue),
      deps.clock.now(),
    );
    if (verdict.block !== null) notFound();

    const body = await parseOptionalJson(c, PlaybackGrantBody);
    const ttlSeconds = body.native
      ? nativeGrantTtlSeconds(found.version.durationMs)
      : deps.config.playbackGrantTtlSeconds;
    const now = deps.clock.now();
    const exp = now + ttlSeconds * 1000;
    const grant = await signGrant(
      {
        sub: `landing:${landing.id}`,
        videoId: found.video.id,
        versionId: found.version.id,
        exp,
      },
      deps.config.secrets.playbackSecret,
    );

    c.header('Cache-Control', 'private, no-store');
    return c.json({ grant, exp, now, base: `/api/play/${grant}/` });
  });

  app.get('/api/public/p/:slug/videos/:videoId/poster', async (c) => {
    const slug = validPublicSlug(c.req.param('slug'));
    const videoId = idParam(c, 'videoId');

    const landing = await personalizedLandingsRepo.findPublishedBySlug(deps.db, slug);
    if (!landing) notFound();

    const attached = await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
      deps.db,
      landing.id,
      videoId,
    );
    if (!attached) notFound();

    const found = await library.findPublished(deps.db, videoId);
    if (!found) notFound();

    if (landing.anonymized && found.video.section !== 'anonymised') notFound();

    const [rightsRow, gateValue] = await Promise.all([
      rooms.rightsOf(deps.db, videoId),
      settingsRepo.get(deps.db, ROOM_SETTING_KEYS.rightsGate),
    ]);
    const verdict = rightsVerdict(
      rightsRow ? rooms.factsOf(rightsRow) : null,
      resolveRightsGate(gateValue),
      deps.clock.now(),
    );
    if (verdict.block !== null) notFound();

    const key = found.version.posterKey;
    const poster = key ? await deps.storage.get(key) : null;
    if (!poster) notFound();

    return new Response(poster.body, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Length': String(poster.size),
        'Cache-Control': 'private, no-store',
      },
    });
  });

  return app;
}
