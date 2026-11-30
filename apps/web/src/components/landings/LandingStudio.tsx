import {
  LANDING_CONTEXT_LIMIT,
  landingDocumentSentence,
  landingFilmChoices,
  landingFilmNamesCustomer,
  landingFromContext,
  landingPasswordPolicy,
  landingShareExpiryAllowed,
  landingStudioChoice,
  landingStudioSearch,
  makeLandingSlug,
  selectArchetype,
  studioLandingDocuments,
  studioLandingPack,
  synthesizePersonalizedLanding,
  type LandingArchetype,
  type LandingCustomer,
  type LandingInputDocument,
  type LandingInputFact,
  type LandingInputProposal,
  type LandingQualityReport,
  type NewsItem,
  type PersonalizedLandingSpec,
  type SynthesizeLandingInput,
} from '@vision/core';
import { RotateCcw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ArchetypePicker } from '@/components/landings/ArchetypePicker';
import {
  ContextSourcesPanel,
  type StudioBidItem,
  type StudioFactItem,
  type StudioKnowledgeItem,
  type StudioScreeningItem,
  type UploadedPreviewFile,
} from '@/components/landings/ContextSourcesPanel';
import {
  SavedLandingsRail,
  type SavedLandingSummary,
} from '@/components/landings/SavedLandingsRail';
import { StudioModelPanel, type StudioModelStatus } from '@/components/landings/StudioModelPanel';
import {
  StudioPreviewStage,
  type BuiltLandingState,
} from '@/components/landings/StudioPreviewStage';
import {
  VisionVideoPicker,
  studioVideoToAttachment,
  type StudioVideoItem,
} from '@/components/landings/VisionVideoPicker';
import { CopyButton } from '@/components/share/CopyLink';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label } from '@/components/ui/input';
import { ApiError, api } from '@/lib/api';
import '@/styles/landing-studio.css';

interface ShareRow {
  id: string;
  expiresAt: number;
  revokedAt: number | null;
  downloadAllowed: boolean;
  watermarkEnabled: boolean;
  anonymized: boolean;
  recipients: string[];
  opens: number;
  /** Opens by someone who was not on the recipient list. */
  forwarded?: number;
  /** Addresses that opened the document, earliest first. */
  opened?: { email: string; at: number }[];
  /** The film locked into the share. Null keeps the local sample. Shown as text, never as a link. */
  film: string | null;
  /** True when the share has a password. The hash itself is never sent. */
  password: boolean;
}

interface StudioSourcesResponse {
  videos: StudioVideoItem[];
  bids: StudioBidItem[];
  knowledge: StudioKnowledgeItem[];
  screenings: StudioScreeningItem[];
  facts: StudioFactItem[];
  model: StudioModelStatus;
}

interface GenerateLandingResponse {
  id: string | null;
  slug: string;
  status: 'draft' | 'published' | 'archived';
  engine: string;
  spec: PersonalizedLandingSpec;
  quality: LandingQualityReport;
  saved: boolean;
}

interface PersonalizedDetailResponse {
  id: string;
  slug: string;
  customer: LandingCustomer;
  recipientCompany: string;
  title: string;
  status: 'draft' | 'published' | 'archived';
  archetype: LandingArchetype;
  anonymized: boolean;
  engine: string;
  spec: PersonalizedLandingSpec;
  quality: LandingQualityReport;
  videos: { videoId: string; position: number; caption: string | null; featured: boolean }[];
  publicUrl: string | null;
}

export interface LandingStudioProps {
  /** Enables the wide side-by-side split workbench (used on `/bids/studio`). */
  fullStage?: boolean;
}

function defaultExpiry(): string {
  const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isPlainTextFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return name.endsWith('.txt') || name.endsWith('.md') || file.type.startsWith('text/');
}

async function readPreviewFile(file: File): Promise<UploadedPreviewFile> {
  let previewText = `Uploaded briefing document (${file.name}) attached for full extraction on generation.`;
  if (isPlainTextFile(file) && typeof file.text === 'function') {
    try {
      const text = (await file.text()).trim();
      if (text !== '') {
        previewText = text.slice(0, 4000);
      }
    } catch {
      // Keep fallback summary if browser blocks reading file text.
    }
  }
  return {
    id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
    file,
    previewText,
  };
}

async function postMultipartGenerate(formData: FormData): Promise<GenerateLandingResponse> {
  const response = await fetch('/api/landing-pages/studio/generate', {
    method: 'POST',
    headers: {
      'X-Vision-Request': '1',
      Accept: 'application/json',
    },
    credentials: 'same-origin',
    body: formData,
  });
  const text = await response.text();
  let payload: unknown;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
  }
  if (!response.ok) {
    const errObj = (payload as { error?: { code?: unknown; message?: unknown } } | undefined)
      ?.error;
    throw new ApiError(
      response.status,
      typeof errObj?.code === 'string' ? errObj.code : `http_${response.status}`,
      typeof errObj?.message === 'string' && errObj.message
        ? errObj.message
        : 'Could not generate the landing page.',
    );
  }
  return payload as GenerateLandingResponse;
}

function useStudioPage(slug: string, name: string) {
  const [film, setFilm] = useState('');
  const [anonymized, setAnonymized] = useState(false);
  const [recipients, setRecipients] = useState('');
  const [expires, setExpires] = useState(defaultExpiry);
  const [password, setPassword] = useState('');
  const [downloadAllowed, setDownloadAllowed] = useState(false);
  const [watermarkEnabled, setWatermarkEnabled] = useState(false);
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [createPending, setCreatePending] = useState(false);
  const [ready, setReady] = useState(false);
  const creating = useRef(false);

  const search = landingStudioSearch(film, anonymized, { name, slug });
  const hiddenAsset = anonymized && landingStudioChoice(film, '1').video?.kind === 'asset';
  const namedFilm =
    anonymized &&
    !hiddenAsset &&
    landingStudioChoice(film, '1').video?.kind === 'url' &&
    landingFilmNamesCustomer(film, name, slug);
  const rejected = film.trim() !== '' && !search.includes('film=') && !hiddenAsset && !namedFilm;
  const passwordProblem = password !== '' && landingPasswordPolicy(password) !== 'ok';
  const expiryProblem =
    expires !== '' && !landingShareExpiryAllowed(new Date(expires).getTime(), Date.now());

  async function load() {
    try {
      const body = await api<{ shares: ShareRow[] }>(`/api/landing-pages/${slug}/shares`);
      setShares(body.shares);
    } catch {
      setShares([]);
    }
  }

  useEffect(() => {
    let live = true;
    void api<{ shares: ShareRow[] }>(`/api/landing-pages/${slug}/shares`).then(
      (body) => {
        if (live) setShares(body.shares);
      },
      () => {
        if (live) setShares([]);
      },
    );
    void api<{ passed?: boolean }>(`/api/landing-pages/${slug}/pack`).then(
      (body) => {
        if (live) setReady(body.passed === true);
      },
      () => {
        if (live) setReady(false);
      },
    );
    return () => {
      live = false;
    };
  }, [slug]);

  async function createShare(event: FormEvent) {
    event.preventDefault();
    if (creating.current) return;
    setError('');
    if (rejected) {
      setError('That film cannot be used.');
      return;
    }
    if (hiddenAsset) return;
    if (namedFilm) return;
    if (passwordProblem) return;
    if (expiryProblem) return;
    creating.current = true;
    setCreatePending(true);
    const recipientEmails = recipients
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    try {
      const created = await api<{ url: string }>(`/api/landing-pages/${slug}/shares`, {
        method: 'POST',
        body: {
          recipientEmails,
          expiresAt: new Date(expires).getTime(),
          ...(password ? { password } : {}),
          downloadAllowed,
          watermarkEnabled,
          ...(film.trim() !== '' ? { film } : {}),
          anonymized,
        },
      });
      setLink(created.url);
      setPassword('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the link');
    } finally {
      creating.current = false;
      setCreatePending(false);
    }
  }

  function showLink(id: string) {
    setError('');
    void api<{ url: string }>(`/api/landing-pages/shares/${id}/link`).then(
      (body) => setLink(body.url),
      () => setError('Could not show the link'),
    );
  }

  function revoke(id: string) {
    void api(`/api/landing-pages/shares/${id}/revoke`, { method: 'POST' }).then(
      () => {
        setLink('');
        setError('');
        return load();
      },
      () => setError('Could not revoke the link'),
    );
  }

  return {
    film,
    setFilm,
    anonymized,
    setAnonymized,
    recipients,
    setRecipients,
    expires,
    setExpires,
    password,
    setPassword,
    downloadAllowed,
    setDownloadAllowed,
    watermarkEnabled,
    setWatermarkEnabled,
    shares,
    link,
    error,
    createPending,
    search,
    rejected,
    hiddenAsset,
    namedFilm,
    passwordProblem,
    expiryProblem,
    ready,
    createShare,
    showLink,
    revoke,
  };
}

type StudioPage = ReturnType<typeof useStudioPage> & { slug: string; name: string };

const areaClass =
  'min-h-24 w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground placeholder:text-muted-foreground transition-[border-color,box-shadow] duration-150 focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

const selectClass =
  'h-12 w-full min-w-0 rounded-xl border border-input bg-card px-4 text-base text-foreground transition-[border-color,box-shadow] duration-150 focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

function Choice({
  id,
  label,
  accessibleName,
  status,
  on,
  onChange,
}: {
  id: string;
  label: string;
  accessibleName: string;
  status: string;
  on: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-6">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-heading">
          {label}
        </label>
        <p className="mt-1 text-sm text-muted-foreground">{status}</p>
      </div>
      <Checkbox
        id={id}
        aria-label={accessibleName}
        checked={on}
        onCheckedChange={(value) => onChange(value === true)}
      />
    </div>
  );
}

function LandingPage({ page }: { page: StudioPage }) {
  const {
    slug,
    name,
    film,
    setFilm,
    anonymized,
    setAnonymized,
    search,
    rejected,
    hiddenAsset,
    namedFilm,
    ready,
  } = page;
  return (
    <article className="grid min-w-0 gap-8 border-t border-border py-10 first:border-t-0 first:pt-0 sm:py-12">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 max-w-xl">
          <h3 className="text-xl text-heading">{name}</h3>
          <p className="mt-2 text-base leading-relaxed text-muted-foreground">
            Public. A visitor opens this with no sign-in.
          </p>
          {ready ? <p className="mt-2 text-sm text-muted-foreground">The page is ready.</p> : null}
        </div>
        <Button asChild variant="secondary" className="w-fit">
          <Link to={`/for/${slug}${search}`}>{`Open ${name}`}</Link>
        </Button>
      </div>
      <div className="max-w-2xl">
        <Label htmlFor={`film-choice-${slug}`}>Choose a film</Label>
        <select
          id={`film-choice-${slug}`}
          aria-label={`${name} Choose a film`}
          className="mb-4 h-12 w-full rounded-xl border border-input bg-card px-4 text-base text-foreground"
          value={landingFilmChoices(slug).some((item) => item.src === film) ? film : ''}
          onChange={(event) => setFilm(event.target.value)}
        >
          <option value="">Local sample film</option>
          {landingFilmChoices(slug).map((item) => (
            <option key={item.src} value={item.src}>
              {item.label}
            </option>
          ))}
        </select>
        <Label htmlFor={`film-${slug}`}>Chosen video</Label>
        <Input
          id={`film-${slug}`}
          aria-label={`${name} Chosen video`}
          value={film}
          placeholder="https:// address or a Vision asset path"
          aria-invalid={rejected || hiddenAsset || namedFilm ? true : undefined}
          aria-describedby={
            rejected
              ? `film-error-${slug} film-hint-${slug}`
              : hiddenAsset
                ? `film-asset-${slug} film-hint-${slug}`
                : namedFilm
                  ? `film-named-${slug} film-hint-${slug}`
                  : `film-hint-${slug}`
          }
          onChange={(event) => setFilm(event.target.value)}
        />
        {rejected ? (
          <p id={`film-error-${slug}`} className="mt-2 text-sm text-danger" role="alert">
            That film cannot be used.
          </p>
        ) : null}
        {hiddenAsset ? (
          <p id={`film-asset-${slug}`} className="mt-2 text-sm text-danger" role="alert">
            An anonymized page cannot use a Vision asset path.
          </p>
        ) : null}
        {namedFilm ? (
          <p id={`film-named-${slug}`} className="mt-2 text-sm text-danger" role="alert">
            An anonymized page cannot use a film that names the customer.
          </p>
        ) : null}
        <p id={`film-hint-${slug}`} className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Leave this empty and the local sample film stays on the page.
        </p>
      </div>
      <div className="max-w-2xl">
        <Choice
          id={`anonymized-${slug}`}
          label="Anonymized"
          accessibleName={`${name} Anonymized`}
          status={anonymized ? 'Anonymized' : 'Not anonymized'}
          on={anonymized}
          onChange={setAnonymized}
        />
      </div>
    </article>
  );
}

function DocumentSend({ page }: { page: StudioPage }) {
  const linkField = useRef<HTMLInputElement>(null);
  const {
    slug,
    name,
    search,
    recipients,
    setRecipients,
    expires,
    setExpires,
    password,
    setPassword,
    downloadAllowed,
    setDownloadAllowed,
    watermarkEnabled,
    setWatermarkEnabled,
    shares,
    link,
    error,
    createPending,
    passwordProblem,
    expiryProblem,
    createShare,
    showLink,
    revoke,
  } = page;
  const packLink = studioLandingPack(slug);

  return (
    <article className="grid min-w-0 gap-10 border-t border-border py-12 first:border-t-0 first:pt-0 sm:py-16">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <h3 className="text-xl text-heading">{name}</h3>
        <p className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {studioLandingDocuments(slug, search).map((file) => (
            <a
              key={file.href}
              className="font-medium text-heading underline decoration-border underline-offset-4 hover:decoration-heading"
              href={file.href}
              aria-label={`${name} ${file.label}`}
            >
              {file.label}
            </a>
          ))}
          <a
            className="font-medium text-heading underline decoration-border underline-offset-4 hover:decoration-heading"
            href={packLink.href}
            aria-label={`${name} ${packLink.label}`}
          >
            {packLink.label}
          </a>
        </p>
      </div>
      <form className="grid max-w-2xl gap-8" onSubmit={(event) => void createShare(event)}>
        <div>
          <Label htmlFor={`recipients-${slug}`}>Recipients</Label>
          <textarea
            id={`recipients-${slug}`}
            aria-label={`${name} Recipients`}
            className={areaClass}
            required
            value={recipients}
            onChange={(event) => setRecipients(event.target.value)}
          />
        </div>
        <div className="grid gap-8 sm:grid-cols-2">
          <div>
            <Label htmlFor={`expiry-${slug}`}>Expiry</Label>
            <Input
              id={`expiry-${slug}`}
              aria-label={`${name} Expiry`}
              type="datetime-local"
              required
              value={expires}
              aria-invalid={expiryProblem ? true : undefined}
              aria-describedby={expiryProblem ? `expiry-error-${slug}` : undefined}
              onChange={(event) => setExpires(event.target.value)}
            />
            {expiryProblem ? (
              <p id={`expiry-error-${slug}`} className="mt-2 text-sm text-danger" role="alert">
                Choose an expiry between 5 minutes and 366 days.
              </p>
            ) : null}
          </div>
          <div>
            <Label htmlFor={`password-${slug}`}>Password</Label>
            <Input
              id={`password-${slug}`}
              aria-label={`${name} Password`}
              type="password"
              autoComplete="new-password"
              value={password}
              aria-invalid={passwordProblem ? true : undefined}
              aria-describedby={passwordProblem ? `password-error-${slug}` : undefined}
              onChange={(event) => setPassword(event.target.value)}
            />
            {passwordProblem ? (
              <p id={`password-error-${slug}`} className="mt-2 text-sm text-danger" role="alert">
                Use 8 to 200 characters, or leave the password empty.
              </p>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">Optional.</p>
            )}
          </div>
        </div>
        <div className="grid gap-6">
          <Choice
            id={`download-${slug}`}
            label="Download"
            accessibleName={`${name} Download`}
            status={downloadAllowed ? 'On' : 'Off'}
            on={downloadAllowed}
            onChange={setDownloadAllowed}
          />
          <Choice
            id={`watermark-${slug}`}
            label="Watermark"
            accessibleName={`${name} Watermark`}
            status={watermarkEnabled ? 'On' : 'Off'}
            on={watermarkEnabled}
            onChange={setWatermarkEnabled}
          />
        </div>
        <div>
          <Button type="submit" disabled={createPending}>{`Create the ${name} link`}</Button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </form>
      {link ? (
        <div className="grid max-w-2xl gap-4 rounded-3xl bg-accent px-5 py-5 sm:px-6">
          <Label htmlFor={`link-${slug}`}>Document link</Label>
          <Input
            id={`link-${slug}`}
            aria-label={`${name} Document link`}
            ref={linkField}
            readOnly
            value={link}
            onFocus={(event) => event.currentTarget.select()}
          />
          <div>
            <CopyButton text={link} fallback={linkField} label={`Copy the ${name} link`} />
          </div>
        </div>
      ) : null}
      {shares.length === 0 ? (
        <p className="text-sm text-muted-foreground">No shares</p>
      ) : (
        <ul className="grid min-w-0">
          {shares.map((share) => {
            const expired = share.revokedAt === null && share.expiresAt <= Date.now();
            return (
              <li key={share.id} className="grid gap-3 border-t border-border py-5 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <p className="min-w-0 text-base text-heading">{share.recipients.join(', ')}</p>
                  <p className="shrink-0 tabular-nums text-muted-foreground">{share.opens} opens</p>
                </div>
                <p className="text-muted-foreground">
                  {new Date(share.expiresAt).toLocaleString()}
                  {share.downloadAllowed ? ' · Download' : ''}
                  {share.watermarkEnabled ? ' · Watermark' : ''}
                  {share.anonymized ? ' · Anonymized' : ''}
                  {share.password ? ' · Password' : ''}
                  {share.forwarded ? ' · Forwarded' : ''}
                  {expired ? ' · Expired' : ''}
                  {share.revokedAt ? ' · Revoked' : ''}
                </p>
                {share.opened && share.opened.length > 0 ? (
                  <ul className="grid min-w-0">
                    {share.opened.map((open) => (
                      <li key={open.email} className="text-muted-foreground">
                        {open.email}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {share.film ? (
                  <p className="break-all text-muted-foreground">{share.film}</p>
                ) : (
                  <p className="text-muted-foreground">Local sample</p>
                )}
                {share.revokedAt ? null : (
                  <div className="flex flex-wrap gap-2">
                    {expired ? null : (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        aria-label={
                          share.recipients.length === 0
                            ? `Show the ${name} link`
                            : `Show the ${name} link for ${share.recipients.join(', ')}`
                        }
                        onClick={() => showLink(share.id)}
                      >
                        {`Show the ${name} link`}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      aria-label={
                        share.recipients.length === 0
                          ? `Revoke the ${name} link`
                          : `Revoke the ${name} link for ${share.recipients.join(', ')}`
                      }
                      onClick={() => revoke(share.id)}
                    >
                      Revoke
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}

function GenerateWorkbench({ fullStage }: { fullStage: boolean }) {
  // Core briefing inputs
  const [customer, setCustomer] = useState<LandingCustomer>('mantu');
  const [recipientCompany, setRecipientCompany] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [context, setContext] = useState('');
  const [archetype, setArchetype] = useState<LandingArchetype | 'auto'>('auto');
  const [anonymized, setAnonymized] = useState(false);

  // Vision library & grounding source selections
  const [selectedVideoIds, setSelectedVideoIds] = useState<string[]>([]);
  const [files, setFiles] = useState<UploadedPreviewFile[]>([]);
  const [selectedKnowledgeIds, setSelectedKnowledgeIds] = useState<string[]>([]);
  const [selectedBidId, setSelectedBidId] = useState<string | null>(null);
  const [selectedScreeningId, setSelectedScreeningId] = useState<string | null>(null);
  const [meetingNotes, setMeetingNotes] = useState('');
  const [includeCompanyFacts, setIncludeCompanyFacts] = useState(true);
  const [news, setNews] = useState<NewsItem[]>([]);

  // Loaded server sources & saved personalized landings
  const [sources, setSources] = useState<StudioSourcesResponse>({
    videos: [],
    bids: [],
    knowledge: [],
    screenings: [],
    facts: [],
    model: { saved: false, provider: null, source: null },
  });
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [savedLandings, setSavedLandings] = useState<SavedLandingSummary[]>([]);

  // Build / publish / edit state
  const [built, setBuilt] = useState<BuiltLandingState | null>(null);
  const [dirtySinceBuild, setDirtySinceBuild] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [savingCopy, setSavingCopy] = useState(false);
  const [busyRailId, setBusyRailId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [stageError, setStageError] = useState('');

  const field = useRef<HTMLTextAreaElement>(null);
  const buildSeq = useRef(0);

  const loadSavedLandings = useCallback(async () => {
    try {
      const body = await api<{ items: SavedLandingSummary[] }>('/api/landing-pages/personalized');
      if (Array.isArray(body.items)) {
        setSavedLandings(body.items);
      }
    } catch {
      // Gracefully degrade when personalized storage endpoint is unavailable.
    }
  }, []);

  useEffect(() => {
    let live = true;
    void api<StudioSourcesResponse>('/api/landing-pages/studio/sources').then(
      (body) => {
        if (!live) return;
        setSources({
          videos: Array.isArray(body.videos) ? body.videos : [],
          bids: Array.isArray(body.bids) ? body.bids : [],
          knowledge: Array.isArray(body.knowledge) ? body.knowledge : [],
          screenings: Array.isArray(body.screenings) ? body.screenings : [],
          facts: Array.isArray(body.facts) ? body.facts : [],
          model: body.model ?? { saved: false, provider: null, source: null },
        });
        setSourcesLoading(false);
      },
      () => {
        if (live) setSourcesLoading(false);
      },
    );
    void api<{ items: SavedLandingSummary[] }>('/api/landing-pages/personalized').then(
      (body) => {
        if (live && Array.isArray(body.items)) {
          setSavedLandings(body.items);
        }
      },
      () => {
        // Ignore 404/network failures cleanly in partial-mock environments.
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const markDirty = () => {
    if (built !== null) setDirtySinceBuild(true);
  };

  // Build real-time client synthesis input for the instant pre-build Live Preview Stage.
  const liveSynthInput = useMemo<SynthesizeLandingInput>(() => {
    const videoById = new Map(sources.videos.map((v) => [v.id, v]));
    const attachedVideos = selectedVideoIds.flatMap((id, index) => {
      const found = videoById.get(id);
      if (!found || found.rightsBlock !== null) return [];
      if (anonymized && found.section !== 'anonymised') return [];
      return [studioVideoToAttachment(found, { featured: index === 0, anonymized })];
    });

    const docs: LandingInputDocument[] = [
      ...files.map((item) => {
        const cleanTitle = item.file.name
          .replace(/\.[^.]+$/, '')
          .replace(/[-_]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        return {
          id: item.id,
          title: cleanTitle || item.file.name,
          text: item.previewText,
          kind: 'Uploaded Document',
        };
      }),
      ...selectedKnowledgeIds.flatMap((id) => {
        const item = sources.knowledge.find((entry) => entry.id === id);
        if (!item) return [];
        const descriptor = [item.kind, item.sector, item.year ? String(item.year) : null]
          .filter(Boolean)
          .join(' · ');
        return [
          {
            id: item.id,
            title: item.title,
            text: descriptor
              ? `${item.title} (${descriptor}) — grounded Vision Knowledge reference.`
              : `${item.title} — grounded Vision Knowledge reference.`,
            kind: item.kind,
          },
        ];
      }),
    ];

    let proposal: LandingInputProposal | undefined;
    if (selectedBidId) {
      const bid = sources.bids.find((item) => item.id === selectedBidId);
      if (bid) {
        proposal = {
          id: bid.id,
          title: bid.title,
          sections: [
            {
              id: 'bid-summary',
              label: 'Proposal Scope',
              value: `${bid.title} (${bid.coverage.filled} of ${bid.coverage.total} completed proposal sections).`,
            },
          ],
        };
      }
    }

    const meetingQuestions: string[] = [];
    if (selectedScreeningId) {
      const screening = sources.screenings.find((item) => item.id === selectedScreeningId);
      if (screening) {
        const label = screening.title?.trim() || 'Vision screening room';
        meetingQuestions.push(
          `Review ${screening.questionCount} tracked ${screening.questionCount === 1 ? 'question' : 'questions'} from ${label}.`,
        );
      }
    }

    const companyFacts: LandingInputFact[] = includeCompanyFacts
      ? sources.facts
          .filter((fact) => fact.company === customer)
          .map((fact) => ({
            subject: fact.subject,
            value: fact.value,
            source: fact.source,
          }))
      : [];

    const trimmedContext = context.trim();
    const trimmedNotes = meetingNotes.trim();
    const trimmedCompany = anonymized ? '' : recipientCompany.trim();
    const trimmedRecipient = anonymized ? '' : recipientName.trim();

    return {
      customer,
      ...(trimmedCompany !== '' ? { recipientCompany: trimmedCompany } : {}),
      ...(trimmedRecipient !== '' ? { recipientName: trimmedRecipient } : {}),
      archetype,
      anonymized,
      ...(trimmedContext !== '' ? { context: trimmedContext } : {}),
      ...(docs.length > 0 ? { documents: docs } : {}),
      ...(proposal ? { proposal } : {}),
      ...(trimmedNotes !== '' ? { meetingNotes: trimmedNotes } : {}),
      ...(meetingQuestions.length > 0 ? { meetingQuestions } : {}),
      ...(companyFacts.length > 0 ? { companyFacts } : {}),
      ...(news.length > 0 ? { news } : {}),
      ...(attachedVideos.length > 0 ? { videos: attachedVideos } : {}),
    };
  }, [
    anonymized,
    archetype,
    context,
    customer,
    files,
    includeCompanyFacts,
    meetingNotes,
    news,
    recipientCompany,
    recipientName,
    selectedBidId,
    selectedKnowledgeIds,
    selectedScreeningId,
    selectedVideoIds,
    sources.bids,
    sources.facts,
    sources.knowledge,
    sources.screenings,
    sources.videos,
  ]);

  const liveResult = useMemo(() => synthesizePersonalizedLanding(liveSynthInput), [liveSynthInput]);

  const resolvedArchetype = useMemo(() => selectArchetype(liveSynthInput), [liveSynthInput]);

  const previewSlug = useMemo(
    () =>
      makeLandingSlug(
        anonymized ? 'brief' : customer,
        anonymized ? liveResult.spec.headline : recipientCompany.trim() || liveResult.spec.headline,
      ),
    [anonymized, customer, liveResult.spec.headline, recipientCompany],
  );

  const activeSpec = built !== null && !dirtySinceBuild ? built.spec : liveResult.spec;
  const activeQuality = built !== null && !dirtySinceBuild ? built.quality : liveResult.quality;

  async function handleAddFiles(incoming: File[]) {
    const read = await Promise.all(incoming.map(readPreviewFile));
    setFiles((prev) => [...prev, ...read].slice(0, 5));
    markDirty();
  }

  function handleAnonymizedChange(next: boolean) {
    setAnonymized(next);
    if (next) {
      const anonSet = new Set(
        sources.videos
          .filter((v) => v.section === 'anonymised' && v.rightsBlock === null)
          .map((v) => v.id),
      );
      setSelectedVideoIds((prev) => prev.filter((id) => anonSet.has(id)));
    }
    markDirty();
  }

  function resetDraft() {
    setCustomer('mantu');
    setRecipientCompany('');
    setRecipientName('');
    setContext('');
    setArchetype('auto');
    setAnonymized(false);
    setSelectedVideoIds([]);
    setFiles([]);
    setSelectedKnowledgeIds([]);
    setSelectedBidId(null);
    setSelectedScreeningId(null);
    setMeetingNotes('');
    setIncludeCompanyFacts(true);
    setNews([]);
    setBuilt(null);
    setDirtySinceBuild(false);
    setError('');
    setStageError('');
  }

  async function handleGenerate(event: FormEvent) {
    event.preventDefault();
    const trimmedContext = context.trim();
    const hasAttachedSources =
      files.length > 0 ||
      selectedKnowledgeIds.length > 0 ||
      selectedBidId !== null ||
      selectedScreeningId !== null ||
      meetingNotes.trim() !== '';

    if (trimmedContext.length > LANDING_CONTEXT_LIMIT) {
      setBuilt(null);
      setError('Use at most 2,000 characters.');
      field.current?.focus();
      return;
    }

    if (trimmedContext.length === 0 && !hasAttachedSources) {
      setBuilt(null);
      setError('Add the customer context.');
      field.current?.focus();
      return;
    }

    if (trimmedContext.length > 0 && !hasAttachedSources && !anonymized) {
      const check = landingFromContext({ customer, context });
      const shown = check?.sections.some((section) => section.id === 'context_note') === true;
      if (!check || !shown) {
        setBuilt(null);
        setError('That page cannot be generated.');
        field.current?.focus();
        return;
      }
    }

    setError('');
    setStageError('');

    // Synchronously promote live preview into Built state so preview & status appear immediately.
    const seq = ++buildSeq.current;
    setBuilt({
      id: null,
      slug: previewSlug,
      status: 'draft',
      engine: 'deterministic',
      saved: false,
      publicUrl: null,
      spec: liveResult.spec,
      quality: liveResult.quality,
    });
    setDirtySinceBuild(false);
    setGenerating(true);

    try {
      let response: GenerateLandingResponse;
      const validVideoIds = selectedVideoIds.filter((id) => {
        const video = sources.videos.find((v) => v.id === id);
        if (!video || video.rightsBlock !== null) return false;
        return !anonymized || video.section === 'anonymised';
      });

      if (files.length > 0) {
        const formData = new FormData();
        formData.set('customer', customer);
        if (!anonymized && recipientCompany.trim() !== '') {
          formData.set('recipientCompany', recipientCompany.trim());
        }
        if (!anonymized && recipientName.trim() !== '') {
          formData.set('recipientName', recipientName.trim());
        }
        formData.set('archetype', archetype);
        formData.set('anonymized', String(anonymized));
        formData.set('context', trimmedContext);
        if (meetingNotes.trim() !== '') formData.set('meetingNotes', meetingNotes.trim());
        if (selectedBidId) formData.set('bidId', selectedBidId);
        if (selectedKnowledgeIds.length > 0) {
          formData.set('knowledgeIds', JSON.stringify(selectedKnowledgeIds));
        }
        if (selectedScreeningId) formData.set('screeningId', selectedScreeningId);
        formData.set('includeCompanyFacts', String(includeCompanyFacts));
        if (news.length > 0) formData.set('news', JSON.stringify(news));
        if (validVideoIds.length > 0) formData.set('videoIds', JSON.stringify(validVideoIds));
        formData.set('autoMatchVideos', 'false');
        formData.set('save', 'true');
        for (const item of files) {
          formData.append('files', item.file);
        }
        response = await postMultipartGenerate(formData);
      } else {
        response = await api<GenerateLandingResponse>('/api/landing-pages/studio/generate', {
          method: 'POST',
          body: {
            customer,
            ...(!anonymized && recipientCompany.trim() !== ''
              ? { recipientCompany: recipientCompany.trim() }
              : {}),
            ...(!anonymized && recipientName.trim() !== ''
              ? { recipientName: recipientName.trim() }
              : {}),
            archetype,
            anonymized,
            context: trimmedContext,
            ...(meetingNotes.trim() !== '' ? { meetingNotes: meetingNotes.trim() } : {}),
            ...(selectedBidId ? { bidId: selectedBidId } : {}),
            ...(selectedKnowledgeIds.length > 0 ? { knowledgeIds: selectedKnowledgeIds } : {}),
            ...(selectedScreeningId ? { screeningId: selectedScreeningId } : {}),
            includeCompanyFacts,
            ...(news.length > 0 ? { news } : {}),
            ...(validVideoIds.length > 0 ? { videoIds: validVideoIds } : {}),
            autoMatchVideos: false,
            save: true,
          },
        });
      }

      if (seq !== buildSeq.current) return;
      setBuilt({
        id: response.id,
        slug: response.slug,
        status: response.status,
        engine: response.engine,
        saved: response.saved,
        publicUrl:
          response.status === 'published' && typeof window !== 'undefined'
            ? `${window.location.origin}/p/${response.slug}`
            : null,
        spec: response.spec,
        quality: response.quality,
      });
      setDirtySinceBuild(false);
      await loadSavedLandings();
    } catch (err) {
      if (seq !== buildSeq.current) return;
      // Gracefully keep local synthesized preview when endpoint is absent or offline.
      if (err instanceof ApiError && (err.status === 404 || err.status === 0)) {
        return;
      }
      setStageError(
        err instanceof ApiError ? err.message : 'Could not save to server; showing local preview.',
      );
    } finally {
      if (seq === buildSeq.current) {
        setGenerating(false);
      }
    }
  }

  async function togglePublishById(id: string, nextStatus: 'published' | 'draft') {
    setPublishing(true);
    setBusyRailId(id);
    setStageError('');
    try {
      const updated = await api<PersonalizedDetailResponse>(
        `/api/landing-pages/personalized/${id}`,
        {
          method: 'PATCH',
          body: { status: nextStatus },
        },
      );
      if (built?.id === id) {
        setBuilt({
          id: updated.id,
          slug: updated.slug,
          status: updated.status,
          engine: updated.engine,
          saved: true,
          publicUrl: updated.publicUrl,
          spec: updated.spec,
          quality: updated.quality,
        });
      }
      await loadSavedLandings();
    } catch (err) {
      setStageError(err instanceof ApiError ? err.message : 'Could not update publishing status.');
    } finally {
      setPublishing(false);
      setBusyRailId(null);
    }
  }

  async function handleRefineCopy(patch: { headline: string; lede: string; ctaLabel: string }) {
    if (!built?.id) return;
    setSavingCopy(true);
    setStageError('');
    try {
      const updated = await api<PersonalizedDetailResponse>(
        `/api/landing-pages/personalized/${built.id}`,
        {
          method: 'PATCH',
          body: {
            title: patch.headline,
            spec: {
              headline: patch.headline,
              lede: patch.lede,
              ctaLabel: patch.ctaLabel,
            },
          },
        },
      );
      setBuilt({
        id: updated.id,
        slug: updated.slug,
        status: updated.status,
        engine: updated.engine,
        saved: true,
        publicUrl: updated.publicUrl,
        spec: updated.spec,
        quality: updated.quality,
      });
      await loadSavedLandings();
    } catch (err) {
      setStageError(err instanceof ApiError ? err.message : 'Could not update copy.');
    } finally {
      setSavingCopy(false);
    }
  }

  async function handleLoadSaved(id: string) {
    setBusyRailId(id);
    setStageError('');
    try {
      const detail = await api<PersonalizedDetailResponse>(`/api/landing-pages/personalized/${id}`);
      setCustomer(detail.customer);
      setRecipientCompany(detail.anonymized ? '' : detail.recipientCompany);
      setRecipientName(detail.anonymized ? '' : (detail.spec.recipientName ?? ''));
      setArchetype(detail.archetype);
      setAnonymized(detail.anonymized);
      setSelectedVideoIds(detail.videos.map((v) => v.videoId));
      setBuilt({
        id: detail.id,
        slug: detail.slug,
        status: detail.status,
        engine: detail.engine,
        saved: true,
        publicUrl: detail.publicUrl,
        spec: detail.spec,
        quality: detail.quality,
      });
      setDirtySinceBuild(false);
    } catch (err) {
      setStageError(err instanceof ApiError ? err.message : 'Could not load that briefing.');
    } finally {
      setBusyRailId(null);
    }
  }

  async function handleDeleteSaved(id: string) {
    setBusyRailId(id);
    setStageError('');
    try {
      await api(`/api/landing-pages/personalized/${id}`, { method: 'DELETE' });
      if (built?.id === id) {
        setBuilt(null);
        setDirtySinceBuild(false);
      }
      await loadSavedLandings();
    } catch (err) {
      setStageError(err instanceof ApiError ? err.message : 'Could not delete that briefing.');
    } finally {
      setBusyRailId(null);
    }
  }

  const builtStatusLabel =
    built !== null && !dirtySinceBuild
      ? built.spec.anonymized
        ? 'Page generated for your confidential briefing.'
        : `Page generated for ${built.spec.customer === 'mantu' ? 'Mantu' : 'Amaris'}.`
      : null;

  return (
    <section className="studio-shell" aria-labelledby="studio-generate">
      <div className="grid min-w-0 gap-4">
        <div className="max-w-2xl">
          <h2 id="studio-generate" className="text-2xl font-semibold tracking-tight text-heading">
            Generate a page
          </h2>
          <p className="mt-2 max-w-[64ch] text-base leading-relaxed text-muted-foreground">
            Mantu is the company. Amaris is part of Mantu. Shape your briefing live on the stage,
            attach Vision films or source files, and build a verified page. The public page stays
            /for/mantu. /for/montu is not a page.
          </p>
        </div>

        <StudioModelPanel
          initialStatus={sources.model}
          onStatusChange={(next) => setSources((prev) => ({ ...prev, model: next }))}
        />
      </div>

      <div className={fullStage ? 'studio-workbench' : 'grid min-w-0 gap-6'}>
        {/* Left Controls Pane */}
        <form
          className="studio-controls-pane"
          noValidate
          onSubmit={(event) => void handleGenerate(event)}
        >
          {/* Panel 1: Customer, Recipient & Context */}
          <div className="studio-panel">
            <div className="studio-panel-head">
              <div>
                <h3 className="studio-panel-title">Brand &amp; briefing context</h3>
                <p className="studio-panel-subtitle">
                  Changes update the live preview immediately before building.
                </p>
              </div>
              <span className="text-xs font-medium text-muted-foreground tabular-nums">
                {`${context.length.toLocaleString()} / ${LANDING_CONTEXT_LIMIT.toLocaleString()}`}
              </span>
            </div>

            <div className="grid gap-4">
              <div>
                <Label htmlFor="studio-customer">Customer</Label>
                <select
                  id="studio-customer"
                  name="customer"
                  autoComplete="off"
                  className={selectClass}
                  value={customer}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === 'amaris' || value === 'mantu') {
                      setCustomer(value);
                      markDirty();
                    }
                  }}
                >
                  <option value="mantu">Mantu</option>
                  <option value="amaris">Amaris</option>
                </select>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <Label htmlFor="studio-recipient-company">Recipient company</Label>
                  <Input
                    id="studio-recipient-company"
                    name="recipientCompany"
                    autoComplete="organization"
                    placeholder="e.g. Helios Logistics"
                    disabled={anonymized}
                    value={anonymized ? '' : recipientCompany}
                    onChange={(event) => {
                      setRecipientCompany(event.target.value);
                      markDirty();
                    }}
                  />
                </div>
                <div className="min-w-0">
                  <Label htmlFor="studio-recipient-name">Recipient name</Label>
                  <Input
                    id="studio-recipient-name"
                    name="recipientName"
                    autoComplete="off"
                    placeholder="e.g. Claire Moreau"
                    disabled={anonymized}
                    value={anonymized ? '' : recipientName}
                    onChange={(event) => {
                      setRecipientName(event.target.value);
                      markDirty();
                    }}
                  />
                </div>
              </div>

              <div>
                <Label htmlFor="customer-context">Customer context</Label>
                <textarea
                  ref={field}
                  id="customer-context"
                  name="context"
                  autoComplete="off"
                  maxLength={LANDING_CONTEXT_LIMIT}
                  className={areaClass}
                  placeholder="What this customer needs from the page…"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'customer-context-error' : 'customer-context-hint'}
                  value={context}
                  onChange={(event) => {
                    setContext(event.target.value);
                    if (error) setError('');
                    markDirty();
                  }}
                />
                {error ? (
                  <p id="customer-context-error" role="alert" className="mt-2 text-sm text-danger">
                    {error}
                  </p>
                ) : (
                  <p
                    id="customer-context-hint"
                    className="mt-2 max-w-[62ch] text-sm leading-relaxed text-muted-foreground"
                  >
                    The words stay on this generated page. They are not written to the public
                    address.
                  </p>
                )}
              </div>

              <div className="border-t border-border pt-3">
                <Choice
                  id="studio-builder-anonymized"
                  label="Anonymize this briefing"
                  accessibleName="Anonymize this briefing"
                  status={
                    anonymized
                      ? 'Scrubs brand marks, customer names, and restricts films to the anonymised library.'
                      : 'Shows official brand palette, recipient header, and full Vision film access.'
                  }
                  on={anonymized}
                  onChange={handleAnonymizedChange}
                />
              </div>
            </div>
          </div>

          {/* Panel 2: Visual Archetype Cards */}
          <ArchetypePicker
            value={archetype}
            resolvedArchetype={resolvedArchetype}
            customer={customer}
            anonymized={anonymized}
            onChange={(next) => {
              setArchetype(next);
              markDirty();
            }}
          />

          {/* Panel 3: Vision Video Library */}
          <VisionVideoPicker
            videos={sources.videos}
            loading={sourcesLoading}
            selectedIds={selectedVideoIds}
            customer={customer}
            context={context}
            recipientCompany={recipientCompany}
            anonymized={anonymized}
            onChangeSelected={(nextIds) => {
              setSelectedVideoIds(nextIds);
              markDirty();
            }}
          />

          {/* Panel 4: Progressive Disclosure Source Dock */}
          <ContextSourcesPanel
            customer={customer}
            knowledge={sources.knowledge}
            bids={sources.bids}
            screenings={sources.screenings}
            facts={sources.facts}
            files={files}
            selectedKnowledgeIds={selectedKnowledgeIds}
            selectedBidId={selectedBidId}
            selectedScreeningId={selectedScreeningId}
            meetingNotes={meetingNotes}
            includeCompanyFacts={includeCompanyFacts}
            news={news}
            onAddFiles={(incoming) => void handleAddFiles(incoming)}
            onRemoveFile={(fileId) => {
              setFiles((prev) => prev.filter((item) => item.id !== fileId));
              markDirty();
            }}
            onChangeKnowledgeIds={(nextIds) => {
              setSelectedKnowledgeIds(nextIds);
              markDirty();
            }}
            onChangeBidId={(bidId) => {
              setSelectedBidId(bidId);
              markDirty();
            }}
            onChangeScreeningId={(screeningId) => {
              setSelectedScreeningId(screeningId);
              markDirty();
            }}
            onChangeMeetingNotes={(notes) => {
              setMeetingNotes(notes);
              markDirty();
            }}
            onChangeIncludeCompanyFacts={(include) => {
              setIncludeCompanyFacts(include);
              markDirty();
            }}
            onChangeNews={(nextNews) => {
              setNews(nextNews);
              markDirty();
            }}
          />

          {/* Primary Build Bar */}
          <div className="studio-panel">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" size="lg" loading={generating} className="touch-manipulation">
                  <Sparkles size={16} aria-hidden="true" />
                  <span>Generate the page</span>
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={resetDraft}>
                  <RotateCcw size={14} aria-hidden="true" />
                  <span>Reset</span>
                </Button>
              </div>
              {builtStatusLabel ? (
                <p role="status" className="text-sm font-medium text-heading">
                  {builtStatusLabel}
                </p>
              ) : null}
            </div>
          </div>
        </form>

        {/* Right Sticky Live Preview Stage */}
        <div className="studio-preview-pane">
          <StudioPreviewStage
            spec={activeSpec}
            quality={activeQuality}
            previewSlug={previewSlug}
            built={built}
            dirtySinceBuild={dirtySinceBuild}
            generating={generating}
            publishing={publishing}
            savingCopy={savingCopy}
            actionError={stageError}
            {...(built?.id
              ? {
                  onTogglePublish: () =>
                    void togglePublishById(
                      built.id!,
                      built.status === 'published' ? 'draft' : 'published',
                    ),
                  onRefineCopy: (patch) => void handleRefineCopy(patch),
                }
              : {})}
          />
        </div>
      </div>

      {/* Saved Personalized Briefings Rail */}
      <SavedLandingsRail
        items={savedLandings}
        activeId={built?.id ?? null}
        busyId={busyRailId}
        onSelect={(id) => void handleLoadSaved(id)}
        onTogglePublish={(item) =>
          void togglePublishById(item.id, item.status === 'published' ? 'draft' : 'published')
        }
        onDelete={(id) => void handleDeleteSaved(id)}
      />
    </section>
  );
}

/** Staff open this from the navigator. Context, Vision videos, and sources become one customer page. */
export function LandingStudio({ fullStage = false }: LandingStudioProps) {
  const amaris = useStudioPage('amaris', 'Amaris');
  const mantu = useStudioPage('mantu', 'Mantu');
  const pages: StudioPage[] = [
    { slug: 'amaris', name: 'Amaris', ...amaris },
    { ...mantu, slug: 'mantu', name: 'Mantu' },
  ];

  return (
    <section className="grid min-w-0 gap-20" aria-label="Landing page studio">
      <GenerateWorkbench fullStage={fullStage} />

      <section className="grid min-w-0 gap-10" aria-labelledby="studio-landing-pages">
        <div className="max-w-xl">
          <h2 id="studio-landing-pages" className="text-2xl text-heading">
            Landing pages
          </h2>
          <p className="mt-3 text-base leading-relaxed text-muted-foreground">
            Mantu is the company. Amaris is part of Mantu. A visitor opens a page with no sign-in.
          </p>
        </div>
        <div className="grid min-w-0">
          {pages.map((page) => (
            <LandingPage key={page.slug} page={page} />
          ))}
        </div>
      </section>

      <section className="grid min-w-0 gap-10" aria-labelledby="studio-documents-send">
        <div className="max-w-xl">
          <h2 id="studio-documents-send" className="text-2xl text-heading">
            Documents send
          </h2>
          <p className="mt-3 text-base leading-relaxed text-muted-foreground">
            One copied link for a document. Nothing is emailed. Download and watermark start off.
            The link uses the video and the anonymized flag from Landing pages.{' '}
            {landingDocumentSentence()} need a sign-in.
          </p>
        </div>
        <div className="grid min-w-0">
          {pages.map((page) => (
            <DocumentSend key={page.slug} page={page} />
          ))}
        </div>
      </section>
    </section>
  );
}
