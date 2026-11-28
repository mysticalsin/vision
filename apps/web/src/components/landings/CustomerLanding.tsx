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
        <figure key={`${video.kind}:${video.id}:${video.src}`} className="story-film">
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
      <div className="story-field" aria-hidden="true">
        <span className="story-capsule story-capsule-a" />
        <span className="story-capsule story-capsule-b" />
        <svg className="story-constellation" viewBox="0 0 480 720">
          <g fill="none" stroke="currentColor" strokeWidth="1.2">
            <path d="M40 80 L160 140 L120 260 L240 220 L300 80" />
            <path d="M160 140 L280 180 L360 120" />
            <path d="M120 260 L200 360 L320 300 L420 380" />
            <path d="M240 220 L320 300" />
            <path d="M80 480 L180 420 L260 520 L400 460" />
            <path d="M200 360 L180 420" />
          </g>
          <g fill="currentColor">
            <circle cx="40" cy="80" r="3" />
            <circle cx="160" cy="140" r="3.5" />
            <circle cx="120" cy="260" r="3" />
            <circle cx="240" cy="220" r="4" />
            <circle cx="300" cy="80" r="3" />
            <circle cx="280" cy="180" r="3" />
            <circle cx="360" cy="120" r="3" />
            <circle cx="200" cy="360" r="3.5" />
            <circle cx="320" cy="300" r="3" />
            <circle cx="420" cy="380" r="3" />
            <circle cx="80" cy="480" r="3" />
            <circle cx="180" cy="420" r="3" />
            <circle cx="260" cy="520" r="3.5" />
            <circle cx="400" cy="460" r="3" />
          </g>
        </svg>
      </div>
      <a className="story-skip" href="#story">
        Skip to the story
      </a>
      <header className="story-bar">
        <div className="story-wrap story-bar-inner">
          <p className="story-mark">{page.name || 'Vision'}</p>
          <p className="story-prepared">Prepared with Vision</p>
          <p className="story-flag">{page.anonymized ? 'Anonymized' : 'Not anonymized'}</p>
        </div>
      </header>
      <main id="story">
        <section className="story-wrap story-hero">
          <div>
            {page.relation ? <p className="story-kicker">{page.relation}</p> : null}
            {page.headline ? <h1 className="story-title">{page.headline}</h1> : null}
            {page.lede ? <p className="story-lede">{page.lede}</p> : null}
          </div>
          <Films videos={page.videos} />
        </section>
        {work.length > 0 ? (
          <section className="story-wrap story-section" aria-labelledby="work-heading">
            <h2 id="work-heading">{page.relation || 'Work'}</h2>
            <ol className="story-work">
              {work.map((item, index) => (
                <li key={item.id}>
                  <span className="story-index">{String(index + 1).padStart(2, '0')}</span>
                  <p>{item.body}</p>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {story || outcome ? (
          <section className="story-wrap story-section" aria-labelledby="story-heading">
            <p className="story-kicker">Success story</p>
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
