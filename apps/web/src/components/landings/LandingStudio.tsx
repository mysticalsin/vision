import {
  LANDING_CONTEXT_LIMIT,
  landingDocumentSentence,
  landingFromContext,
  landingPasswordPolicy,
  landingShareExpiryAllowed,
  landingFilmChoices,
  landingFilmNamesCustomer,
  landingStudioChoice,
  landingStudioSearch,
  studioLandingDocuments,
  studioLandingPack,
  type ComposedPage,
} from '@vision/core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { CustomerLanding } from '@/components/landings/CustomerLanding';
import { CopyButton } from '@/components/share/CopyLink';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label } from '@/components/ui/input';
import { ApiError, api } from '@/lib/api';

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

function defaultExpiry(): string {
  const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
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

function ModelKey() {
  const [key, setKey] = useState('');
  const [saved, setSaved] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let live = true;
    void api<{ saved?: boolean }>('/api/landing-pages/model-key').then(
      (body) => {
        if (live) setSaved(body.saved === true);
      },
      () => {
        if (live) setSaved(null);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const body = await api<{ saved?: boolean }>('/api/landing-pages/model-key', {
        method: 'PUT',
        body: { key },
      });
      setSaved(body.saved === true);
      setKey('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the key.');
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="grid max-w-xl gap-4" onSubmit={(event) => void save(event)}>
      <div>
        <h2 className="text-xl text-heading">Model key</h2>
        <p className="mt-2 text-base leading-relaxed text-muted-foreground">
          The landing factory can use Anthropic Opus when a key is saved. Leave this empty and the
          current factory stays. The key is kept on the server and is not shown again.
        </p>
      </div>
      {saved === true ? (
        <p className="text-sm text-muted-foreground">An Anthropic key is saved.</p>
      ) : saved === false ? (
        <p className="text-sm text-muted-foreground">No Anthropic key is saved.</p>
      ) : null}
      <div>
        <Label htmlFor="landing-model-key">Anthropic key</Label>
        <Input
          id="landing-model-key"
          type="password"
          autoComplete="off"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="w-fit" disabled={pending}>
        Save key
      </Button>
    </form>
  );
}

const selectClass =
  'h-12 w-full min-w-0 rounded-xl border border-input bg-card px-4 text-base text-foreground transition-[border-color,box-shadow] duration-150 focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

function GeneratePage() {
  const [customer, setCustomer] = useState<'mantu' | 'amaris'>('mantu');
  const [context, setContext] = useState('');
  const [page, setPage] = useState<ComposedPage | null>(null);
  const [error, setError] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);

  function generate(event: FormEvent) {
    event.preventDefault();
    const next = landingFromContext({ customer, context });
    const shown = next?.sections.some((section) => section.id === 'context_note') === true;
    if (!next || !shown) {
      setPage(null);
      const length = context.trim().length;
      setError(
        length === 0
          ? 'Add the customer context.'
          : length > LANDING_CONTEXT_LIMIT
            ? 'Use at most 2,000 characters.'
            : 'That page cannot be generated.',
      );
      field.current?.focus();
      return;
    }
    setError('');
    setPage(next);
  }

  return (
    <section className="grid min-w-0 gap-8" aria-labelledby="studio-generate">
      <div className="max-w-xl">
        <h2 id="studio-generate" className="text-2xl text-heading">
          Generate a page
        </h2>
        <p className="mt-3 max-w-[62ch] text-base leading-relaxed text-muted-foreground">
          Mantu is the company. Amaris is part of Mantu. Write the customer context and the studio
          generates one page, with the film and the tracking notice. The public page stays
          /for/mantu. /for/montu is not a page.
        </p>
      </div>
      <form className="grid max-w-2xl gap-6" onSubmit={generate}>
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
              if (value === 'amaris' || value === 'mantu') setCustomer(value);
            }}
          >
            <option value="mantu">Mantu</option>
            <option value="amaris">Amaris</option>
          </select>
        </div>
        <div>
          <Label htmlFor="customer-context">Customer context</Label>
          <textarea
            ref={field}
            id="customer-context"
            name="context"
            autoComplete="off"
            required
            maxLength={LANDING_CONTEXT_LIMIT}
            className={areaClass}
            placeholder="What this customer needs from the page…"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'customer-context-error' : 'customer-context-hint'}
            value={context}
            onChange={(event) => setContext(event.target.value)}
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
              The words stay on this generated page. They are not written to the public address.
            </p>
          )}
        </div>
        <div>
          <Button type="submit" size="lg" className="touch-manipulation">
            Generate the page
          </Button>
        </div>
      </form>
      {page ? (
        <div className="grid min-w-0 gap-4">
          <p role="status" className="text-sm text-muted-foreground">
            {`Page generated for ${page.name}.`}
          </p>
          <div
            className="min-w-0 overflow-x-clip rounded-3xl border border-border"
            role="region"
            aria-label="Generated page"
          >
            <CustomerLanding slug={page.slug} page={page} />
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** Staff open this from the navigator. Context becomes one customer page. */
export function LandingStudio() {
  const amaris = useStudioPage('amaris', 'Amaris');
  const mantu = useStudioPage('mantu', 'Mantu');
  const pages: StudioPage[] = [
    { slug: 'amaris', name: 'Amaris', ...amaris },
    { ...mantu, slug: 'mantu', name: 'Mantu' },
  ];

  return (
    <section className="grid min-w-0 gap-20" aria-label="Landing page studio">
      <GeneratePage />
      <section className="grid min-w-0 gap-10" aria-labelledby="studio-landing-pages">
        <div className="max-w-xl">
          <h2 id="studio-landing-pages" className="text-2xl text-heading">
            Landing pages
          </h2>
          <p className="mt-3 text-base leading-relaxed text-muted-foreground">
            Mantu is the company. Amaris is part of Mantu. A visitor opens a page with no sign-in.
          </p>
        </div>
        <ModelKey />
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
