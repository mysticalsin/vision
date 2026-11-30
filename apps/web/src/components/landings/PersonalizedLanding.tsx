import {
  LANDING_REFUSAL_KEY,
  MANTU_MARK,
  landingChoice,
  landingOpenEvent,
  publicHttpsUrl,
  type LandingActionItem,
  type LandingChoice,
  type LandingNarrativeBlock,
  type LandingOpen,
  type PersonalizedLandingSpec,
} from '@vision/core';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  CircleDot,
  Download,
  FileText,
  Sparkles,
} from 'lucide-react';
import { MotionConfig, motion, useScroll, useSpring } from 'motion/react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { postLandingOpen, writeTrackingCookie } from '@/lib/landing-track';
import '@/styles/landings.css';
import { AmbientStageCanvas } from './AmbientStageCanvas';
import { LandingVideoTheater } from './LandingVideoTheater';
import { useReducedMotion, useSmoothScroll } from './useSmoothScroll';

export interface PersonalizedLandingProps {
  spec: PersonalizedLandingSpec;
  slug?: string;
  mode?: 'public' | 'preview';
  grantEndpoint?: (videoId: string) => string;
  posterEndpoint?: (videoId: string) => string;
  visitorLabel?: string;
  watermark?: string | null;
  documents?: readonly { label: string; href: string }[];
  extra?: ReactNode;
  onTrack?: (event: LandingOpen) => void | Promise<void>;
}

const NO_DOCUMENTS: readonly { label: string; href: string }[] = [];

type BezierEase = [number, number, number, number] | 'linear';

function parseBezierEasing(raw: string): BezierEase {
  const match =
    /cubic-bezier\(\s*([\d.+-]+)\s*,\s*([\d.+-]+)\s*,\s*([\d.+-]+)\s*,\s*([\d.+-]+)\s*\)/i.exec(
      raw,
    );
  if (!match) return 'linear';
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if (![a, b, c, d].every(Number.isFinite)) return 'linear';
  return [a, b, c, d];
}

function readChoice(): LandingChoice {
  if (typeof document === 'undefined') return 'pending';
  try {
    return landingChoice(document.cookie, localStorage.getItem(LANDING_REFUSAL_KEY));
  } catch {
    return landingChoice(document.cookie, null);
  }
}

function actionStatusMeta(status: LandingActionItem['status']): {
  label: string;
  tone: 'open' | 'answered' | 'next';
} {
  if (status === 'open') return { label: 'Open', tone: 'open' };
  if (status === 'answered') return { label: 'Answered', tone: 'answered' };
  return { label: 'Next step', tone: 'next' };
}

function ScrollProgressHairline() {
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, {
    stiffness: 220,
    damping: 32,
    restDelta: 0.001,
  });

  return <motion.div className="plp-scroll-progress" aria-hidden="true" style={{ scaleX }} />;
}

interface RevealProps {
  children: ReactNode;
  animate: boolean;
  durationSec: number;
  delaySec?: number;
  ease: BezierEase;
  liftPx?: number;
  className?: string;
  id?: string;
  region?: 'work' | 'story';
  labelledBy?: string;
}

function inViewProps(
  animate: boolean,
  liftPx: number,
  durationSec: number,
  delaySec: number,
  ease: BezierEase,
) {
  if (!animate) {
    return { initial: false as const };
  }
  return {
    initial: { opacity: 0, y: liftPx },
    whileInView: { opacity: 1, y: 0 },
    viewport: { once: true, amount: 0.15 } as const,
    transition: { duration: durationSec, delay: delaySec, ease },
  };
}

function RevealSection({
  children,
  animate,
  durationSec,
  delaySec = 0,
  ease,
  liftPx = 18,
  className,
  id,
  region,
  labelledBy,
}: RevealProps) {
  return (
    <motion.section
      {...(id ? { id } : {})}
      {...(className ? { className } : {})}
      {...(region ? { 'data-region': region } : {})}
      {...(labelledBy ? { 'aria-labelledby': labelledBy } : {})}
      {...inViewProps(animate, liftPx, durationSec, delaySec, ease)}
    >
      {children}
    </motion.section>
  );
}

function CookieSheet({
  idPrefix,
  autoFocus,
  onAccept,
  onRefuse,
}: {
  idPrefix: string;
  autoFocus: boolean;
  onAccept: () => void;
  onRefuse: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (autoFocus) dialogRef.current?.focus();
  }, [autoFocus]);

  const titleId = `${idPrefix}-cookie-title`;
  const bodyId = `${idPrefix}-cookie-body`;

  return (
    <div
      ref={dialogRef}
      className="plp-cookie"
      role="dialog"
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      aria-modal="false"
    >
      <div className="plp-cookie-copy">
        <h2 id={titleId}>Accept tracking?</h2>
        <p id={bodyId}>
          This page can record that you opened it. That happens only if you accept. Refuse, and no
          tracking cookie is stored.
        </p>
      </div>
      <div className="plp-cookie-actions">
        <button type="button" className="plp-cookie-refuse" onClick={onRefuse}>
          Refuse
        </button>
        <button type="button" className="plp-cookie-accept" onClick={onAccept}>
          Accept
        </button>
      </div>
    </div>
  );
}

function VisitorNameSheet({
  idPrefix,
  autoFocus,
  error,
  onSave,
}: {
  idPrefix: string;
  autoFocus: boolean;
  error: boolean;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [blank, setBlank] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus) fieldRef.current?.focus();
  }, [autoFocus]);

  const fieldId = `${idPrefix}-visitor-name`;

  return (
    <form
      className="plp-cookie plp-cookie-form"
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
      <div className="plp-cookie-field-wrap">
        <label htmlFor={fieldId}>Your name</label>
        <input
          ref={fieldRef}
          id={fieldId}
          className="plp-name-field"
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
          <p role="alert" className="plp-cookie-alert">
            Enter a name.
          </p>
        ) : error ? (
          <p role="alert" className="plp-cookie-alert">
            Could not record that. Try again.
          </p>
        ) : (
          <p className="plp-cookie-hint">The person who sent this page can see this name.</p>
        )}
      </div>
      <button type="submit" className="plp-cookie-accept plp-cookie-submit">
        Save my name
      </button>
    </form>
  );
}

function DossierCard({
  block,
  index,
  showIndex,
  animate,
  durationSec,
  staggerSec,
  ease,
}: {
  block: LandingNarrativeBlock;
  index: number;
  showIndex: boolean;
  animate: boolean;
  durationSec: number;
  staggerSec: number;
  ease: BezierEase;
}) {
  const safeUrl = block.url ? publicHttpsUrl(block.url) : null;
  const bullets = block.bullets ?? [];

  return (
    <motion.article
      className="plp-dossier-card"
      data-kind={block.kind}
      {...inViewProps(animate, 14, durationSec, Math.min(index * staggerSec, 0.32), ease)}
    >
      <div className="plp-dossier-card-head">
        {showIndex ? (
          <span className="plp-dossier-num">{String(index + 1).padStart(2, '0')}</span>
        ) : null}
        {block.eyebrow ? <span className="plp-dossier-eyebrow">{block.eyebrow}</span> : null}
        {block.sourceLabel ? (
          <span className="plp-source-tag">
            <FileText size={12} aria-hidden="true" />
            <span>{block.sourceLabel}</span>
          </span>
        ) : null}
      </div>
      <h3 className="plp-dossier-heading">{block.heading}</h3>
      {block.body ? <p className="plp-dossier-body">{block.body}</p> : null}
      {bullets.length > 0 ? (
        <ul className="plp-dossier-bullets">
          {bullets.map((bullet, bulletIndex) => (
            <li key={`${block.id}-b-${bulletIndex}`}>{bullet}</li>
          ))}
        </ul>
      ) : null}
      {safeUrl ? (
        <a className="plp-inline-link" href={safeUrl} target="_blank" rel="noreferrer">
          <span>Read verified source</span>
          <ArrowUpRight size={14} aria-hidden="true" />
        </a>
      ) : null}
    </motion.article>
  );
}

/**
 * Editorial, multi-archetype personalized landing page renderer.
 * Supports 5 archetypes, Mantu / Amaris / Anonymized themes, WebGL ambient canvas,
 * Lenis smooth scrolling, Vision HLS video theater with chapter jump pills, and GDPR tracking.
 */
export function PersonalizedLanding({
  spec,
  slug,
  mode = 'public',
  grantEndpoint,
  posterEndpoint,
  visitorLabel = '',
  watermark = null,
  documents = NO_DOCUMENTS,
  extra,
  onTrack = postLandingOpen,
}: PersonalizedLandingProps) {
  const idPrefix = useId().replace(/:/g, '');
  const prefersReduced = useReducedMotion();
  const reduced = spec.motionSpec.reducedMotion || prefersReduced;
  const motionProfile = reduced ? 'off' : spec.motionSpec.profile;
  const isPublic = mode === 'public';

  useSmoothScroll(isPublic && !reduced && motionProfile !== 'off');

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

  const effectiveSlug = slug?.trim() || (spec.anonymized ? 'briefing' : spec.customer);
  const brandCustomer = spec.anonymized ? null : spec.customer;
  const showMantuMark = brandCustomer === 'mantu';
  const isAmaris = brandCustomer === 'amaris';
  const showWorkNumbers = isAmaris;
  const displayBrandName = spec.anonymized ? 'Vision' : spec.customerName || 'Vision';
  const displayRecipientCompany = spec.anonymized ? '' : spec.recipientCompany.trim();
  const displayRecipientName = spec.anonymized ? '' : (spec.recipientName?.trim() ?? '');

  useEffect(() => {
    if (!isPublic || typeof document === 'undefined') return;
    const previousTitle = document.title;
    const titleBase = spec.anonymized
      ? spec.headline || 'Briefing'
      : displayRecipientCompany
        ? `${displayBrandName} × ${displayRecipientCompany}`
        : spec.headline || displayBrandName;
    document.title = `${titleBase} · Vision`;
    return () => {
      document.title = previousTitle;
    };
  }, [displayBrandName, displayRecipientCompany, isPublic, spec.anonymized, spec.headline]);

  useEffect(() => {
    if (!isPublic || typeof document === 'undefined') return;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const previous = meta.getAttribute('content');
    meta.setAttribute('content', spec.tokens.background);
    return () => {
      if (previous !== null) meta.setAttribute('content', previous);
    };
  }, [isPublic, spec.tokens.background]);

  const publish = (label: string) => {
    const event = landingOpenEvent(effectiveSlug, 'accepted', Date.now(), label);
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
      /* private browsing may block localStorage */
    }
    setChoice('accepted');
    if (spec.anonymized) return;
    publish(visitorLabel);
  };

  const refuse = () => {
    try {
      localStorage.setItem(LANDING_REFUSAL_KEY, 'refused');
    } catch {
      /* private browsing may block localStorage */
    }
    setChoice('refused');
    setAskName(false);
  };

  const needsName =
    !spec.anonymized && !saved && choice === 'accepted' && (askName || visitorLabel.trim() === '');
  const sheetOpen = choice === 'pending' || needsName;

  const canAnimateInView =
    !reduced && motionProfile !== 'off' && typeof IntersectionObserver !== 'undefined';

  const ease = useMemo(() => parseBezierEasing(spec.motionSpec.easing), [spec.motionSpec.easing]);
  const entranceSec = Math.max(0.2, spec.motionSpec.entranceDurationMs / 1000);
  const staggerSec = Math.max(0.03, spec.motionSpec.staggerMs / 1000);

  const dossierBlocks = useMemo(
    () =>
      spec.sections.filter(
        (block) => block.kind !== 'work' && block.kind !== 'story' && block.kind !== 'outcome',
      ),
    [spec.sections],
  );

  const verifiedNews = useMemo(
    () =>
      spec.news.flatMap((item) => {
        const url = publicHttpsUrl(item.url);
        if (!url) return [];
        return [{ ...item, url }];
      }),
    [spec.news],
  );

  const hasVideos = spec.videos.length > 0;
  const hasMetrics = spec.metrics.length > 0;
  const hasWork = spec.workHighlights.length > 0;
  const hasDossier = dossierBlocks.length > 0;
  const hasStory =
    spec.story.title.trim() !== '' ||
    spec.story.summary.trim() !== '' ||
    spec.story.outcome.trim() !== '';
  const hasMeetingBrief = spec.meetingBrief.length > 0;
  const hasNews = verifiedNews.length > 0;
  const showExecutiveSummary =
    spec.executiveSummary.trim() !== '' && spec.executiveSummary.trim() !== spec.lede.trim();

  const primaryTargetId = hasVideos
    ? `${idPrefix}-watch`
    : hasMeetingBrief
      ? `${idPrefix}-brief`
      : hasDossier
        ? `${idPrefix}-dossier`
        : `${idPrefix}-story`;

  const scrollToTarget = (targetId: string) => {
    if (typeof document === 'undefined') return;
    const node = document.getElementById(targetId);
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        block: 'start',
      });
    }
  };

  const rootStyle = {
    '--plp-bg': spec.tokens.background,
    '--plp-surface': spec.tokens.surface,
    '--plp-surface-elevated': spec.tokens.surfaceElevated,
    '--plp-ink': spec.tokens.ink,
    '--plp-muted': spec.tokens.muted,
    '--plp-accent': spec.tokens.accent,
    '--plp-accent-ink': spec.tokens.accentInk,
    '--plp-highlight': spec.tokens.highlight,
    '--plp-border': spec.tokens.border,
    '--plp-hover-lift': `${reduced ? 0 : spec.motionSpec.hoverLiftPx}px`,
    fontFamily: `"${spec.tokens.font}", sans-serif`,
  } as CSSProperties;

  const isExecutiveFirst = spec.archetype === 'executive-brief';
  const isDossierGrid =
    spec.archetype === 'editorial-dossier' || spec.archetype === 'kinetic-showcase';

  const metricsSection = hasMetrics ? (
    <RevealSection
      className="plp-wrap plp-section plp-metrics-section"
      animate={canAnimateInView}
      durationSec={entranceSec}
      ease={ease}
      labelledBy={`${idPrefix}-metrics-heading`}
    >
      <div className="plp-section-head">
        <p className="plp-section-kicker">Verified Evidence</p>
        <h2 id={`${idPrefix}-metrics-heading`} className="plp-section-title">
          Key figures
        </h2>
      </div>
      <dl className="plp-metrics-grid">
        {spec.metrics.map((metric, index) => (
          <motion.div
            key={`${metric.value}-${metric.label}-${index}`}
            className="plp-metric-card"
            {...inViewProps(
              canAnimateInView,
              12,
              entranceSec,
              Math.min(index * staggerSec, 0.28),
              ease,
            )}
          >
            <dd className="plp-metric-value">{metric.value}</dd>
            <dt className="plp-metric-label">{metric.label}</dt>
            {metric.source ? <p className="plp-metric-source">{metric.source}</p> : null}
          </motion.div>
        ))}
      </dl>
    </RevealSection>
  ) : null;

  const executiveSummaryBand = showExecutiveSummary ? (
    <RevealSection
      className="plp-wrap plp-section plp-executive-section"
      animate={canAnimateInView}
      durationSec={entranceSec}
      ease={ease}
      labelledBy={`${idPrefix}-exec-heading`}
    >
      <div className="plp-executive-card">
        <p className="plp-section-kicker">Executive Summary</p>
        <h2 id={`${idPrefix}-exec-heading`} className="plp-sr-only">
          Executive summary
        </h2>
        <p className="plp-executive-copy">{spec.executiveSummary}</p>
      </div>
    </RevealSection>
  ) : null;

  const meetingBriefSection = hasMeetingBrief ? (
    <RevealSection
      id={`${idPrefix}-brief`}
      className="plp-wrap plp-section plp-meeting-section"
      animate={canAnimateInView}
      durationSec={entranceSec}
      ease={ease}
      labelledBy={`${idPrefix}-brief-heading`}
    >
      <div className="plp-section-head">
        <p className="plp-section-kicker">Alignment &amp; Follow-Through</p>
        <h2 id={`${idPrefix}-brief-heading`} className="plp-section-title">
          Meeting brief &amp; next steps
        </h2>
      </div>
      <ol className="plp-meeting-list">
        {spec.meetingBrief.map((item, index) => {
          const status = actionStatusMeta(item.status);
          return (
            <motion.li
              key={`${item.label}-${index}`}
              className="plp-meeting-item"
              data-status={status.tone}
              {...inViewProps(
                canAnimateInView,
                10,
                entranceSec,
                Math.min(index * staggerSec, 0.25),
                ease,
              )}
            >
              <span className="plp-meeting-badge" data-status={status.tone}>
                {status.tone === 'open' ? (
                  <CircleDot size={13} aria-hidden="true" />
                ) : status.tone === 'answered' ? (
                  <CheckCircle2 size={13} aria-hidden="true" />
                ) : (
                  <ArrowRight size={13} aria-hidden="true" />
                )}
                <span>{status.label}</span>
              </span>
              <div className="plp-meeting-copy">
                <p className="plp-meeting-label">{item.label}</p>
                {item.owner ? <p className="plp-meeting-owner">{item.owner}</p> : null}
              </div>
            </motion.li>
          );
        })}
      </ol>
    </RevealSection>
  ) : null;

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="plp-page"
        data-archetype={spec.archetype}
        data-mode={mode}
        data-customer={brandCustomer ?? undefined}
        data-accent={spec.tokens.accent}
        data-highlight={spec.tokens.highlight}
        data-font={spec.tokens.font}
        data-motion={motionProfile}
        data-anonymized={spec.anonymized ? 'true' : 'false'}
        data-choice={choice}
        data-sheet={sheetOpen ? 'open' : 'closed'}
        data-tracked={choice === 'accepted' ? 'on' : 'off'}
        data-open={saved ? 'saved' : 'idle'}
        style={rootStyle}
      >
        {isPublic && spec.motionSpec.scrollProgress && !reduced ? <ScrollProgressHairline /> : null}

        <a className="plp-skip" href={`#${idPrefix}-main`}>
          Skip to the briefing
        </a>

        <header className="plp-bar">
          <div className="plp-wrap plp-bar-inner">
            <div className="plp-lockup" translate="no">
              {showMantuMark ? (
                <img className="plp-mark-img" src={MANTU_MARK} alt="" width={525} height={342} />
              ) : null}
              <span className="plp-brand-name">{displayBrandName}</span>
              {isAmaris ? <span className="plp-brand-affiliation">Part of Mantu</span> : null}
              {displayRecipientCompany ? (
                <>
                  <span className="plp-lockup-divider" aria-hidden="true">
                    /
                  </span>
                  <span className="plp-recipient-name">{displayRecipientCompany}</span>
                </>
              ) : null}
            </div>

            <div className="plp-bar-meta">
              <p className="plp-prepared">Prepared with Vision</p>
              <p className="plp-flag">{spec.anonymized ? 'Anonymized' : 'Not anonymized'}</p>
            </div>
          </div>
        </header>

        <main id={`${idPrefix}-main`} className="plp-main">
          <section className="plp-hero-band">
            <AmbientStageCanvas
              customer={spec.customer}
              archetype={spec.archetype}
              anonymized={spec.anonymized}
              enabled={!reduced && motionProfile !== 'off'}
            />

            <div className="plp-wrap plp-hero">
              <motion.div
                className="plp-hero-copy"
                initial={canAnimateInView ? { opacity: 0, y: 16 } : false}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: entranceSec, ease }}
              >
                <div className="plp-eyebrow-row">
                  <p className="plp-eyebrow">{spec.eyebrow}</p>
                  {isAmaris && !spec.eyebrow.toLowerCase().includes('part of mantu') ? (
                    <span className="plp-eyebrow-sep" aria-hidden="true">
                      ·
                    </span>
                  ) : null}
                  {isAmaris && !spec.eyebrow.toLowerCase().includes('part of mantu') ? (
                    <span className="plp-eyebrow-sub">Part of Mantu</span>
                  ) : null}
                </div>

                <h1 className="plp-title">{spec.headline}</h1>

                {spec.lede ? <p className="plp-lede">{spec.lede}</p> : null}

                {displayRecipientName ? (
                  <p className="plp-greeting">{`Prepared for ${displayRecipientName}`}</p>
                ) : null}

                <div className="plp-hero-actions">
                  <a
                    href={`#${primaryTargetId}`}
                    className="plp-cta"
                    onClick={(event) => {
                      event.preventDefault();
                      scrollToTarget(primaryTargetId);
                    }}
                  >
                    <span>{spec.ctaLabel}</span>
                    <ArrowDownRight size={17} aria-hidden="true" />
                  </a>

                  {hasVideos && hasMeetingBrief ? (
                    <a
                      href={`#${idPrefix}-brief`}
                      className="plp-cta-secondary"
                      onClick={(event) => {
                        event.preventDefault();
                        scrollToTarget(`${idPrefix}-brief`);
                      }}
                    >
                      <span>Jump to next steps</span>
                    </a>
                  ) : null}
                </div>
              </motion.div>

              {hasVideos ? (
                <motion.div
                  id={`${idPrefix}-watch`}
                  className="plp-hero-stage"
                  initial={canAnimateInView ? { opacity: 0, y: 20 } : false}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: entranceSec, delay: staggerSec, ease }}
                >
                  <LandingVideoTheater
                    videos={spec.videos}
                    customer={brandCustomer}
                    {...(grantEndpoint ? { grantEndpoint } : {})}
                    {...(posterEndpoint ? { posterEndpoint } : {})}
                    {...(watermark !== undefined ? { watermarkText: watermark } : {})}
                  />
                </motion.div>
              ) : null}
            </div>
          </section>

          {isExecutiveFirst ? (
            <>
              {metricsSection}
              {executiveSummaryBand}
              {meetingBriefSection}
            </>
          ) : (
            <>
              {metricsSection}
              {executiveSummaryBand}
            </>
          )}

          {hasWork ? (
            <RevealSection
              className="plp-wrap plp-section plp-work-section"
              region="work"
              animate={canAnimateInView}
              durationSec={entranceSec}
              ease={ease}
              labelledBy={`${idPrefix}-work-heading`}
            >
              <div className="plp-section-head">
                <p className="plp-section-kicker">
                  {isAmaris ? 'Part of Mantu' : 'Selected Highlights'}
                </p>
                <h2 id={`${idPrefix}-work-heading`} className="plp-section-title">
                  {isAmaris
                    ? 'Part of Mantu'
                    : !spec.anonymized && spec.customerName
                      ? `Work with ${spec.customerName}`
                      : 'Capability highlights'}
                </h2>
              </div>

              <ol className="plp-work-list" data-numbered={showWorkNumbers ? 'true' : 'false'}>
                {spec.workHighlights.map((item, index) => (
                  <motion.li
                    key={`work-${index}`}
                    className="plp-work-item"
                    {...inViewProps(
                      canAnimateInView,
                      12,
                      entranceSec,
                      Math.min(index * staggerSec, 0.25),
                      ease,
                    )}
                  >
                    {showWorkNumbers ? (
                      <span className="plp-work-index">{String(index + 1).padStart(2, '0')}</span>
                    ) : (
                      <span className="plp-work-rule" aria-hidden="true" />
                    )}
                    <p className="plp-work-copy">{item}</p>
                  </motion.li>
                ))}
              </ol>
            </RevealSection>
          ) : null}

          {hasDossier ? (
            <RevealSection
              id={`${idPrefix}-dossier`}
              className="plp-wrap plp-section plp-dossier-section"
              animate={canAnimateInView}
              durationSec={entranceSec}
              ease={ease}
              labelledBy={`${idPrefix}-dossier-heading`}
            >
              <div className="plp-section-head">
                <p className="plp-section-kicker">Curated Dossier</p>
                <h2 id={`${idPrefix}-dossier-heading`} className="plp-section-title">
                  Scope, evidence &amp; perspective
                </h2>
              </div>
              <div
                className="plp-dossier-grid"
                data-layout={isDossierGrid ? 'two-column' : 'editorial'}
              >
                {dossierBlocks.map((block, index) => (
                  <DossierCard
                    key={block.id}
                    block={block}
                    index={index}
                    showIndex={spec.archetype === 'editorial-dossier'}
                    animate={canAnimateInView}
                    durationSec={entranceSec}
                    staggerSec={staggerSec}
                    ease={ease}
                  />
                ))}
              </div>
            </RevealSection>
          ) : null}

          {hasStory ? (
            <RevealSection
              id={`${idPrefix}-story`}
              className="plp-wrap plp-section plp-story-section"
              region="story"
              animate={canAnimateInView}
              durationSec={entranceSec}
              ease={ease}
              labelledBy={`${idPrefix}-story-heading`}
            >
              <div className="plp-story-panel">
                <p className="plp-section-kicker">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>Case Spotlight</span>
                </p>
                {spec.story.title ? (
                  <h2 id={`${idPrefix}-story-heading`} className="plp-story-title">
                    {spec.story.title}
                  </h2>
                ) : null}
                {spec.story.summary ? (
                  <p className="plp-story-summary">{spec.story.summary}</p>
                ) : null}
                {spec.story.outcome ? (
                  <blockquote className="plp-story-outcome">
                    <span className="plp-story-outcome-label">Measured outcome</span>
                    <p>{spec.story.outcome}</p>
                  </blockquote>
                ) : null}
              </div>
            </RevealSection>
          ) : null}

          {!isExecutiveFirst ? meetingBriefSection : null}

          {hasNews ? (
            <RevealSection
              className="plp-wrap plp-section plp-news-section"
              animate={canAnimateInView}
              durationSec={entranceSec}
              ease={ease}
              labelledBy={`${idPrefix}-news-heading`}
            >
              <div className="plp-section-head">
                <p className="plp-section-kicker">Verified Further Reading</p>
                <h2 id={`${idPrefix}-news-heading`} className="plp-section-title">
                  Recent coverage
                </h2>
              </div>
              <ul className="plp-news-grid">
                {verifiedNews.map((item) => (
                  <li key={item.url} className="plp-news-card">
                    <a href={item.url} target="_blank" rel="noreferrer" className="plp-news-link">
                      <span className="plp-news-title">{item.title}</span>
                      <span className="plp-news-footer">
                        {item.published ? (
                          <time className="plp-news-date">{item.published}</time>
                        ) : null}
                        <ArrowUpRight size={15} aria-hidden="true" />
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </RevealSection>
          ) : null}

          <section
            className="plp-wrap plp-section plp-closing-section"
            aria-label="Briefing footer"
          >
            <div className="plp-closing-band">
              <div className="plp-closing-copy">
                <p className="plp-closing-note">{spec.ctaNote}</p>
                {watermark ? <p className="plp-closing-meta">{`Watermark ${watermark}`}</p> : null}
              </div>

              {documents.length > 0 ? (
                <div className="plp-documents" aria-label="Downloadable briefing formats">
                  {documents.map((doc) => (
                    <a
                      key={doc.href}
                      href={doc.href}
                      data-offer="document"
                      className="plp-doc-link"
                    >
                      <Download size={14} aria-hidden="true" />
                      <span>{doc.label}</span>
                    </a>
                  ))}
                </div>
              ) : null}
            </div>

            {extra ? <div className="plp-extra">{extra}</div> : null}

            {saved ? (
              <p className="plp-status-note" role="status">
                Recorded.
              </p>
            ) : null}
          </section>
        </main>

        {choice === 'pending' ? (
          <CookieSheet
            idPrefix={idPrefix}
            autoFocus={isPublic}
            onAccept={accept}
            onRefuse={refuse}
          />
        ) : null}

        {needsName ? (
          <VisitorNameSheet
            idPrefix={idPrefix}
            autoFocus={isPublic}
            error={saveError}
            onSave={publish}
          />
        ) : null}
      </div>
    </MotionConfig>
  );
}
