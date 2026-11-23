import { ArrowLeft, Film, TriangleAlert } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { AnalysisEditor } from '@/components/admin/AnalysisEditor';
import { DetectionList } from '@/components/admin/DetectionList';
import { ProcessingStatus } from '@/components/admin/ProcessingStatus';
import { PublishPanel } from '@/components/admin/PublishPanel';
import { MultiSuggestionField, SuggestionField } from '@/components/admin/SuggestionField';
import { segmentIndexAt, TranscriptPanel } from '@/components/library/TranscriptPanel';
import {
  VisionPlayer,
  type GrantSource,
  type PlayerHandle,
} from '@/components/player/VisionPlayer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import {
  adminGrantSource,
  adminPosterUrl,
  useAdminMutation,
  useAdminVideo,
  useReview,
  type ReviewData,
} from '@/lib/admin';
import { api, ApiError } from '@/lib/api';
import { languageName } from '@/lib/language';
import { useTaxonomy } from '@/lib/library';

const COMMON_LANGUAGES = ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'ar'];

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby={id}
      className="grid gap-5 rounded-3xl border border-border bg-card p-6 shadow-(--shadow-card)"
    >
      <h2 id={id} className="text-xl">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The video's own details, with the AI's suggestions beside each one to accept or replace. */
function DetailsCard({ data, savedUseCaseIds }: { data: ReviewData; savedUseCaseIds: string[] }) {
  const { video, suggestions } = data;
  const taxonomy = useTaxonomy();
  const [title, setTitle] = useState(video.title);
  const [description, setDescription] = useState(video.description ?? '');
  const [serviceLineId, setServiceLineId] = useState(video.serviceLineId);
  const [offerId, setOfferId] = useState(video.offerId);
  const [language, setLanguage] = useState(video.language);
  const [useCaseIds, setUseCaseIds] = useState<string[]>(savedUseCaseIds);
  const [useCasesTouched, setUseCasesTouched] = useState(false);
  const save = useAdminMutation((body: Record<string, unknown>) =>
    api(`/api/admin/videos/${video.id}`, { method: 'PATCH', body }),
  );

  const languages = [
    ...new Set([
      ...COMMON_LANGUAGES,
      ...(taxonomy.data?.languages ?? []),
      ...(video.language ? [video.language] : []),
      ...(suggestions.language ? [suggestions.language] : []),
    ]),
  ].map((code) => ({ id: code, name: languageName(code) }));
  const suggestedCode = suggestions.language?.toLowerCase();
  const suggestedLanguage = languages.find((l) => l.id === suggestedCode)?.id ?? null;

  const changes: Record<string, unknown> = {};
  if (title.trim() !== video.title) changes['title'] = title.trim();
  if ((description.trim() || null) !== video.description)
    changes['description'] = description.trim() || null;
  if (serviceLineId !== video.serviceLineId) changes['serviceLineId'] = serviceLineId;
  if (offerId !== video.offerId) changes['offerId'] = offerId;
  if (language !== video.language) changes['language'] = language;
  if (useCasesTouched) changes['useCaseIds'] = useCaseIds;
  const dirty = Object.keys(changes).length > 0 && title.trim() !== '';

  return (
    <Card id="details-title" title="Details">
      <form
        className="grid gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!dirty) return;
          save.mutate(changes, {
            onSuccess: () => {
              setUseCasesTouched(false);
              toast.success({ title: 'Details saved' });
            },
            onError: (err) =>
              toast.error({
                title: 'Could not save',
                description: err instanceof ApiError ? err.message : 'Try again.',
              }),
          });
        }}
      >
        <div className="grid gap-2">
          <Label htmlFor="review-title" className="mb-0">
            Title
          </Label>
          {suggestions.title && suggestions.title !== title ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded-full bg-accent px-3 py-1 font-medium text-accent-foreground">
                AI suggests: {suggestions.title}
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setTitle(suggestions.title ?? '')}
              >
                Use this title
              </Button>
            </div>
          ) : null}
          <Input
            id="review-title"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="review-description" className="mb-0">
            Description
          </Label>
          {suggestions.description && suggestions.description !== description ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded-full bg-accent px-3 py-1 font-medium text-accent-foreground">
                AI wrote a description
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setDescription(suggestions.description ?? '')}
              >
                Use the AI description
              </Button>
            </div>
          ) : null}
          <textarea
            id="review-description"
            rows={3}
            maxLength={5000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          />
        </div>
        <SuggestionField
          label="Service line"
          options={taxonomy.data?.serviceLines ?? []}
          value={serviceLineId}
          onChange={setServiceLineId}
          suggestion={suggestions.serviceLine}
          suggestedId={suggestions.serviceLineId}
        />
        <SuggestionField
          label="Offer"
          options={taxonomy.data?.offers ?? []}
          value={offerId}
          onChange={setOfferId}
          suggestion={suggestions.offer}
          suggestedId={suggestions.offerId}
        />
        <MultiSuggestionField
          label="Use cases"
          options={taxonomy.data?.useCases ?? []}
          value={useCaseIds}
          onChange={(ids) => {
            setUseCaseIds(ids);
            setUseCasesTouched(true);
          }}
          suggestion={suggestions.useCases}
          suggestedIds={suggestions.useCaseIds}
        />
        <SuggestionField
          label="Language"
          options={languages}
          value={language}
          onChange={setLanguage}
          suggestion={suggestions.language ? languageName(suggestions.language) : undefined}
          suggestedId={suggestedLanguage}
        />
        <div>
          <Button type="submit" loading={save.isPending} disabled={!dirty}>
            Save details
          </Button>
        </div>
      </form>
    </Card>
  );
}

function ReviewSkeleton() {
  return (
    <div role="status" className="grid gap-8 xl:grid-cols-2">
      <span className="sr-only">Loading review</span>
      <Skeleton className="aspect-video w-full rounded-2xl" />
      <div className="grid gap-4">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-40 w-full rounded-3xl" />
        <Skeleton className="h-40 w-full rounded-3xl" />
      </div>
    </div>
  );
}

function ReviewView({ data }: { data: ReviewData }) {
  const { video, version, analysis, detections } = data;
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [positionMs, setPositionMs] = useState(0);
  const source = useMemo<GrantSource>(() => adminGrantSource(version.id), [version.id]);

  const seek = useCallback((ms: number) => {
    player.current?.seek(ms, { play: true });
    stage.current?.scrollIntoView({
      block: 'nearest',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }, []);

  const transcript = analysis?.transcript ?? [];
  const playable = version.hlsPrefix !== null;
  const locked = version.id === video.publishedVersionId;
  const pending = detections.filter((d) => d.status === 'pending').length;
  // The video's saved use cases: the form replaces the whole set when it changes them.
  const saved = useAdminVideo(video.id);

  return (
    <div className="grid gap-6">
      <header className="grid gap-3">
        <Link
          to="/admin/review"
          className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Review queue
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone="purple">Version {version.number}</Badge>
          {locked ? <Badge tone="success">Published</Badge> : null}
        </div>
        <h1 className="text-3xl leading-tight break-words sm:text-4xl">{video.title}</h1>
        <p role="status" className="text-base text-muted-foreground">
          {locked
            ? 'This version is live.'
            : pending > 0
              ? `${pending} customer ${pending === 1 ? 'name needs' : 'names need'} your decision before this can be published.`
              : 'Every detection is decided. Choose where it belongs and publish.'}{' '}
          <a href="#publish" className="font-medium text-link underline-offset-4 hover:underline">
            Go to publish
          </a>
        </p>
      </header>

      <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-6 xl:sticky xl:top-24 xl:max-h-[calc(100dvh-7rem)] xl:grid-rows-[auto_minmax(0,1fr)]">
          <div ref={stage}>
            {playable ? (
              <VisionPlayer
                ref={player}
                source={source}
                sourceKey={version.id}
                title={video.title}
                chapters={analysis?.chapters ?? []}
                onTime={setPositionMs}
                {...(version.posterKey ? { poster: adminPosterUrl(version.id) } : {})}
              />
            ) : (
              <ProcessingStatus videoId={video.id} />
            )}
          </div>
          {transcript.length > 0 ? (
            <TranscriptPanel
              segments={transcript}
              activeIndex={segmentIndexAt(transcript, positionMs)}
              onSeek={seek}
              className="min-h-0 max-h-96 xl:max-h-none"
            />
          ) : null}
        </div>

        <div className="grid min-w-0 gap-6">
          <DetectionList detections={detections} onSeek={seek} locked={locked} />
          {saved.data ? (
            <DetailsCard
              key={`${version.id}-${video.updatedAt}`}
              data={data}
              savedUseCaseIds={saved.data.useCaseIds}
            />
          ) : (
            <Skeleton className="h-96 w-full rounded-3xl" />
          )}
          <Card id="analysis-title" title="AI summary and chapters">
            <AnalysisEditor
              key={version.id}
              versionId={version.id}
              analysis={analysis}
              locked={locked}
            />
          </Card>
          <div id="publish" className="scroll-mt-24">
            <PublishPanel video={video} version={version} detections={detections} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The review screen: watch the version, check every possible customer mention, then publish. */
export default function ReviewPage() {
  const { videoId = '' } = useParams();
  const [params] = useSearchParams();
  const review = useReview(videoId, params.get('versionId') ?? undefined);

  if (review.isPending) return <ReviewSkeleton />;
  if (review.isError || !review.data) {
    const missing = review.error instanceof ApiError && review.error.status === 404;
    return (
      <EmptyState
        icon={missing ? Film : TriangleAlert}
        title={missing ? 'Nothing to review here' : 'The review could not be loaded'}
        description={
          missing
            ? 'The video or version no longer exists. Open the review queue to pick another.'
            : 'Check your connection, then try again.'
        }
        action={
          missing ? (
            <Button asChild>
              <Link to="/admin/review">Back to the review queue</Link>
            </Button>
          ) : (
            <Button onClick={() => void review.refetch()}>Try again</Button>
          )
        }
      />
    );
  }
  return <ReviewView key={review.data.version.id} data={review.data} />;
}
