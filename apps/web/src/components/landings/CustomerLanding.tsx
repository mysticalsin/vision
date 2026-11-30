import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  LANDING_REFUSAL_KEY,
  MANTU_MARK,
  composeLanding,
  composePage,
  landingBrandSlug,
  landingChoice,
  landingOpenEvent,
  landingSourceNote,
  meetingSource,
  newsSource,
  playableVideoSrc,
  publicHttpsUrl,
  storySource,
  type ChosenVideo,
  type ComposedPage,
  type ComposePageInput,
  type LandingChoice,
  type LandingOpen,
  type MeetingSource,
  type NewsSource,
  type PageSection,
  type PageVideo,
  type ProposalDocument,
  type SuccessStorySource,
} from '@vision/core';
import { postLandingOpen, writeTrackingCookie } from '@/lib/landing-track';
import '@/styles/landings.css';

const defaultSource = storySource(null);
const defaultMeeting = meetingSource(null);
const defaultNews = newsSource(null);
const NO_VIDEOS: readonly ChosenVideo[] = [];
const NO_DOCUMENTS: readonly { label: string; href: string }[] = [];

type Ready = { status: 'ready'; landing: ComposedPage };
type LoadState = Ready | { status: 'loading' } | { status: 'missing' } | { status: 'error' };

function reducedMotion(): boolean {
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Follows the visitor's reduced-motion setting, including a change after the page has opened. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => reducedMotion());
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setReduced(query.matches);
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, []);
  return reduced;
}

function readChoice(): LandingChoice {
  try {
    return landingChoice(document.cookie, localStorage.getItem(LANDING_REFUSAL_KEY));
  } catch {
    return landingChoice(document.cookie, null);
  }
}

function CookieNotice({ onAccept, onRefuse }: { onAccept: () => void; onRefuse: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);
  return (
    <div
      ref={dialogRef}
      className="story-cookie"
      role="dialog"
      tabIndex={-1}
      aria-labelledby="landing-cookie-title"
      aria-describedby="landing-cookie-body"
      aria-modal="false"
    >
      <h2 id="landing-cookie-title">Accept tracking?</h2>
      <p id="landing-cookie-body">
        This page can record that you opened it. That happens only if you accept. Refuse, and no
        tracking cookie is stored.
      </p>
      <div className="story-cookie-actions">
        <button type="button" className="story-refuse" onClick={onRefuse}>
          Refuse
        </button>
        <button type="button" className="story-accept" onClick={onAccept}>
          Accept
        </button>
      </div>
    </div>
  );
}

function NameForm({ error, onSave }: { error: boolean; onSave: (name: string) => void }) {
  const [name, setName] = useState('');
  const [blank, setBlank] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    fieldRef.current?.focus();
  }, []);
  return (
    <form
      className="story-cookie"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = name.trim();
        if (trimmed === '') {
          setBlank(true);
          return;
        }
        setBlank(false);
        onSave(trimmed);
      }}
    >
      <label htmlFor="landing-visitor-name">Your name</label>
      <input
        ref={fieldRef}
        id="landing-visitor-name"
        className="story-name-field"
        name="visitor"
        autoComplete="name"
        maxLength={80}
        required
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          if (event.target.value.trim() !== '') setBlank(false);
        }}
      />
      {blank ? (
        <p role="alert">Enter a name.</p>
      ) : error ? (
        <p role="alert">Could not record that. Try again.</p>
      ) : (
        <p>The person who sent this page can see this name.</p>
      )}
      <button type="submit" className="story-accept">
        Save my name
      </button>
    </form>
  );
}

function Films({ videos }: { videos: readonly PageVideo[] }) {
  const playable = videos.flatMap((video) => {
    const src = playableVideoSrc(video.src);
    if (!src) return [];
    const poster = video.poster ? playableVideoSrc(video.poster) : null;
    return [{ ...video, src, poster }];
  });
  if (playable.length === 0) return null;
  return (
    <div className="story-films" data-region="film">
      {playable.map((video) => (
        <figure key={`${video.kind}:${video.id}:${video.src}`} className="story-film">
          <video
            controls
            playsInline
            preload="metadata"
            poster={video.poster ?? undefined}
            src={video.src}
            aria-label={video.title}
            data-video-kind={video.kind}
            data-offer="film"
          />
          <figcaption>{video.title}</figcaption>
        </figure>
      ))}
    </div>
  );
}

function Prose({ section }: { section: PageSection }) {
  const url = section.url ? publicHttpsUrl(section.url) : null;
  return (
    <section className="story-wrap story-section" aria-labelledby={`section-${section.id}`}>
      <h2 id={`section-${section.id}`}>{section.heading || 'Note'}</h2>
      {section.body ? <p className="story-prose">{section.body}</p> : null}
      {url && section.kind === 'news' ? (
        <p>
          <a href={url} rel="noreferrer">
            {section.heading}
          </a>
        </p>
      ) : null}
    </section>
  );
}

function StoryPage({
  page,
  choice,
  saved,
  askName,
  saveError,
  onAccept,
  onRefuse,
  onSaveName,
  watermark,
  documents,
  extra,
}: {
  page: ComposedPage;
  choice: LandingChoice;
  saved: boolean;
  askName: boolean;
  saveError: boolean;
  onAccept: () => void;
  onRefuse: () => void;
  onSaveName: (name: string) => void;
  watermark: string | null;
  documents: readonly { label: string; href: string }[];
  extra?: ReactNode;
}) {
  const work = page.sections.filter((section) => section.kind === 'work');
  const story = page.sections.find((section) => section.kind === 'story');
  const outcome = page.sections.find((section) => section.kind === 'outcome');
  const rest = page.sections.filter(
    (section) => section.kind !== 'work' && section.kind !== 'story' && section.kind !== 'outcome',
  );
  const brand = landingBrandSlug(page);
  const reduced = useReducedMotion();
  const pack = brand ? composeLanding({ customer: brand, reducedMotion: reduced }) : null;
  const note = landingSourceNote(page.origin) || null;
  const ground = pack?.page.background;
  useEffect(() => {
    if (!ground) return;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const previous = meta.getAttribute('content');
    meta.setAttribute('content', ground);
    return () => {
      if (previous !== null) meta.setAttribute('content', previous);
    };
  }, [ground]);
  return (
    <div
      className="story-page"
      data-customer={brand ?? (page.anonymized ? undefined : page.slug)}
      data-accent={pack?.page.accent}
      data-highlight={pack?.page.highlight}
      data-font={pack?.page.font}
      data-motion={pack?.page.motion}
      style={
        pack
          ? {
              ['--story-paper' as string]: pack.page.background,
              ['--story-accent' as string]: pack.page.accent,
              ['--story-highlight' as string]: pack.page.highlight,
              fontFamily: `"${pack.page.font}", sans-serif`,
            }
          : undefined
      }
      data-choice={choice}
      data-sheet={choice === 'pending' || askName ? 'open' : 'closed'}
      data-tracked={choice === 'accepted' ? 'on' : 'off'}
      data-origin={page.origin}
      data-anonymized={page.anonymized ? 'true' : 'false'}
      data-open={saved ? 'saved' : 'idle'}
    >
      <a className="story-skip" href="#story">
        Skip to the story
      </a>
      <header className="story-bar">
        <div className="story-wrap story-bar-inner">
          <p className="story-mark" translate="no">
            {brand === 'mantu' ? (
              <img className="story-mark-img" src={MANTU_MARK} alt="" width={525} height={342} />
            ) : null}
            {page.name || 'Vision'}
          </p>
          <p className="story-prepared">Prepared with Vision</p>
          <p className="story-flag">{page.anonymized ? 'Anonymized' : 'Not anonymized'}</p>
        </div>
      </header>
      <main id="story">
        <section className="story-wrap story-hero">
          <div className="story-copy">
            {brand === 'amaris' ? (
              <p className="story-kicker">Part of Mantu</p>
            ) : page.name ? (
              <p className="story-kicker">Work with {page.name}</p>
            ) : null}
            {page.headline ? <h1 className="story-title">{page.headline}</h1> : null}
            {page.lede ? <p className="story-lede">{page.lede}</p> : null}
          </div>
          <div className="story-stage">
            <Films videos={page.videos} />
          </div>
          {work.length > 0 ? (
            <section className="story-work-block" data-region="work" aria-labelledby="work-heading">
              <h2 id="work-heading">
                {brand === 'amaris'
                  ? 'Part of Mantu'
                  : page.name
                    ? `Work with ${page.name}`
                    : 'Work'}
              </h2>
              <ol className="story-work">
                {work.map((item, index) => (
                  <li key={item.id}>
                    {page.slug === 'mantu' || brand === 'mantu' ? null : (
                      <span className="story-index">{String(index + 1).padStart(2, '0')}</span>
                    )}
                    <p>{item.body}</p>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </section>
        {story || outcome ? (
          <section
            className="story-wrap story-section"
            data-region="story"
            aria-labelledby="story-heading"
          >
            {story ? <h2 id="story-heading">{story.heading}</h2> : null}
            {story?.body ? <p className="story-summary">{story.body}</p> : null}
            {outcome?.body ? <p className="story-outcome">{outcome.body}</p> : null}
          </section>
        ) : null}
        {rest.map((section) => (
          <Prose key={section.id} section={section} />
        ))}
        {note ? <p className="story-wrap story-note">{note}</p> : null}
        {watermark ? <p className="story-wrap story-note">Watermark {watermark}</p> : null}
        {documents.length > 0 ? (
          <p className="story-wrap story-note">
            {documents.map((file, index) => (
              <span key={file.href}>
                {index > 0 ? ' · ' : null}
                <a href={file.href} data-offer="document">
                  {file.label}
                </a>
              </span>
            ))}
          </p>
        ) : null}
        {extra}
        {saved ? (
          <p className="story-wrap story-note" role="status">
            Recorded.
          </p>
        ) : null}
      </main>
      {choice === 'pending' ? <CookieNotice onAccept={onAccept} onRefuse={onRefuse} /> : null}
      {askName ? <NameForm error={saveError} onSave={onSaveName} /> : null}
    </div>
  );
}

function composedFrom(
  slug: string,
  landing: ComposePageInput['resolved'],
  extras: {
    meeting: MeetingSource | null;
    news: NewsSource | null;
    bid: ProposalDocument | null;
    videos: readonly ChosenVideo[];
    anonymized: boolean;
  },
): ComposedPage | null {
  if (!landing) return null;
  return composePage({
    customer: slug,
    resolved: landing,
    meeting: extras.meeting,
    news: extras.news,
    bid: extras.bid,
    videos: extras.videos,
    anonymized: extras.anonymized,
  });
}

/** The customer page and the bid page. One document, one renderer. */
export function CustomerLanding({
  slug,
  source = defaultSource,
  page: given,
  meeting = defaultMeeting,
  news = defaultNews,
  bid = null,
  videos = NO_VIDEOS,
  anonymized = false,
  visitorLabel = '',
  watermark = null,
  documents = NO_DOCUMENTS,
  extra,
  onTrack = postLandingOpen,
}: {
  slug: string;
  source?: SuccessStorySource;
  page?: ComposedPage;
  meeting?: MeetingSource | null;
  news?: NewsSource | null;
  bid?: ProposalDocument | null;
  videos?: readonly ChosenVideo[];
  anonymized?: boolean;
  /** The recipient named on the link. Empty until the visitor types one. */
  visitorLabel?: string;
  /** Set when the sender turned the watermark on. The viewer's address, not the customer. */
  watermark?: string | null;
  /** Saved copies of this document. They stay inside the page so the tracking sheet does not cover them. */
  documents?: readonly { label: string; href: string }[];
  /** Kept inside the page, with the file links, so the tracking sheet does not cover it. */
  extra?: ReactNode;
  onTrack?: (event: LandingOpen) => void | Promise<void>;
}) {
  const [state, setState] = useState<LoadState>(() => {
    if (given) return { status: 'ready', landing: given };
    const known = source.peek(slug);
    if (known === undefined) return { status: 'loading' };
    if (known === null) return { status: 'missing' };
    const page = composedFrom(slug, known, { meeting, news, bid, videos, anonymized });
    return page ? { status: 'ready', landing: page } : { status: 'missing' };
  });
  const [choice, setChoice] = useState<LandingChoice>(readChoice);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [askName, setAskName] = useState(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (given) return;
    const known = source.peek(slug);
    if (known !== undefined) {
      const page = known
        ? composedFrom(slug, known, { meeting, news, bid, videos, anonymized })
        : null;
      setState(page ? { status: 'ready', landing: page } : { status: 'missing' });
      return;
    }
    let current = true;
    setState({ status: 'loading' });
    source.landing(slug).then(
      (landing) => {
        if (!current) return;
        const page = composedFrom(slug, landing, { meeting, news, bid, videos, anonymized });
        setState(page ? { status: 'ready', landing: page } : { status: 'missing' });
      },
      () => {
        if (current) setState({ status: 'error' });
      },
    );
    return () => {
      current = false;
    };
  }, [anonymized, bid, given, meeting, news, slug, source, videos]);

  const ready = given ?? (state.status === 'ready' ? state.landing : null);

  useEffect(() => {
    if (!ready) return;
    const previous = document.title;
    const title = ready.origin === 'bid' ? ready.headline || ready.name : ready.name;
    document.title = title ? `${title} · Vision` : 'Vision';
    return () => {
      document.title = previous;
    };
  }, [ready?.headline, ready?.name, ready?.origin]);

  const publish = (label: string) => {
    const event = landingOpenEvent(ready?.slug ?? slug, 'accepted', Date.now(), label);
    if (!event) return;
    const result = onTrack(event);
    if (!event.label) {
      setAskName(true);
      return;
    }
    void Promise.resolve(result).then(
      () => {
        if (!live.current) return;
        setSaved(true);
        setSaveError(false);
        setAskName(false);
      },
      () => {
        if (!live.current) return;
        setSaveError(true);
        setAskName(true);
      },
    );
  };

  const accept = () => {
    writeTrackingCookie();
    try {
      localStorage.removeItem(LANDING_REFUSAL_KEY);
    } catch {
      /* ignore */
    }
    setChoice('accepted');
    if (ready?.anonymized) return;
    publish(visitorLabel);
  };

  const refuse = () => {
    try {
      localStorage.setItem(LANDING_REFUSAL_KEY, 'refused');
    } catch {
      /* ignore */
    }
    setChoice('refused');
    setAskName(false);
  };

  if (!ready && state.status === 'loading') {
    return (
      <p className="story-status" role="status">
        Loading…
      </p>
    );
  }
  if (!ready && state.status === 'error') {
    return (
      <main className="story-status">
        <h1>Stories could not be loaded.</h1>
      </main>
    );
  }
  if (!ready) {
    return (
      <main className="story-status">
        <h1>This page is not available.</h1>
      </main>
    );
  }
  const needsName =
    !ready.anonymized && !saved && choice === 'accepted' && (askName || visitorLabel.trim() === '');
  return (
    <StoryPage
      page={ready}
      choice={choice}
      saved={saved}
      askName={needsName}
      saveError={saveError}
      onAccept={accept}
      onRefuse={refuse}
      onSaveName={publish}
      watermark={watermark}
      documents={documents}
      extra={extra}
    />
  );
}
