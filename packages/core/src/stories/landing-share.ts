/**
 * Sharing a landing page the way a document is shared: one link, an expiry,
 * an optional password, and download and watermark off until the sender turns
 * them on. The file itself is still a Vision document. This module does not
 * call ManDoc and does not store a ManDoc credential.
 */

import type { ProposalDocument } from '../bids/assemble.js';
import { base64url, constantTimeEqual, fromBase64url, hmacSha256Hex } from '../crypto.js';
import { normalizeEmail } from '../ids.js';
import { EmailSchema } from '../schemas/common.js';
import {
  citedFilmSrc,
  citedFilmTitle,
  documentLine,
  landingSourceNote,
  playableVideoSrc,
  publicHttpsUrl,
  type ChosenVideo,
  type ComposedPage,
  type PageSection,
} from './landing.js';
import {
  LANDING_DOCUMENT_FORMATS,
  MANTU_MARK,
  canonicalLandingSlug,
  composeLanding,
} from './landing-pack.js';

/** Safety cap. Not a retention period. */
export const LANDING_SHARE_MIN_MS = 5 * 60 * 1000;
export const LANDING_SHARE_MAX_MS = 366 * 24 * 60 * 60 * 1000;
export const LANDING_DOC_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
export const LANDING_DOC_COOKIE = 'vision_doc_view';
export const LANDING_CODE_ATTEMPTS = 5;

const PASSWORD_ITERATIONS = 100_000;

export function landingShareExpiryAllowed(expiresAt: number, now: number): boolean {
  if (!Number.isSafeInteger(expiresAt)) return false;
  const delta = expiresAt - now;
  return delta >= LANDING_SHARE_MIN_MS && delta <= LANDING_SHARE_MAX_MS;
}

/** Unknown, revoked, and expired are the same: the link is not live. */
export function landingShareLive(
  share: { revokedAt: number | null; expiresAt: number } | null,
  now: number,
): boolean {
  if (!share || share.revokedAt !== null) return false;
  return share.expiresAt > now;
}

export function landingPasswordPolicy(password: string): 'ok' | 'short' | 'long' {
  if (password.trim().length < 8) return 'short';
  if (password.length > 200) return 'long';
  return 'ok';
}

async function deriveBits(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer,
      iterations: PASSWORD_ITERATIONS,
    },
    key,
    256,
  );
  return new Uint8Array(bits);
}

/** PBKDF2-SHA-256. Empty means the share has no password. */
export async function hashLandingPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await deriveBits(password, salt);
  return `v1.${base64url(salt)}.${base64url(bits)}`;
}

export async function verifyLandingPassword(password: string, stored: string): Promise<boolean> {
  const [version, saltText, hashText, extra] = stored.split('.');
  if (extra !== undefined || version !== 'v1' || !saltText || !hashText) return false;
  const salt = fromBase64url(saltText);
  if (!salt) return false;
  const bits = await deriveBits(password, salt);
  return constantTimeEqual(base64url(bits), hashText);
}

export async function landingCodeHash(
  pepper: string,
  shareId: string,
  email: string,
  code: string,
): Promise<string> {
  return hmacSha256Hex(pepper, `landing-doc:${shareId}:${normalizeEmail(email)}:${code}`);
}

export type LandingRecipientProblem = 'empty' | 'invalid' | 'long';

/** Why a recipient list cannot be stored. Null when every entry is an address. */
export function landingRecipientProblem(emails: readonly string[]): LandingRecipientProblem | null {
  if (emails.length < 1) return 'empty';
  if (emails.length > 50) return 'long';
  for (const raw of emails) {
    if (typeof raw !== 'string' || !EmailSchema.safeParse(raw).success) return 'invalid';
  }
  return null;
}

/** Distinct addresses, or null when the list is empty, too long, or not all addresses. */
export function landingRecipients(emails: readonly string[]): string[] | null {
  if (emails.length < 1 || emails.length > 50) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of emails) {
    if (typeof raw !== 'string') return null;
    const parsed = EmailSchema.safeParse(raw);
    if (!parsed.success) return null;
    if (seen.has(parsed.data)) continue;
    seen.add(parsed.data);
    out.push(parsed.data);
  }
  return out.length >= 1 && out.length <= 50 ? out : null;
}

/** The films staff can pick. Each company page offers more than one. */
export function landingFilmChoices(slug: string): readonly { src: string; label: string }[] {
  const mantu = { src: '/landings/mantu.mp4', label: 'Operations review' };
  const amaris = { src: '/landings/amaris.mp4', label: 'Talk to Data' };
  if (slug === 'mantu') return [mantu, amaris];
  if (slug === 'amaris') return [amaris, mantu];
  return [];
}

/**
 * An operator-picked film: an https address, or a same-origin Vision asset path.
 * Anything else is dropped. The local sample film stays on the page either way.
 */
export function landingStudioChoice(
  film: string | null | undefined,
  anon: string | null | undefined,
): { video: ChosenVideo | null; anonymized: boolean; rejected: boolean } {
  const anonymized = anon === '1' || anon === 'true';
  const raw = (film ?? '').trim();
  if (raw === '') return { video: null, anonymized, rejected: false };
  const https = publicHttpsUrl(raw);
  if (https) {
    return {
      video: {
        kind: 'url',
        url: https,
        title: 'Chosen film',
        ...(anonymized ? { anonymized: true } : {}),
      },
      anonymized,
      rejected: false,
    };
  }
  const path = playableVideoSrc(raw);
  if (path && path.startsWith('/')) {
    return {
      video: { kind: 'asset', id: path, title: 'Chosen film', src: path },
      anonymized,
      rejected: false,
    };
  }
  return { video: null, anonymized, rejected: true };
}

export function landingFilmValue(video: ChosenVideo | null): string | null {
  if (!video) return null;
  if (video.kind === 'url') return video.url;
  if (video.kind === 'asset') return video.src;
  return null;
}

function readableFilm(film: string): string {
  const played = landingFilmValue(landingStudioChoice(film, null).video) ?? film;
  try {
    return decodeURIComponent(played);
  } catch {
    return played;
  }
}

/** True when the film text contains the customer name or the page slug. */
export function landingFilmNamesCustomer(film: string, name: string, slug: string): boolean {
  const hay = `${film}\n${readableFilm(film)}`.toLowerCase();
  if (hay.trim() === '') return false;
  const tokens = [name, slug];
  if (name.trim().toLowerCase() === 'mantu' || slug.trim().toLowerCase() === 'mantu') {
    tokens.push('montu');
  }
  return tokens.some((token) => {
    const needle = token.trim().toLowerCase();
    return needle.length >= 3 && hay.includes(needle);
  });
}

export function landingStudioSearch(
  film: string,
  anonymized: boolean,
  page?: { name: string; slug: string },
): string {
  const choice = landingStudioChoice(film, anonymized ? '1' : null);
  const pairs: string[] = [];
  const value = landingFilmValue(choice.video);
  const namesCustomer =
    anonymized &&
    page !== undefined &&
    value !== null &&
    landingFilmNamesCustomer(value, page.name, page.slug);
  // The page drops a Vision asset, and a film that names the customer, when the visit is anonymized.
  if (value && !(anonymized && choice.video?.kind === 'asset') && !namesCustomer) {
    pairs.push(`film=${encodeURIComponent(value)}`);
  }
  if (anonymized) pairs.push('anon=1');
  return pairs.length === 0 ? '' : `?${pairs.join('&')}`;
}

export function landingDocSessionMs(expiresAt: number, now: number): number {
  return Math.max(0, Math.min(expiresAt - now, LANDING_DOC_SESSION_MS));
}

export function landingDocCookieAssignment(token: string, maxAge: number, secure: boolean): string {
  const base = `${LANDING_DOC_COOKIE}=${token}; Path=/api/public/d; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
  return secure ? `${base}; Secure` : base;
}

export function landingDocTokenFromCookie(header: string): string | null {
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    const name = (eq === -1 ? part : part.slice(0, eq)).trim();
    if (name !== LANDING_DOC_COOKIE) continue;
    const value = eq === -1 ? '' : part.slice(eq + 1).trim();
    return value === '' ? null : value;
  }
  return null;
}

function officeSection(section: PageSection): { id: string; label: string; value: string } {
  const heading = documentLine(section.heading);
  const label =
    section.kind === 'work' ? 'Work' : section.kind === 'outcome' ? 'Outcome' : heading || 'Note';
  const url = section.url ? publicHttpsUrl(section.url) : null;
  const value = [documentLine(section.body), url ?? ''].filter((part) => part !== '').join('\n');
  return { id: section.id, label, value };
}

/** The landing page as the same document a proposal already becomes. No remote file is fetched. */
export function landingOfficeDocument(
  page: ComposedPage,
  watermark: string | null,
): ProposalDocument {
  const sections = page.sections.map(officeSection).filter((section) => section.value !== '');
  const title = documentLine(page.headline) || documentLine(page.name) || 'Landing page';
  const company = documentLine(page.name) || 'Vision';
  const opening = documentLine(page.lede);
  if (opening !== '' && opening !== title) {
    sections.unshift({ id: 'lede', label: 'Opening', value: opening });
  }
  sections.push({
    id: 'anonymized',
    label: 'Anonymized',
    value: page.anonymized ? 'Yes' : 'No',
  });
  page.videos.forEach((video, index) => {
    const title = citedFilmTitle(video.title);
    const src = citedFilmSrc(video.src);
    if (!src || title === '') return;
    const poster = video.poster ? playableVideoSrc(video.poster) : null;
    const lines = [title, src];
    if (poster && poster !== src) lines.push(poster);
    sections.push({
      id: `film-${index + 1}`,
      label: 'Film',
      value: lines.join('\n'),
    });
  });
  const source = documentLine(landingSourceNote(page.origin));
  if (source !== '') {
    sections.push({ id: 'source', label: 'Source', value: source });
  }
  const mark = watermark ? documentLine(watermark) : '';
  if (mark !== '') {
    sections.push({ id: 'watermark', label: 'Watermark', value: mark });
  }
  const theme = landingDocumentTheme(page);
  return {
    title,
    companyLabel: company,
    sections,
    images: page.anonymized || canonicalLandingSlug(page.slug) !== 'mantu' ? [] : [LANDING_MARK],
    videos: landingDocumentVideos(page),
    ...(theme ? { theme } : {}),
  };
}

/** A film that lives on our own page. An outside address is not fetched. */
export function localLandingFilm(src: string): string | null {
  const value = citedFilmSrc(src);
  if (!value || !/^\/landings\/(?:amaris|mantu)\.mp4$/.test(value)) return null;
  return value;
}

/** The still beside a local landing film. An outside address is not a still. */
export function localLandingStill(src: string): string | null {
  const value = citedFilmSrc(src);
  if (!value || !/^\/landings\/(?:amaris|mantu)\.jpg$/.test(value)) return null;
  return value;
}

function landingDocumentVideos(page: ComposedPage): ProposalDocument['videos'] {
  const videos: ProposalDocument['videos'] = [];
  for (const video of page.videos) {
    const src = localLandingFilm(video.src);
    if (!src) continue;
    videos.push({ id: video.id, kind: 'video', name: src });
  }
  return videos;
}

/** The supplied Mantu symbol. It is not redrawn. Amaris and an anonymized page do not use it. */
export const LANDING_MARK = {
  id: 'mantu-mark',
  kind: 'image' as const,
  name: MANTU_MARK,
};

/** Named Amaris and Mantu pages wear their pack. An anonymized page does not. */
function landingDocumentTheme(page: ComposedPage): ProposalDocument['theme'] {
  if (page.anonymized) return undefined;
  const slug = canonicalLandingSlug(page.slug);
  if (!slug) return undefined;
  const pack = composeLanding({ customer: slug, reducedMotion: true });
  return {
    background: pack.page.background,
    highlight: pack.page.highlight,
    ink: '#FFFFFF',
  };
}

/** The same landing document as plain text. No markup. */
export function landingOfficeText(document: ProposalDocument): string {
  const lines = [document.title, document.companyLabel, ''];
  for (const section of document.sections) {
    lines.push(section.label, section.value, '');
  }
  return lines.join('\n');
}

function sameText(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

/**
 * The landing document against the page it was written from.
 * One work line, or a film from another customer, is not that document.
 */
export function reconLandingDocument(
  page: ComposedPage,
  document: ProposalDocument,
): { passed: boolean; findings: readonly string[] } {
  const findings: string[] = [];
  const title = documentLine(page.headline) || documentLine(page.name) || 'Landing page';
  if (document.title !== title) findings.push('The document title does not match the landing.');
  const opening = documentLine(page.lede);
  const expectedOpening = opening !== '' && opening !== title ? opening : '';
  const readOpening = document.sections.find((section) => section.id === 'lede')?.value ?? '';
  if (readOpening !== expectedOpening) {
    findings.push('The document opening does not match the landing.');
  }
  const work = page.sections
    .filter((section) => section.kind === 'work')
    .map((section) => documentLine(section.body))
    .filter((value) => value !== '');
  const readWork = document.sections
    .filter((section) => /^work-\d+$/.test(section.id))
    .map((section) => section.value);
  if (!sameText(work, readWork)) findings.push('The document work does not match the landing.');
  const story = page.sections.find((section) => section.kind === 'story');
  const outcome = page.sections.find((section) => section.kind === 'outcome');
  const storyValue = documentLine(story?.body ?? '');
  const storyLabel = documentLine(story?.heading ?? '') || 'Note';
  const outcomeValue = documentLine(outcome?.body ?? '');
  const readStory = document.sections.find((section) => section.id === (story?.id ?? 'story'));
  const readOutcome = document.sections.find(
    (section) => section.id === (outcome?.id ?? 'outcome'),
  );
  const storyHolds =
    (storyValue === '' || (readStory?.label === storyLabel && readStory.value === storyValue)) &&
    (outcomeValue === '' || readOutcome?.value === outcomeValue);
  if (!storyHolds) findings.push('The document story does not match the landing.');
  const films = page.videos.flatMap((video) => {
    const src = citedFilmSrc(video.src);
    const name = citedFilmTitle(video.title);
    return src && name !== '' ? [src] : [];
  });
  const readFilms = document.sections
    .filter((section) => /^film-\d+$/.test(section.id))
    .map((section) => (section.value.split('\n')[1] ?? '').trim());
  if (!sameText(films, readFilms)) findings.push('The document film does not match the landing.');
  return { passed: findings.length === 0, findings };
}

export interface LandingDocumentLink {
  label: string;
  href: string;
}

/** Staff links for the signed-in studio. */
export function studioLandingDocuments(slug: string, search: string): LandingDocumentLink[] {
  const safe = encodeURIComponent(slug);
  return LANDING_DOCUMENT_FORMATS.map((item) => ({
    label: item.label,
    href: `/api/landing-pages/${safe}/${item.format}${search}`,
  }));
}

/** The proposal files on a bid landing. Same names as the customer page, the bid answer routes. */
export function bidLandingDocuments(id: string): LandingDocumentLink[] {
  const safe = encodeURIComponent(id);
  return LANDING_DOCUMENT_FORMATS.map((item) => ({
    label: item.label,
    href: `/api/bids/${safe}/answers/${item.format}`,
  }));
}

/** The side files the factory keeps beside the page. Staff only. */
export function studioLandingPack(slug: string): LandingDocumentLink {
  return {
    label: 'Pack',
    href: `/api/landing-pages/${encodeURIComponent(slug)}/pack`,
  };
}

/** Visitor links. Download off means no file. */
export function publicLandingDocuments(token: string, download: boolean): LandingDocumentLink[] {
  if (!download) return [];
  const safe = encodeURIComponent(token);
  return LANDING_DOCUMENT_FORMATS.map((item) => ({
    label: item.label,
    href: `/api/public/d/${safe}/${item.format}`,
  }));
}
