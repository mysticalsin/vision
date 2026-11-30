import {
  ARCHETYPE_CATALOG,
  type LandingQualityDimension,
  type LandingQualityReport,
  type PersonalizedLandingSpec,
} from '@vision/core';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  Globe,
  Monitor,
  PencilLine,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tablet,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { PersonalizedLanding } from '@/components/landings/PersonalizedLanding';
import { engineDisplayName } from '@/components/landings/StudioModelPanel';
import { CopyButton } from '@/components/share/CopyLink';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';

export type PreviewDevice = 'desktop' | 'tablet' | 'mobile';

export interface BuiltLandingState {
  id: string | null;
  slug: string;
  status: 'draft' | 'published' | 'archived';
  engine: string;
  saved: boolean;
  publicUrl: string | null;
  spec: PersonalizedLandingSpec;
  quality: LandingQualityReport;
}

export interface StudioPreviewStageProps {
  /** Active spec to render live (either unsaved draft or built & saved). */
  spec: PersonalizedLandingSpec;
  quality: LandingQualityReport;
  previewSlug: string;
  built: BuiltLandingState | null;
  /** True when the user edited inputs after the last build (shows live unsaved preview). */
  dirtySinceBuild: boolean;
  generating: boolean;
  publishing: boolean;
  savingCopy: boolean;
  actionError?: string;
  onTogglePublish?: () => void;
  onRefineCopy?: (patch: { headline: string; lede: string; ctaLabel: string }) => void;
}

const DIMENSION_LABELS: Readonly<Record<LandingQualityDimension, string>> = {
  contrast: 'Contrast (WCAG AA)',
  typography: 'Typography',
  narrative: 'Narrative clarity',
  grounding: 'Source grounding',
  video: 'Video & chapters',
  motion: 'Motion discipline',
  responsive: 'Responsive safety',
  anonymization: 'Anonymization',
  accessibility: 'Accessibility',
};

const DEVICES: readonly {
  id: PreviewDevice;
  label: string;
  widthLabel: string;
  icon: typeof Monitor;
}[] = [
  { id: 'desktop', label: 'Desktop', widthLabel: '1280', icon: Monitor },
  { id: 'tablet', label: 'Tablet', widthLabel: '768', icon: Tablet },
  { id: 'mobile', label: 'Mobile', widthLabel: '390', icon: Smartphone },
];

const videoGrantEndpoint = (videoId: string) =>
  `/api/landing-pages/studio/videos/${encodeURIComponent(videoId)}/playback-grant`;

const videoPosterEndpoint = (videoId: string) =>
  `/api/landing-pages/studio/videos/${encodeURIComponent(videoId)}/poster`;

/**
 * Interactive right-hand preview stage with live unsaved preview vs built & saved state,
 * Desktop/Tablet/Mobile viewport bezel, publish/export actions, Craft Scorecard, and quick copy polish.
 */
export function StudioPreviewStage({
  spec,
  quality,
  previewSlug,
  built,
  dirtySinceBuild,
  generating,
  publishing,
  savingCopy,
  actionError,
  onTogglePublish,
  onRefineCopy,
}: StudioPreviewStageProps) {
  const [device, setDevice] = useState<PreviewDevice>('desktop');
  const [scorecardOpen, setScorecardOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [draftHeadline, setDraftHeadline] = useState(spec.headline);
  const [draftLede, setDraftLede] = useState(spec.lede);
  const [draftCta, setDraftCta] = useState(spec.ctaLabel);

  useEffect(() => {
    setDraftHeadline(spec.headline);
    setDraftLede(spec.lede);
    setDraftCta(spec.ctaLabel);
  }, [spec.ctaLabel, spec.headline, spec.lede]);

  const isBuiltView = built !== null && !dirtySinceBuild;
  const isSaved = isBuiltView && built.saved && built.id !== null;
  const effectiveSlug = isBuiltView ? built.slug : previewSlug;
  const isPublished = isSaved && built.status === 'published';
  const resolvedPublicUrl =
    isPublished && built.publicUrl
      ? built.publicUrl
      : isPublished && typeof window !== 'undefined'
        ? `${window.location.origin}/p/${built.slug}`
        : isPublished
          ? `/p/${built.slug}`
          : null;

  const archetypeLabel = ARCHETYPE_CATALOG[spec.archetype].label;

  function submitCopyEdit(event: FormEvent) {
    event.preventDefault();
    if (!onRefineCopy || savingCopy) return;
    onRefineCopy({
      headline: draftHeadline.trim() || spec.headline,
      lede: draftLede.trim() || spec.lede,
      ctaLabel: draftCta.trim() || spec.ctaLabel,
    });
  }

  return (
    <div className="grid min-w-0 gap-4">
      <div className="studio-preview-shell">
        <div className="studio-preview-toolbar">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {generating ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground">
                <Sparkles size={13} aria-hidden="true" />
                <span>Building &amp; polishing…</span>
              </span>
            ) : isSaved ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-3 py-1 text-xs font-semibold text-success-text">
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>Built &amp; saved</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-warning-soft px-3 py-1 text-xs font-semibold text-warning-text">
                <Eye size={13} aria-hidden="true" />
                <span>Live preview (unsaved)</span>
              </span>
            )}

            {isSaved ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-medium text-heading">
                <span>{engineDisplayName(built.engine)}</span>
              </span>
            ) : null}

            <span
              className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-semibold text-heading tabular-nums"
              title="Automated craft & accessibility score"
            >
              <ShieldCheck size={12} aria-hidden="true" />
              <span>{`Craft ${quality.score}/100`}</span>
            </span>

            <span className="studio-preview-url" title={`/p/${effectiveSlug}`}>
              <Globe size={12} aria-hidden="true" />
              <span>{`/p/${effectiveSlug}`}</span>
            </span>
          </div>

          <div className="studio-device-switch" role="group" aria-label="Preview viewport">
            {DEVICES.map((item) => {
              const Icon = item.icon;
              const active = device === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="studio-device-btn"
                  data-active={active ? 'true' : 'false'}
                  aria-pressed={active}
                  aria-label={`${item.label} preview (${item.widthLabel}px)`}
                  onClick={() => setDevice(item.id)}
                >
                  <Icon size={13} aria-hidden="true" />
                  <span className="hidden sm:inline">{item.label}</span>
                  <span>{item.widthLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Publish, Public URL & Export Bar when saved */}
        {isSaved && built.id ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              {onTogglePublish ? (
                <Button
                  type="button"
                  variant={isPublished ? 'secondary' : 'primary'}
                  size="sm"
                  loading={publishing}
                  onClick={onTogglePublish}
                >
                  <Globe size={14} aria-hidden="true" />
                  <span>{isPublished ? 'Unpublish' : 'Publish to /p/'}</span>
                </Button>
              ) : null}

              {isPublished ? (
                <>
                  <Button asChild variant="secondary" size="sm">
                    <Link to={`/p/${built.slug}`}>
                      <ExternalLink size={14} aria-hidden="true" />
                      <span>{`Open /p/${built.slug}`}</span>
                    </Link>
                  </Button>
                  {resolvedPublicUrl ? (
                    <CopyButton text={resolvedPublicUrl} label="Copy public URL" size="sm" />
                  ) : null}
                </>
              ) : (
                <span className="text-xs text-muted-foreground">
                  Saved as draft · publish when ready to share publicly.
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <a
                href={`/api/landing-pages/personalized/${built.id}/pptx`}
                aria-label="Export generated page as PowerPoint"
                className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 font-medium text-heading transition-colors hover:border-primary hover:bg-accent"
              >
                <Download size={12} aria-hidden="true" />
                <span>PPTX</span>
              </a>
              <a
                href={`/api/landing-pages/personalized/${built.id}/docx`}
                aria-label="Export generated page as Word proposal"
                className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 font-medium text-heading transition-colors hover:border-primary hover:bg-accent"
              >
                <Download size={12} aria-hidden="true" />
                <span>DOCX</span>
              </a>
              <a
                href={`/api/landing-pages/personalized/${built.id}/txt`}
                aria-label="Export generated page as Plain text"
                className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 font-medium text-heading transition-colors hover:border-primary hover:bg-accent"
              >
                <Download size={12} aria-hidden="true" />
                <span>TXT</span>
              </a>
            </div>
          </div>
        ) : null}

        {actionError ? (
          <p
            role="alert"
            className="border-b border-border bg-danger-soft px-4 py-2 text-xs text-danger"
          >
            {actionError}
          </p>
        ) : null}

        {/* Responsive Live Preview Bezel */}
        <div className="studio-viewport-stage">
          <div className="studio-viewport-bezel" data-device={device}>
            <div className="studio-viewport-chrome" aria-hidden="true">
              <span className="studio-viewport-dot" />
              <span className="studio-viewport-dot" />
              <span className="studio-viewport-dot" />
              <span className="ml-2 truncate text-[11px] font-medium text-white/60">
                {`${archetypeLabel} · ${spec.anonymized ? 'Anonymized' : spec.customerName}`}
              </span>
            </div>

            <div
              className="studio-viewport-scroll min-w-0 overflow-x-clip"
              role="region"
              aria-label={isBuiltView ? 'Generated page' : 'Live landing preview'}
            >
              <PersonalizedLanding
                spec={spec}
                slug={effectiveSlug}
                mode="preview"
                grantEndpoint={videoGrantEndpoint}
                posterEndpoint={videoPosterEndpoint}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible Craft Scorecard */}
      <div className="studio-quality-card">
        <div className="studio-quality-header">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="studio-quality-score">{`${quality.score}/100`}</span>
            <div>
              <p className="text-sm font-semibold text-heading">
                {quality.passed ? 'Craft checks passed' : 'Craft review attention needed'}
              </p>
              <p className="text-xs text-muted-foreground">
                {`${quality.checks.filter((c) => c.passed).length} of ${quality.checks.length} dimensions verified · ${quality.passes} polish ${quality.passes === 1 ? 'pass' : 'passes'}`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isSaved && onRefineCopy ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-expanded={editOpen}
                onClick={() => setEditOpen((prev) => !prev)}
              >
                <PencilLine size={13} aria-hidden="true" />
                <span>Refine copy</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={scorecardOpen}
              onClick={() => setScorecardOpen((prev) => !prev)}
            >
              <span>{scorecardOpen ? 'Hide scorecard' : 'Inspect scorecard'}</span>
              {scorecardOpen ? (
                <ChevronUp size={14} aria-hidden="true" />
              ) : (
                <ChevronDown size={14} aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>

        {scorecardOpen ? (
          <>
            <div className="studio-quality-bars">
              {quality.checks.map((check) => (
                <div key={check.dimension} className="studio-quality-row">
                  <div className="studio-quality-row-head">
                    <span>{DIMENSION_LABELS[check.dimension]}</span>
                    <span className="studio-quality-row-num">{`${check.score}%`}</span>
                  </div>
                  <div className="studio-quality-meter" aria-hidden="true">
                    <div
                      className="studio-quality-fill"
                      data-passed={check.passed ? 'true' : 'false'}
                      style={{ width: `${Math.max(4, Math.min(100, check.score))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            {quality.findings.length > 0 || quality.repairsApplied.length > 0 ? (
              <ul className="studio-quality-findings">
                {quality.findings.map((finding, index) => (
                  <li key={`finding-${index}`}>{`Note: ${finding}`}</li>
                ))}
                {quality.repairsApplied.map((repair, index) => (
                  <li key={`repair-${index}`}>{`Auto-polished: ${repair}`}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}

        {editOpen && isSaved && onRefineCopy ? (
          <form
            className="grid gap-3 border-t border-border pt-4"
            onSubmit={submitCopyEdit}
            aria-label="Refine generated page copy"
          >
            <div>
              <Label htmlFor="studio-edit-headline">Headline</Label>
              <Input
                id="studio-edit-headline"
                value={draftHeadline}
                maxLength={90}
                onChange={(event) => setDraftHeadline(event.target.value)}
                className="h-10 text-sm"
              />
            </div>
            <div>
              <Label htmlFor="studio-edit-lede">Lede</Label>
              <Input
                id="studio-edit-lede"
                value={draftLede}
                maxLength={240}
                onChange={(event) => setDraftLede(event.target.value)}
                className="h-10 text-sm"
              />
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[12rem] flex-1">
                <Label htmlFor="studio-edit-cta">Primary button label</Label>
                <Input
                  id="studio-edit-cta"
                  value={draftCta}
                  maxLength={60}
                  onChange={(event) => setDraftCta(event.target.value)}
                  className="h-10 text-sm"
                />
              </div>
              <Button type="submit" size="sm" loading={savingCopy}>
                Apply copy update
              </Button>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}
