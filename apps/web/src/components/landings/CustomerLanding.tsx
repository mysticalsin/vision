import { useEffect, useRef, useState } from 'react';
import {
  LANDING_REFUSAL_KEY,
  buildLanding,
  landingChoice,
  landingOpenEvent,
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

type Ready = { status: 'ready'; landing: ComposedPage };
type LoadState = Ready | { status: 'loading' } | { status: 'missing' } | { status: 'error' };

function readChoice(): LandingChoice {
  try {
    return landingChoice(document.cookie, localStorage.getItem(LANDING_REFUSAL_KEY));
  } catch {
    return landingChoice(document.cookie, null);
  }
}

function CookieNotice({ onAccept, onRefuse }: { onAccept: () => void; onRefuse: () => void }) {
  return (
    <div
      className="story-cookie"
      role="dialog"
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
  return (
    <form
      className="story-cookie"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(name);
      }}
    >
      <label htmlFor="landing-visitor-name">Your name</label>
      <input
        id="landing-visitor-name"
        className="story-name-field"
        name="visitor"
        autoComplete="name"
        maxLength={80}
        required
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      {error ? (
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

function useStep(count: number, ms: number): number {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (count < 2) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => setIndex((current) => (current + 1) % count), ms);
    return () => window.clearInterval(id);
  }, [count, ms]);
  return index;
}

function StoryTitle({ text, phrases = [] }: { text: string; phrases?: readonly string[] }) {
  const clean = text.trim();
  const words = clean.split(/\s+/);
  const rolling = phrases.length > 1;
  const head = rolling ? words.slice(0, -3).join(' ') : clean;
  const step = useStep(phrases.length, 2200);
  return (
    <h1 className="story-title" aria-label={clean}>
      <span className="story-word" aria-hidden="true">
        {head}
        {rolling ? ' ' : ''}
      </span>
      {rolling ? (
        <span className="story-roll" aria-hidden="true">
          {phrases.map((phrase, index) => {
            const previous = (step + phrases.length - 1) % phrases.length;
            const moving = index === step ? 'is-on' : index === previous ? 'is-out' : undefined;
            return (
              <span key={phrase} className={moving}>
                {phrase}
              </span>
            );
          })}
        </span>
      ) : null}
    </h1>
  );
}

function WorkLine({ item, index }: { item: PageSection; index: number }) {
  return (
    <li>
      <span className="story-index">{String(index + 1).padStart(2, '0')}</span>
      <p>{item.body}</p>
    </li>
  );
}

function AmarisTabs({ items, label }: { items: readonly PageSection[]; label: string }) {
  const step = useStep(items.length, 5000);
  return (
    <div className="story-wrap story-tabs">
      <h2 id="work-heading" className="story-tabs-label">
        {label}
      </h2>
      <ol className="story-work">
        {items.map((item, index) => (
          <li key={item.id} data-active={index === step ? 'true' : 'false'}>
            <span className="story-index">{String(index + 1).padStart(2, '0')}</span>
            <p>{item.body}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Mark({ page }: { page: ComposedPage }) {
  if (page.slug === 'amaris') {
    return (
      <img
        className="story-lockup"
        src="/landings/brand/amaris-endorsement-white.png"
        alt="Amaris Consulting, part of Mantu"
        width={2368}
        height={446}
      />
    );
  }
  if (page.slug === 'mantu') {
    return (
      <img
        className="story-lockup story-lockup-mantu"
        src="/landings/brand/mantu-wordmark-white.png"
        alt="Mantu"
        width={460}
        height={101}
      />
    );
  }
  return <p className="story-mark">{page.name || 'Vision'}</p>;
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
    <div className="story-films">
      {playable.map((video) => (
        <figure key={`${video.kind}:${video.id}:${video.src}`} className="story-film story-stage">
          <video
            controls
            playsInline
            preload="metadata"
            poster={video.poster ?? undefined}
            src={video.src}
            aria-label={video.title}
            data-video-kind={video.kind}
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
}) {
  const work = page.sections.filter((section) => section.kind === 'work');
  const story = page.sections.find((section) => section.kind === 'story');
  const outcome = page.sections.find((section) => section.kind === 'outcome');
  const rest = page.sections.filter(
    (section) => section.kind !== 'work' && section.kind !== 'story' && section.kind !== 'outcome',
  );
  const note =
    page.origin === 'spotlight-rev'
      ? 'Stories on this page were pulled from Spotlight Rev.'
      : page.origin === 'local-sample'
        ? 'These stories are a local sample. Spotlight Rev is not connected, so nothing was pulled from it.'
        : null;
  return (
    <div
      className="story-page"
      data-customer={page.slug}
      data-role={page.role}
      data-choice={choice}
      data-tracked={choice === 'accepted' ? 'on' : 'off'}
      data-origin={page.origin}
      data-anonymized={page.anonymized ? 'true' : 'false'}
      data-open={saved ? 'saved' : 'idle'}
    >
      <a className="story-skip" href="#story">
        Skip to the story
      </a>
      <div className="story-band">
        <header className="story-bar">
          <div className="story-wrap story-bar-inner">
            <Mark page={page} />
            <p className="story-prepared">Prepared with Vision</p>
            <p className="story-flag">{page.anonymized ? 'Anonymized' : 'Not anonymized'}</p>
          </div>
        </header>
        <section className="story-wrap story-hero">
          <div className="story-copy">
            {page.relation ? <p className="story-kicker">{page.relation}</p> : null}
            {page.headline ? (
              <StoryTitle
                text={page.headline}
                phrases={
                  page.slug === 'mantu' ? ['before the bid.', 'in the room.', 'on this page.'] : []
                }
              />
            ) : null}
            {page.lede ? <p className="story-lede">{page.lede}</p> : null}
          </div>
          {page.slug === 'mantu' ? null : <Films videos={page.videos} />}
        </section>
        {page.slug === 'mantu' && work.length > 0 ? (
          <div className="story-wrap story-deck">
            {work[0] ? (
              <article className="story-card">
                <span className="story-index">01</span>
                <p>{work[0].body}</p>
              </article>
            ) : null}
            <Films videos={page.videos} />
            {work[1] ? (
              <article className="story-card">
                <span className="story-index">02</span>
                <p>{work[1].body}</p>
              </article>
            ) : null}
          </div>
        ) : null}
        {page.slug === 'amaris' && work.length > 0 ? (
          <AmarisTabs items={work} label={page.relation || 'Work'} />
        ) : null}
      </div>
      <main id="story" className="story-light">
        {work.length > 0 && page.slug !== 'mantu' && page.slug !== 'amaris' ? (
          <section className="story-wrap story-section" aria-labelledby="work-heading">
            <h2 id="work-heading">{page.relation || 'Work'}</h2>
            <ol className="story-work">
              {work.map((item, index) => (
                <WorkLine key={item.id} item={item} index={index} />
              ))}
            </ol>
          </section>
        ) : null}
        {page.slug === 'mantu' && work.length > 2 ? (
          <section className="story-wrap story-section" aria-labelledby="work-heading">
            <h2 id="work-heading">{page.relation || 'Work'}</h2>
            <ol className="story-work">
              {work.slice(2).map((item, index) => (
                <WorkLine key={item.id} item={item} index={index + 2} />
              ))}
            </ol>
          </section>
        ) : page.slug === 'mantu' ? (
          <h2 id="work-heading" className="story-wrap story-section-label">
            {page.relation || 'Work'}
          </h2>
        ) : null}
        {story || outcome ? (
          <section
            className="story-wrap story-section story-statement"
            aria-labelledby="story-heading"
          >
            <p className="story-kicker">Success story</p>
            {story ? <h2 id="story-heading">{story.heading}</h2> : null}
            {outcome?.body ? <p className="story-outcome">{outcome.body}</p> : null}
            {story?.body ? <p className="story-summary">{story.body}</p> : null}
          </section>
        ) : null}
        {rest.map((section) => (
          <Prose key={section.id} section={section} />
        ))}
        {note ? <p className="story-wrap story-note">{note}</p> : null}
        {watermark ? <p className="story-wrap story-note">Watermark {watermark}</p> : null}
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
  return (
    buildLanding({
      customer: slug,
      resolved: landing,
      meeting: extras.meeting,
      news: extras.news,
      bid: extras.bid,
      videos: extras.videos,
      anonymized: extras.anonymized,
    })?.page ?? null
  );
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
    const event = landingOpenEvent(slug, 'accepted', Date.now(), label);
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
        Loading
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
  const needsName = !saved && choice === 'accepted' && (askName || visitorLabel.trim() === '');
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
    />
  );
}
