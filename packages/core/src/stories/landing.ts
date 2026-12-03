/**
 * Customer landing pages. Stories come from Spotlight Rev when a client is connected.
 * Meeting lines come from `meetingBrief` when a screening is attached. News is a
 * headline the operator already confirmed. This environment has no Spotlight Rev,
 * meeting, or news credential. Pass a client in. Otherwise stories are the local
 * sample (Amaris and Mantu), and meeting and news add nothing.
 */

import type { ProposalDocument } from '../bids/assemble.js';
import { pageHostBlocked } from '../connections/allowlist.js';
import { meetingBrief, type BriefQuestion, type MeetingBrief } from '../rooms.js';
import { canonicalLandingSlug } from './landing-pack.js';

export const LANDING_TRACK_COOKIE = 'vision_landing_track';
export const LANDING_REFUSAL_KEY = 'vision-landing-refused';
export const LANDING_TRACK_MAX_AGE = 60 * 60 * 24 * 180;

export type LandingChoice = 'pending' | 'accepted' | 'refused';
export type StoryOrigin = 'local-sample' | 'spotlight-rev';

export interface LandingVideo {
  src: string;
  title: string;
  poster?: string;
}

export interface LandingStory {
  id: string;
  title: string;
  summary: string;
  outcome: string;
}

export interface CustomerLanding {
  origin: StoryOrigin;
  slug: string;
  name: string;
  headline: string;
  lede: string;
  work: readonly string[];
  story: LandingStory;
  video: LandingVideo;
}

/** A success-story record as Spotlight Rev would return it. No host and no token live here. */
export interface SpotlightStory {
  id: string;
  title: string;
  summary: string;
  outcome: string;
  work: readonly string[];
  video: LandingVideo;
}

/**
 * The seam. A real client calls Spotlight Rev. Nothing in this repo constructs one,
 * because no credential was supplied.
 */
export interface SpotlightRevClient {
  successStories(customer: string): Promise<readonly SpotlightStory[]>;
}

export interface SuccessStorySource {
  readonly id: StoryOrigin;
  /** A page known without a request, null when the customer is absent, undefined when the source must be asked. */
  peek(customer: string): CustomerLanding | null | undefined;
  landing(customer: string): Promise<CustomerLanding | null>;
}

export interface LandingOpen {
  customer: string;
  at: number;
  /** Set when the visitor label is known. Pending and Refuse never produce an event. */
  label?: string;
}

export type PageOrigin = 'local-sample' | 'spotlight-rev' | 'bid';
export type PageSectionKind = 'work' | 'story' | 'outcome' | 'meeting' | 'news' | 'bid';
export type PageVideoKind = 'sample' | 'asset' | 'library' | 'url';

export interface PageSection {
  id: string;
  kind: PageSectionKind;
  heading: string;
  body: string;
  /** A confirmed news link. The page shows the title and this address. It does not embed the article. */
  url?: string;
}

export interface PageVideo {
  id: string;
  kind: PageVideoKind;
  title: string;
  /** An https URL, a same-origin path, or a library id that is not playable until a grant exists. */
  src: string;
  poster?: string;
  anonymized: boolean;
}

/** One document for the customer page and the bid page. */
export interface ComposedPage {
  origin: PageOrigin;
  slug: string;
  name: string;
  headline: string;
  lede: string;
  sections: readonly PageSection[];
  videos: readonly PageVideo[];
  anonymized: boolean;
}

/** A film the operator placed: a bid upload, an anonymised-library id, or an https URL. */
export type ChosenVideo =
  | { kind: 'asset'; id: string; title: string; src: string }
  | { kind: 'library'; id: string; title: string }
  | { kind: 'url'; url: string; title: string; anonymized?: boolean };

/**
 * Lines from a screening the operator attached. `null` means the source is not connected.
 * This function does not call a meeting tool.
 */
export interface MeetingSource {
  lines(): readonly string[] | null;
}

export interface NewsItem {
  title: string;
  url: string;
  published: string;
}

/** Headlines the operator confirmed. `null` means the source is not connected. This function does not fetch. */
export interface NewsSource {
  items(): readonly NewsItem[] | null;
}

export interface ComposePageInput {
  /** Customer slug, or a bid id when the page is a bid. */
  customer?: string;
  /** Uses `peek` only. A source that must be asked adds nothing here, because this function does not fetch. */
  story?: SuccessStorySource | null;
  /** A story the caller already resolved. Pass `null` when there is no story. */
  resolved?: CustomerLanding | null;
  meeting?: MeetingSource | null;
  news?: NewsSource | null;
  /** Filled sections from `assembleProposal`. Empty fields are already absent. */
  bid?: ProposalDocument | null;
  videos?: readonly ChosenVideo[];
  /** Drops the display name, client-specific claims, named films, and any line that contains the customer token. */
  anonymized?: boolean;
}

const NAMES: Readonly<Record<string, string>> = {
  amaris: 'Amaris',
  mantu: 'Mantu',
};

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const PAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CREDENTIAL_QUERY =
  /^(?:access_token|token|key|secret|password|passwd|credential|credentials|sig|signature|auth|jwt|api_key|apikey)$/i;

function isControl(code: number): boolean {
  return code <= 0x1f || code === 0x7f;
}

function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (isControl(value.charCodeAt(i))) return true;
  }
  return false;
}

function stripControls(value: string): string {
  let out = '';
  for (const char of value) {
    if (/[\p{Cc}\p{Cf}]/u.test(char)) continue;
    out += char;
  }
  return out;
}

/** A customer slug in lower case, or a bid id left as a ULID. */
export function pageKey(customer: string): string {
  const trimmed = customer.trim();
  if (ULID.test(trimmed)) return trimmed;
  return trimmed.toLowerCase();
}

function customerKey(customer: string): string {
  return canonicalLandingSlug(customer) ?? pageKey(customer);
}

export function landingChoice(cookieHeader: string, refusal: string | null): LandingChoice {
  if (hasTrackingCookie(cookieHeader)) return 'accepted';
  if (refusal === 'refused') return 'refused';
  return 'pending';
}

export function hasTrackingCookie(cookieHeader: string): boolean {
  return cookieHeader.split(';').some((part) => {
    const [name, value] = part.trim().split('=');
    return name === LANDING_TRACK_COOKIE && typeof value === 'string' && value.length > 0;
  });
}

/** The document.cookie assignment for Accept. Secure only on https, so a plain local page can still store it. */
export function trackingCookieAssignment(secure: boolean): string {
  const base = `${LANDING_TRACK_COOKIE}=accepted; Path=/; SameSite=Lax; Max-Age=${LANDING_TRACK_MAX_AGE}`;
  return secure ? `${base}; Secure` : base;
}

/** The name on the link, trimmed, without control or bidi characters. Empty when the operator did not name a recipient. */
export function visitorLabelFromLink(value: string | null | undefined): string {
  if (!value) return '';
  return stripControls(value.trim()).slice(0, 80);
}

/** An open is recorded only after Accept. Pending and Refuse produce nothing. */
export function landingOpenEvent(
  customer: string,
  choice: LandingChoice,
  at: number,
  label?: string,
): LandingOpen | null {
  const slug = pageKey(customer);
  if (choice !== 'accepted' || slug === '' || slug === 'montu' || !PAGE_ID.test(slug)) return null;
  const event: LandingOpen = { customer: slug, at };
  const name = visitorLabelFromLink(label);
  if (name !== '') event.label = name;
  return event;
}

/**
 * The open a server may store. Null for pending, Refuse, or a page id, name, or time it will not keep.
 * The caller still has to require the tracking choice before it writes.
 */
export function acceptLandingOpen(input: {
  choice: LandingChoice;
  pageId: unknown;
  label: unknown;
  at: unknown;
}): { pageId: string; label: string; at: number } | null {
  if (input.choice !== 'accepted') return null;
  if (typeof input.pageId !== 'string' || typeof input.label !== 'string') return null;
  if (typeof input.at !== 'number' || !Number.isSafeInteger(input.at) || input.at <= 0) return null;
  if (pageKey(input.pageId) === 'montu') return null;
  const pageId = canonicalLandingSlug(input.pageId) ?? pageKey(input.pageId);
  const label = visitorLabelFromLink(input.label);
  if (!PAGE_ID.test(pageId) || label === '') return null;
  return { pageId, label, at: input.at };
}

function credentialQuery(search: string): boolean {
  const raw = search.replace(/^[?#]/, '');
  if (raw === '') return false;
  for (const part of raw.split('&')) {
    const eq = part.indexOf('=');
    const key = eq === -1 ? part : part.slice(0, eq);
    let decoded: string;
    try {
      decoded = decodeURIComponent(key.replaceAll('+', ' '));
    } catch {
      decoded = key;
    }
    if (CREDENTIAL_QUERY.test(decoded)) return true;
  }
  return false;
}

function authorityHasUserinfo(value: string): boolean {
  const match = /^https:\/\/([^/?#]*)/i.exec(value);
  return match?.[1]?.includes('@') ?? false;
}

/** An https address with no userinfo, no credential in the query or fragment, and no private host. Anything else is dropped. */
export function publicHttpsUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > 2000 || hasControl(trimmed)) return null;
  if (/^(?:javascript|data):/i.test(trimmed)) return null;
  if (authorityHasUserinfo(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  if (credentialQuery(url.search) || credentialQuery(url.hash) || pageHostBlocked(url.hostname)) {
    return null;
  }
  return url.href;
}

const PATH_BASE = 'https://vision.local';

/** True when a same-origin path walks upward, including after percent-decoding. */
function unsafeFilmPath(path: string): boolean {
  let current = path;
  for (let i = 0; i < 4; i++) {
    if (current.includes('..') || current.includes('\\') || current.includes(':')) return true;
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return true;
    }
    if (next === current) return false;
    current = next;
  }
  return true;
}

/**
 * A source a `video` element may use: an https URL, or a same-origin path.
 * A library id, a `javascript:` URL, a `data:` URL, and any other scheme are omitted.
 * A path that collapses to `//host` is omitted, so the element cannot load another site.
 */
export function playableVideoSrc(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    if (trimmed.length > 2000 || hasControl(trimmed)) return null;
    if (unsafeFilmPath(trimmed)) return null;
    let url: URL;
    try {
      url = new URL(trimmed, PATH_BASE);
    } catch {
      return null;
    }
    if (url.origin !== PATH_BASE || credentialQuery(url.search)) return null;
    const result = `${url.pathname}${url.search}`;
    return /^\/(?!\/)/.test(result) ? result : null;
  }
  return publicHttpsUrl(trimmed);
}

/**
 * A film address the document may cite.
 * A playable source is cited as the page would play it.
 * A library id is cited as itself. Any other value is omitted.
 */
export function citedFilmSrc(value: string): string | null {
  const playable = playableVideoSrc(value);
  if (playable) return playable;
  const trimmed = value.trim();
  if (ULID.test(trimmed)) return trimmed;
  return null;
}

/** One document line. Controls and line breaks are removed. */
export function documentLine(value: string): string {
  return plain(value);
}

/** The sentence the page shows about where its stories came from. A bid page has none. */
export function landingSourceNote(origin: PageOrigin): string {
  if (origin === 'local-sample') {
    return 'These stories are a local sample. Spotlight Rev is not connected, so nothing was pulled from it.';
  }
  if (origin === 'spotlight-rev') return 'Stories on this page were pulled from Spotlight Rev.';
  return '';
}

/** A film title as one document line. Controls and line breaks are removed. */
export function citedFilmTitle(value: string): string {
  return documentLine(value);
}

function videoOf(video: LandingVideo): LandingVideo {
  if (!video.poster) return { src: video.src, title: video.title };
  return { src: video.src, title: video.title, poster: video.poster };
}

function pageFromStory(
  origin: StoryOrigin,
  slug: string,
  story: SpotlightStory,
): CustomerLanding | null {
  if (story.video.src.trim() === '' || story.title.trim() === '') return null;
  const name = NAMES[slug] ?? slug;
  return {
    origin,
    slug,
    name,
    headline: story.title,
    lede: story.summary,
    work: story.work,
    story: {
      id: story.id,
      title: story.title,
      summary: story.summary,
      outcome: story.outcome,
    },
    video: videoOf(story.video),
  };
}

const AMARIS: CustomerLanding = {
  origin: 'local-sample',
  slug: 'amaris',
  name: 'Amaris',
  headline: 'The film stays in the room.',
  lede: 'Amaris is part of Mantu, not a customer. The teams were mailing finished explainers. Those films go on a page the customer can open, with the file kept off the attachment.',
  work: [
    'A screening room for the Talk to Data explainer, with chapters and no download.',
    'Amaris is part of Mantu. Mantu is the company.',
    'This page, so the account team can send the film before the meeting.',
  ],
  story: {
    id: 'amaris-room',
    title: 'Customer films stay in the room',
    summary:
      'The account team needed one place to show the work already done with Amaris, and a film the customer could watch without a file transfer.',
    outcome: 'They send this page. Who opened it is recorded only after the person accepts.',
  },
  video: {
    src: '/landings/amaris.mp4',
    poster: '/landings/amaris.jpg',
    title: 'Talk to Data, embedded for Amaris',
  },
};

const MANTU: CustomerLanding = {
  origin: 'local-sample',
  slug: 'mantu',
  name: 'Mantu',
  headline: 'Watch the operations review before the bid.',
  lede: 'Mantu asked for the warehouse story in the room, not as a slide of a link. The film is on this page, next to the work already done.',
  work: [
    'A short operations film cut for the review.',
    'The written scope beside the film: one region, the delivery plan, the open questions.',
    'A page that stays readable on a phone in the corridor before the meeting.',
  ],
  story: {
    id: 'mantu-review',
    title: 'The operations review, watched before the bid',
    summary:
      "Mantu's operations lead wanted the film in hand before the proposal meeting. An attachment kept going missing in the thread.",
    outcome:
      'The review starts from the film on this page. The proposal that follows cites the page.',
  },
  video: {
    src: '/landings/mantu.mp4',
    poster: '/landings/mantu.jpg',
    title: 'Operations review, embedded for Mantu',
  },
};

const LOCAL: Readonly<Record<string, CustomerLanding>> = {
  amaris: AMARIS,
  mantu: MANTU,
};

export const localSampleSource: SuccessStorySource = {
  id: 'local-sample',
  peek(customer) {
    return LOCAL[customerKey(customer)] ?? null;
  },
  landing(customer) {
    return Promise.resolve(LOCAL[customerKey(customer)] ?? null);
  },
};

export function spotlightRevSource(client: SpotlightRevClient): SuccessStorySource {
  return {
    id: 'spotlight-rev',
    peek() {
      return undefined;
    },
    async landing(customer) {
      const slug = customerKey(customer);
      const stories = await client.successStories(slug);
      const first = stories.find(
        (story) => story.title.trim() !== '' && playableVideoSrc(story.video.src) !== null,
      );
      if (!first) return localSampleSource.landing(customer);
      return pageFromStory('spotlight-rev', slug, first);
    },
  };
}

/** Spotlight Rev when a client is connected. The local Amaris and Mantu sample otherwise. */
export function storySource(client: SpotlightRevClient | null): SuccessStorySource {
  return client ? spotlightRevSource(client) : localSampleSource;
}

/**
 * A meeting tool the operator connected. Nothing in this repo constructs one,
 * and this type holds no host and no token.
 */
export interface MeetingClient {
  /**
   * Questions on the screening the operator attached.
   * Null when that screening is not attached.
   */
  questions(): readonly BriefQuestion[] | null;
}

/**
 * A news source the operator connected. `confirmed` is the list they already
 * accepted. This type does not fetch, and it holds no credential.
 */
export interface NewsClient {
  /** Null when the source is not connected. */
  confirmed(): readonly NewsItem[] | null;
}

const disconnectedMeeting: MeetingSource = {
  lines() {
    return null;
  },
};

const disconnectedNews: NewsSource = {
  items() {
    return null;
  },
};

function plain(value: string): string {
  return stripControls(value.replace(/\s+/g, ' ')).trim();
}

/** One unresolved line, in the same order `meetingBrief` already grouped. Resolved items are omitted. */
function meetingLine(question: BriefQuestion): string {
  const body = plain(question.body);
  if (body === '') return '';
  const who = plain(question.askedBy);
  const film = plain(question.videoTitle ?? '');
  const speaker = who === '' ? '' : film === '' ? who : `${who} (${film})`;
  const asked = speaker === '' ? body : `${speaker}: ${body}`;
  if (question.status !== 'answered') return asked;
  const answer = plain(question.answer ?? '');
  return answer === '' ? asked : `${asked} Answer: ${answer}`;
}

function linesFromBrief(brief: MeetingBrief): string[] {
  const lines: string[] = [];
  for (const question of [...brief.open, ...brief.awaitingConfirmation]) {
    const line = meetingLine(question);
    if (line !== '') lines.push(line);
  }
  return lines;
}

/**
 * Meeting lines when a client is connected. A null client is not connected:
 * `lines()` is null, and `composePage` adds no meeting section.
 */
export function meetingSource(client: MeetingClient | null): MeetingSource {
  if (!client) return disconnectedMeeting;
  return {
    lines() {
      const questions = client.questions();
      if (questions === null) return null;
      return linesFromBrief(meetingBrief(questions));
    },
  };
}

/**
 * Confirmed headlines when a client is connected. A null client is not connected:
 * `items()` is null, and `composePage` adds no news section. This does not fetch.
 */
export function newsSource(client: NewsClient | null): NewsSource {
  if (!client) return disconnectedNews;
  return {
    items() {
      const confirmed = client.confirmed();
      if (confirmed === null) return null;
      return confirmed.map((item) => ({
        title: item.title,
        url: item.url,
        published: item.published,
      }));
    },
  };
}

function containsToken(text: string, tokens: readonly string[]): boolean {
  const hay = text.toLowerCase();
  return tokens.some((token) => token.length >= 3 && hay.includes(token));
}

function customerTokens(name: string, slug: string, customer: string | undefined): string[] {
  const found = new Set<string>();
  const add = (value: string | undefined) => {
    if (!value) return;
    const trimmed = value.trim();
    if (trimmed === '' || ULID.test(trimmed)) return;
    const token = trimmed.toLowerCase();
    if (token.length >= 3) found.add(token);
  };
  add(name);
  add(slug);
  add(customer);
  return [...found];
}

function storyOn(input: ComposePageInput): CustomerLanding | null {
  if (input.resolved !== undefined) return input.resolved;
  if (!input.story || input.customer === undefined || input.customer.trim() === '') return null;
  return input.story.peek(input.customer) ?? null;
}

function storySections(story: CustomerLanding): PageSection[] {
  return [
    ...story.work.map((line, index) => ({
      id: `work-${index + 1}`,
      kind: 'work' as const,
      heading: '',
      body: line,
    })),
    { id: 'story', kind: 'story', heading: story.story.title, body: story.story.summary },
    { id: 'outcome', kind: 'outcome', heading: '', body: story.story.outcome },
  ];
}

function meetingSections(source: MeetingSource | null | undefined): PageSection[] {
  if (!source) return [];
  const lines = source.lines();
  if (!lines) return [];
  return lines
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line, index) => ({
      id: `meeting-${index + 1}`,
      kind: 'meeting' as const,
      heading: 'Meeting',
      body: line,
    }));
}

function newsSections(source: NewsSource | null | undefined): PageSection[] {
  if (!source) return [];
  const items = source.items();
  if (!items) return [];
  const sections: PageSection[] = [];
  for (const [index, item] of items.entries()) {
    const title = item.title.trim();
    const url = publicHttpsUrl(item.url);
    if (title === '' || !url) continue;
    sections.push({
      id: `news-${index + 1}`,
      kind: 'news',
      heading: title,
      body: item.published.trim(),
      url,
    });
  }
  return sections;
}

function bidSections(bid: ProposalDocument | null | undefined): PageSection[] {
  if (!bid) return [];
  return bid.sections
    .filter((section) => section.value.trim() !== '')
    .map((section) => ({
      id: section.id,
      kind: 'bid' as const,
      heading: section.label,
      body: section.value.trim(),
    }));
}

function keepSection(
  section: PageSection,
  anonymized: boolean,
  tokens: readonly string[],
): boolean {
  if (section.heading.trim() === '' && section.body.trim() === '') return false;
  if (!anonymized) return true;
  if (section.id === 'client_claim') return false;
  if (containsToken(section.heading, tokens) || containsToken(section.body, tokens)) return false;
  if (section.url && containsToken(section.url, tokens)) return false;
  return true;
}

function sampleFilm(story: CustomerLanding, anonymized: boolean): PageVideo | null {
  if (anonymized) return null;
  const src = playableVideoSrc(story.video.src);
  const title = story.video.title.trim();
  if (!src || title === '') return null;
  const poster = story.video.poster ? playableVideoSrc(story.video.poster) : null;
  return {
    id: `sample:${story.slug}`,
    kind: 'sample',
    title,
    src,
    ...(poster ? { poster } : {}),
    anonymized: false,
  };
}

function chosenFilm(
  video: ChosenVideo,
  anonymized: boolean,
  tokens: readonly string[],
): PageVideo | null {
  const title = video.title.trim() || 'Film';
  const raw = video.kind === 'url' ? video.url : video.kind === 'asset' ? video.src : video.id;
  if (anonymized && (containsToken(title, tokens) || containsToken(raw, tokens))) return null;
  if (video.kind === 'library') {
    if (!ULID.test(video.id)) return null;
    return { id: video.id, kind: 'library', title, src: video.id, anonymized: true };
  }
  if (anonymized && video.kind === 'asset') return null;
  if (anonymized && video.kind === 'url' && video.anonymized !== true) return null;
  const src = playableVideoSrc(raw);
  if (!src) return null;
  const marked = video.kind === 'url' && video.anonymized === true;
  return {
    id: video.kind === 'asset' ? video.id : src,
    kind: video.kind,
    title,
    src,
    anonymized: marked,
  };
}

/**
 * The customer page and the bid page, as one document.
 * It does not fetch, and it does not call a model. A source that is not connected adds nothing.
 * Anonymizing is the last step, so a later fill cannot put the customer name back.
 */
export function composePage(input: ComposePageInput): ComposedPage | null {
  const story = storyOn(input);
  const bid = input.bid ?? null;
  if (!story && !bid) return null;
  const requested = input.customer ?? story?.slug ?? '';
  const slug = canonicalLandingSlug(requested) ?? pageKey(requested);
  if (slug !== '' && !PAGE_ID.test(slug)) return null;
  const anonymized = input.anonymized === true;
  const displayName = story?.name ?? bid?.companyLabel ?? '';
  const headline = story?.headline ?? bid?.title ?? '';
  const lede = story?.lede ?? '';
  const tokens = customerTokens(displayName, slug, input.customer);
  const sections = [
    ...(story ? storySections(story) : []),
    ...meetingSections(input.meeting),
    ...newsSections(input.news),
    ...bidSections(bid),
  ].filter((section) => keepSection(section, anonymized, tokens));
  const videos: PageVideo[] = [];
  const seen = new Set<string>();
  const add = (video: PageVideo | null) => {
    if (!video) return;
    const key = `${video.kind}\n${video.id}\n${video.src}`;
    if (seen.has(key) || videos.some((shown) => shown.src === video.src)) return;
    seen.add(key);
    videos.push(video);
  };
  if (story) add(sampleFilm(story, anonymized));
  for (const video of input.videos ?? []) add(chosenFilm(video, anonymized, tokens));
  return {
    origin: story ? story.origin : 'bid',
    slug,
    name: anonymized ? '' : displayName,
    headline: anonymized && containsToken(headline, tokens) ? '' : headline,
    lede: anonymized && containsToken(lede, tokens) ? '' : lede,
    sections,
    videos,
    anonymized,
  };
}

/** Staff context on a generated page. Longer notes are refused, not cut. */
export const LANDING_CONTEXT_LIMIT = 2000;

/**
 * One customer page from the context staff wrote.
 * Amaris and Mantu only. The older spelling is not a page.
 * The local sample supplies the film. This does not fetch, and it does not call a model.
 */
export function landingFromContext(input: {
  customer: string;
  context: string;
}): ComposedPage | null {
  const slug = canonicalLandingSlug(input.customer);
  if (!slug) return null;
  const context = stripControls(input.context).replace(/\s+/g, ' ').trim();
  if (context === '' || context.length > LANDING_CONTEXT_LIMIT) return null;
  const story = storySource(null).peek(slug);
  if (!story) return null;
  return composePage({
    customer: slug,
    resolved: story,
    meeting: meetingSource(null),
    news: newsSource(null),
    bid: {
      title: story.headline,
      companyLabel: story.name,
      sections: [{ id: 'context_note', label: 'Context', value: context }],
      images: [],
      videos: [],
    },
  });
}
