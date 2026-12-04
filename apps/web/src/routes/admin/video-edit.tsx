import { zodResolver } from '@hookform/resolvers/zod';
import {
  ArchiveRestore,
  ArrowLeft,
  Archive,
  ExternalLink,
  Film,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Link, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { ProcessingStatus, StateBadge } from '@/components/admin/ProcessingStatus';
import { RightsEditor } from '@/components/admin/RightsEditor';
import { SourceFiles } from '@/components/admin/SourceFiles';
import { MultiSuggestionField, SuggestionField } from '@/components/admin/SuggestionField';
import { Uploader } from '@/components/admin/Uploader';
import { VersionHistory } from '@/components/admin/VersionHistory';
import { SectionCapsule } from '@/components/library/SectionCapsule';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import {
  invalidateAdmin,
  useAdminMutation,
  useAdminVideo,
  videoStateOf,
  type AdminVideoDetail,
} from '@/lib/admin';
import { api, ApiError } from '@/lib/api';
import { languageName } from '@/lib/language';
import { useTaxonomy } from '@/lib/library';
import { advanceUpdatedAt, saveErrorText, withUseCaseToken } from '@/lib/video-patch';

const COMMON_LANGUAGES = ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'ar'];

export const videoDetailsSchema = z.object({
  title: z.string().trim().min(1, 'Enter a title.').max(200, 'Use 200 characters or fewer.'),
  description: z.string().max(5000, 'Use 5,000 characters or fewer.'),
  serviceLineId: z.string().nullable(),
  offerId: z.string().nullable(),
  useCaseIds: z.array(z.string()),
  language: z
    .string()
    .trim()
    .min(1, 'Enter a language.')
    .max(10, 'Use 10 characters or fewer.')
    .nullable(),
  ownerUserId: z.string().nullable(),
});
type Values = z.infer<typeof videoDetailsSchema>;

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="grid gap-4 rounded-3xl border border-border bg-card p-6 shadow-(--shadow-card)"
    >
      <div className="grid gap-1">
        <h2 id={id} className="text-xl">
          {title}
        </h2>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

function DetailsForm({ detail }: { detail: AdminVideoDetail }) {
  const { video } = detail;
  const taxonomy = useTaxonomy();
  const initial = useMemo<Values>(
    () => ({
      title: video.title,
      description: video.description ?? '',
      serviceLineId: video.serviceLineId,
      offerId: video.offerId,
      useCaseIds: detail.useCaseIds,
      language: video.language,
      ownerUserId: video.ownerUserId,
    }),
    [video, detail.useCaseIds],
  );
  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, dirtyFields, isDirty },
  } = useForm<Values>({ resolver: zodResolver(videoDetailsSchema), values: initial });
  const seenUpdatedAt = useRef(video.updatedAt);
  if (video.updatedAt > seenUpdatedAt.current) seenUpdatedAt.current = video.updatedAt;
  const save = useAdminMutation(
    (body: Record<string, unknown>) =>
      api<{ video: { updatedAt: number } }>(`/api/admin/videos/${video.id}`, {
        method: 'PATCH',
        body,
      }),
    { library: true },
  );

  const languages = [
    ...new Set([
      ...COMMON_LANGUAGES,
      ...(taxonomy.data?.languages ?? []),
      ...(video.language ? [video.language] : []),
    ]),
  ].map((code) => ({ id: code, name: languageName(code) }));

  return (
    <form
      className="grid gap-5"
      noValidate
      onSubmit={handleSubmit((values) => {
        const changes: Record<string, unknown> = {};
        for (const key of Object.keys(dirtyFields) as (keyof Values)[]) {
          changes[key] =
            key === 'description' && values.description.trim() === '' ? null : values[key];
        }
        if (Object.keys(changes).length === 0) return;
        save.mutate(withUseCaseToken(changes, seenUpdatedAt.current), {
          onSuccess: (body) => {
            seenUpdatedAt.current = advanceUpdatedAt(seenUpdatedAt.current, body.video.updatedAt);
            toast.success({ title: 'Details saved' });
          },
          onError: (err) =>
            toast.error({
              title: 'Could not save',
              description: saveErrorText(err),
            }),
        });
      })}
    >
      <div>
        <Label htmlFor="video-title">Title</Label>
        <Input
          id="video-title"
          aria-invalid={errors.title ? true : undefined}
          {...register('title')}
        />
        {errors.title ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {errors.title.message}
          </p>
        ) : null}
      </div>
      <div>
        <Label htmlFor="video-description">Description</Label>
        <textarea
          id="video-description"
          rows={4}
          className="w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          {...register('description')}
        />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Controller
          control={control}
          name="serviceLineId"
          render={({ field }) => (
            <SuggestionField
              label="Service line"
              options={taxonomy.data?.serviceLines ?? []}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
        <Controller
          control={control}
          name="offerId"
          render={({ field }) => (
            <SuggestionField
              label="Offer"
              options={taxonomy.data?.offers ?? []}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
        <Controller
          control={control}
          name="language"
          render={({ field }) => (
            <div>
              <SuggestionField
                label="Language"
                options={languages}
                value={field.value}
                onChange={field.onChange}
              />
              {errors.language ? (
                <p role="alert" className="mt-2 text-sm text-danger">
                  {errors.language.message}
                </p>
              ) : null}
            </div>
          )}
        />
        <Controller
          control={control}
          name="ownerUserId"
          render={({ field }) => (
            <SuggestionField
              label="Owner"
              options={taxonomy.data?.owners ?? []}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
      </div>
      <Controller
        control={control}
        name="useCaseIds"
        render={({ field }) => (
          <MultiSuggestionField
            label="Use cases"
            options={taxonomy.data?.useCases ?? []}
            value={field.value}
            onChange={field.onChange}
          />
        )}
      />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" loading={save.isPending} disabled={!isDirty}>
          Save details
        </Button>
        {isDirty ? (
          <Button variant="ghost" onClick={() => reset(initial)}>
            Discard changes
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function ArchiveButton({ video }: { video: AdminVideoDetail['video'] }) {
  const [open, setOpen] = useState(false);
  const archived = video.status === 'archived';
  const action = useAdminMutation(
    () =>
      api(`/api/admin/videos/${video.id}/${archived ? 'unarchive' : 'archive'}`, {
        method: 'POST',
      }),
    { library: true },
  );
  if (video.status !== 'published' && !archived) return null;
  return (
    <>
      <Button
        variant="secondary"
        onClick={() =>
          archived
            ? action.mutate(undefined, {
                onSuccess: () => toast.success({ title: 'Video restored' }),
                onError: (e) =>
                  toast.error({
                    title: 'Could not restore',
                    description: e instanceof ApiError ? e.message : 'Try again.',
                  }),
              })
            : setOpen(true)
        }
        loading={archived && action.isPending}
      >
        {archived ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />}
        {archived ? 'Unarchive' : 'Archive'}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive this video?</DialogTitle>
            <DialogDescription>
              It leaves the library and screenings stop playing it. Restore it at any time with
              Unarchive.
            </DialogDescription>
          </DialogHeader>
          {action.error ? (
            <p role="alert" className="text-sm text-danger">
              {action.error instanceof ApiError ? action.error.message : 'Try again.'}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={action.isPending}
              onClick={() =>
                action.mutate(undefined, {
                  onSuccess: () => {
                    setOpen(false);
                    toast.success({ title: 'Video archived' });
                  },
                })
              }
            >
              Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DeleteButton({ video }: { video: AdminVideoDetail['video'] }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const navigate = useNavigate();
  const client = useQueryClient();
  // Hook-level callbacks, not `mutate(…, { onSuccess })`: once the video is gone this page shows "not found" and
  // this component unmounts, which would drop per-call callbacks. Leave the page first, then refresh.
  const remove = useMutation({
    mutationFn: () =>
      api(`/api/admin/videos/${video.id}`, { method: 'DELETE', body: { confirm: typed } }),
    onSuccess: () => {
      toast.success({ title: 'Video deleted' });
      void navigate('/admin/videos');
      client.removeQueries({ queryKey: ['admin', 'video', video.id] });
      client.removeQueries({ queryKey: ['admin', 'review', video.id] });
      void invalidateAdmin(client);
      void client.invalidateQueries({ queryKey: ['library'] });
    },
  });
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden="true" />
        Delete
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setTyped('');
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this video</DialogTitle>
            <DialogDescription>
              This removes the video, every version, its transcript and its source files, for good.
              Screenings that include it will show it as no longer available.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed !== video.title) return;
              remove.mutate();
            }}
          >
            <div>
              <Label htmlFor="delete-confirm">
                Type the title to confirm: <strong className="break-words">{video.title}</strong>
              </Label>
              <Input
                id="delete-confirm"
                autoComplete="off"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </div>
            {remove.error ? (
              <p role="alert" className="text-sm text-danger">
                {remove.error instanceof ApiError ? remove.error.message : 'Try again.'}
              </p>
            ) : null}
            <DialogFooter>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="danger"
                loading={remove.isPending}
                disabled={typed !== video.title}
              >
                Delete video
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Skeletons() {
  return (
    <div role="status" className="grid gap-6">
      <span className="sr-only">Loading video</span>
      <Skeleton className="h-10 w-2/3" />
      <Skeleton className="h-64 w-full rounded-3xl" />
      <Skeleton className="h-48 w-full rounded-3xl" />
    </div>
  );
}

/** One video: details, versions, a replacement upload, source files, archive and delete. */
export default function VideoEditPage() {
  const { id = '' } = useParams();
  const query = useAdminVideo(id);

  if (query.isPending) return <Skeletons />;
  if (query.isError || !query.data) {
    const missing = query.error instanceof ApiError && query.error.status === 404;
    return (
      <EmptyState
        icon={missing ? Film : TriangleAlert}
        title={missing ? 'Video not found' : 'The video could not be loaded'}
        description={
          missing
            ? 'It may have been deleted. Open the video list to find another.'
            : 'Check your connection, then try again.'
        }
        action={
          missing ? (
            <Button asChild>
              <Link to="/admin/videos">Back to videos</Link>
            </Button>
          ) : (
            <Button onClick={() => void query.refetch()}>Try again</Button>
          )
        }
      />
    );
  }
  const detail = query.data;
  const { video } = detail;
  const state = videoStateOf(video);

  return (
    <div className="grid gap-8">
      <header className="grid gap-4">
        <Link
          to="/admin/videos"
          className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          All videos
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <StateBadge state={state} />
          <SectionCapsule
            section={
              video.status === 'published' || video.status === 'archived' ? video.section : null
            }
          />
        </div>
        <h1 className="text-3xl leading-tight break-words sm:text-4xl">{video.title}</h1>
        <p className="text-sm text-muted-foreground" data-testid="video-engagement">
          {detail.engagement.views} {detail.engagement.views === 1 ? 'view' : 'views'} ·{' '}
          {detail.engagement.plays} {detail.engagement.plays === 1 ? 'play' : 'plays'} · in{' '}
          {detail.engagement.shares} {detail.engagement.shares === 1 ? 'screening' : 'screenings'}
        </p>
        <div className="flex flex-wrap gap-3">
          {video.status === 'published' ? (
            <Button asChild variant="secondary">
              <Link to={`/videos/${video.id}`}>
                <ExternalLink aria-hidden="true" />
                View in the library
              </Link>
            </Button>
          ) : null}
          <ArchiveButton video={video} />
          <DeleteButton video={video} />
        </div>
      </header>

      {state !== 'published' && state !== 'archived' ? (
        <ProcessingStatus videoId={video.id} />
      ) : null}

      <Section
        id="details-title"
        title="Details"
        description="What members see in the library and search."
      >
        <DetailsForm detail={detail} />
      </Section>

      <Section
        id="rights-title"
        title="Sharing rights"
        description="What this story may be shared under. Only what you record here counts."
      >
        <RightsEditor videoId={video.id} versions={detail.versions} />
      </Section>

      <Section
        id="versions-title"
        title="Versions"
        description="The published version stays live until you publish a newer one."
      >
        <VersionHistory
          videoId={video.id}
          versions={detail.versions}
          publishedVersionId={video.publishedVersionId}
        />
      </Section>

      <Section
        id="replace-title"
        title="Replace video"
        description="Upload a new cut. It is processed and reviewed as a new version; the live one keeps playing until you publish it."
      >
        <Uploader kind="final" videoId={video.id} />
      </Section>

      <Section
        id="sources-title"
        title="Source files"
        description="Raw footage and project files. Only admins can see them."
      >
        <SourceFiles videoId={video.id} sources={detail.sources} />
      </Section>
    </div>
  );
}
