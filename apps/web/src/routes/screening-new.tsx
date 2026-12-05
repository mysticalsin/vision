import { Clapperboard, Plus, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CreatedScreening } from '@/components/share/CreatedScreening';
import {
  describeExpiry,
  ExpiryPicker,
  expiryProblem,
  toExpiryInput,
  type ExpiryChoice,
} from '@/components/share/ExpiryPicker';
import { NamedCustomerAlert } from '@/components/share/NamedCustomerAlert';
import { RecipientInput } from '@/components/share/RecipientInput';
import { VideoList } from '@/components/share/VideoList';
import { VideoPicker } from '@/components/share/VideoPicker';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { useMe } from '@/lib/auth';
import { useVideoList, useVideoTitles } from '@/lib/library';
import { MAX_REEL, reel } from '@/lib/reel';
import {
  MAX_LOCK_DOMAINS,
  namedCustomersOf,
  parseLockDomains,
  RIGHTS_BLOCK_TEXT,
  rightsBlockedOf,
  unavailableVideosOf,
  useCreateShare,
  usePreflight,
  useShareDelivery,
  type CreatedShare,
  type CreateShareInput,
  type NamedCustomerGroup,
} from '@/lib/shares';
import { cn } from '@/lib/cn';

const MESSAGE_MAX = 2000;
const TITLE_MAX = 200;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** `?videos=a,b` when present and valid, else whatever is in the reel. */
function initialVideos(param: string | null): string[] {
  const fromUrl = [...new Set((param ?? '').split(',').filter((id) => ULID.test(id)))].slice(
    0,
    MAX_REEL,
  );
  return fromUrl.length > 0 ? fromUrl : [...reel.get()];
}

function Step({
  n,
  title,
  hint,
  children,
}: {
  n: number;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 rounded-3xl border border-border bg-card p-5 shadow-card sm:p-7"
    >
      <div className="mb-5 flex items-start gap-4">
        <span
          aria-hidden="true"
          className="grid h-9 w-14 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold text-accent-foreground tabular-nums"
        >
          {n}
        </span>
        <div className="min-w-0">
          <h2 id={id} className="text-xl font-medium leading-9 text-heading">
            {title}
          </h2>
          {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
        </div>
      </div>
      {children}
    </section>
  );
}

export default function NewScreeningPage() {
  const [params] = useSearchParams();
  const [ids, setIds] = useState<string[]>(() => initialVideos(params.get('videos')));
  const [pickerOpen, setPickerOpen] = useState(ids.length === 0);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [title, setTitle] = useState('');
  const [expiry, setExpiry] = useState<ExpiryChoice>({ kind: 'days', days: 7 });
  const [watermark, setWatermark] = useState(true);
  const [access, setAccess] = useState<'email' | 'public'>('email');
  const [lockText, setLockText] = useState('');
  const [named, setNamed] = useState<NamedCustomerGroup[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedShare | null>(null);

  const create = useCreateShare();
  // isPending flips on the next render, so a second submit in this turn would create another screening.
  const creating = useRef(false);
  const me = useMe();
  const canUpload = me.data?.sections?.includes('platform.admin') === true;
  const videos = useVideoTitles(ids);
  const catalogue = useVideoList({ limit: 1 });
  const libraryEmpty = catalogue.isSuccess && (catalogue.data?.items.length ?? 0) === 0;
  const delivery = useShareDelivery();
  const mailer = delivery.data?.mailer;
  const preflight = usePreflight(ids);
  const verdicts = preflight.data?.verdicts ?? [];
  const rightsBlocked = verdicts.filter((v) => v.block !== null);
  const flagged = verdicts.filter((v) => v.block !== null || v.illustrative || v.caveats);
  const lock = parseLockDomains(lockText);
  const publicLink = access === 'public';
  const lockId = useId();
  const lockHelp = useId();
  const messageId = useId();
  const titleId = useId();
  const watermarkId = useId();
  const watermarkHelp = useId();
  const dateProblem = expiryProblem(expiry);
  const expiryText = describeExpiry(expiry);

  if (created) return <CreatedScreening result={created} />;

  const blocker =
    ids.length === 0
      ? 'Add at least one video.'
      : videos.unavailable.length > 0
        ? 'Remove the unavailable videos to continue.'
        : videos.failed.length > 0
          ? 'Some videos could not be loaded. Try again to continue.'
          : rightsBlocked.length > 0
            ? 'Remove the videos whose sharing rights do not allow a new link.'
            : !publicLink && (lock.invalid.length > 0 || lock.domains.length > MAX_LOCK_DOMAINS)
              ? 'Fix the organisation domains to continue.'
              : dateProblem
                ? 'Choose a valid expiry date.'
                : null;

  const submit = (acknowledged: boolean) => {
    const expiryInput = toExpiryInput(expiry);
    if (!expiryInput || blocker || creating.current || create.isPending) return;
    creating.current = true;
    const input: CreateShareInput = {
      videoIds: ids,
      recipients,
      expiry: expiryInput,
      watermark,
      access,
      ...(message.trim() ? { message: message.trim() } : {}),
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(acknowledged ? { acknowledgeNamedCustomers: true as const } : {}),
      ...(!publicLink && lock.domains.length > 0 ? { domainLock: lock.domains } : {}),
    };
    setProblem(null);
    create.mutate(input, {
      onSuccess: (result) => {
        reel.clear();
        setNamed(null);
        setCreated(result);
      },
      onError: (error) => {
        const groups = namedCustomersOf(error);
        if (groups && groups.length > 0 && !acknowledged) {
          setNamed(groups);
          return;
        }
        setNamed(null);
        const gone = unavailableVideosOf(error);
        const refused = rightsBlockedOf(error);
        void preflight.refetch();
        setProblem(
          gone && gone.length > 0
            ? `These videos are not published any more: ${gone.map(videos.titleOf).join(', ')}. Remove them and try again.`
            : refused && refused.length > 0
              ? `Their sharing rights do not allow a new link: ${refused
                  .map(
                    (r) =>
                      `${videos.titleOf(r.videoId)} (${RIGHTS_BLOCK_TEXT[r.reason].toLowerCase()})`,
                  )
                  .join(', ')}.`
              : error.message,
        );
      },
      onSettled: () => {
        creating.current = false;
      },
    });
  };

  return (
    <>
      <PageHeader
        title="New screening"
        description="Pick the videos, say who may watch and for how long. Vision gives you one link."
      />

      <form
        // A screening is created, and external people emailed, only by the button: Enter in a field must never
        // submit (it confirms a chip, or does nothing). Enter in the message box still starts a new line.
        onKeyDown={(e: KeyboardEvent<HTMLFormElement>) => {
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
        noValidate
        className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]"
      >
        <div className="grid min-w-0 grid-cols-1 gap-6">
          <Step
            n={1}
            title="Videos"
            hint="Viewers watch them in this order. Drag to reorder, or use the arrows."
          >
            <div className="grid grid-cols-1 gap-4">
              {ids.length > 0 ? (
                <VideoList
                  ids={ids}
                  label="Videos in screening"
                  removeFrom="from screening"
                  onReorder={setIds}
                  onRemove={(id) => setIds((current) => current.filter((x) => x !== id))}
                />
              ) : libraryEmpty ? (
                <EmptyState
                  icon={Clapperboard}
                  title="No videos yet"
                  description={
                    canUpload
                      ? 'Upload a final-cut video, review what Vision detected, then publish it to the library.'
                      : 'Videos appear here once an admin has published them.'
                  }
                  action={
                    canUpload ? (
                      <Button asChild>
                        <Link to="/admin/upload">Upload a video</Link>
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
                  Add a video from the library below.
                </p>
              )}
              {flagged.length > 0 ? (
                <ul aria-label="Sharing rights" className="grid gap-2">
                  {flagged.map((v) => (
                    <li
                      key={v.videoId}
                      className={cn(
                        'rounded-2xl px-4 py-3 text-sm',
                        v.block
                          ? 'bg-danger-soft text-danger'
                          : 'bg-warning-soft text-warning-text',
                      )}
                    >
                      <span className="font-medium">{videos.titleOf(v.videoId)}: </span>
                      {v.block
                        ? `${RIGHTS_BLOCK_TEXT[v.block]}. Remove it to continue.`
                        : v.illustrative
                          ? 'Shown to viewers as an illustration, not as evidence from a named client.'
                          : null}
                      {v.caveats ? <span className="block">Caveats: {v.caveats}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {libraryEmpty ? null : pickerOpen ? (
                <VideoPicker
                  selected={ids}
                  onAdd={(id) =>
                    setIds((current) => (current.includes(id) ? current : [...current, id]))
                  }
                />
              ) : (
                <div>
                  <Button variant="secondary" size="sm" onClick={() => setPickerOpen(true)}>
                    <Plus aria-hidden="true" />
                    Add videos from the library
                  </Button>
                </div>
              )}
            </div>
          </Step>

          <Step
            n={2}
            title="Who can watch"
            hint={
              publicLink
                ? 'Anyone with the link can watch. No email and no code.'
                : mailer === 'disabled'
                  ? 'Email is off, so copy the link and send it yourself. Each person confirms their address with a code. Leave the list empty to share the link only.'
                  : mailer
                    ? 'Each person gets the link by email and confirms their address with a code. Leave it empty to send the link yourself.'
                    : 'Each person confirms their address with a code. Leave the list empty to share the link yourself.'
            }
          >
            <div className="grid gap-5">
              <fieldset className="grid gap-3">
                <legend className="sr-only">Who can watch</legend>
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="radio"
                    name="share-access"
                    className="mt-1"
                    checked={access === 'email'}
                    onChange={() => setAccess('email')}
                  />
                  <span>
                    <span className="font-medium text-foreground">Email required</span>
                    <span className="mt-0.5 block text-muted-foreground">
                      Each person confirms an address before the video plays.
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="radio"
                    name="share-access"
                    className="mt-1"
                    checked={access === 'public'}
                    onChange={() => setAccess('public')}
                  />
                  <span>
                    <span className="font-medium text-foreground">Fully public</span>
                    <span className="mt-0.5 block text-muted-foreground">
                      Anyone with the link can watch. No email.
                    </span>
                  </span>
                </label>
              </fieldset>
              <RecipientInput value={recipients} onChange={setRecipients} />
              <div>
                <label htmlFor={lockId} className="mb-2 block text-sm font-medium">
                  Limit to organisations (optional)
                </label>
                <Input
                  id={lockId}
                  value={lockText}
                  placeholder="client.com, client.fr"
                  aria-describedby={lockHelp}
                  aria-invalid={!publicLink && lock.invalid.length > 0 ? true : undefined}
                  disabled={publicLink}
                  onChange={(e) => setLockText(e.target.value)}
                />
                <p id={lockHelp} className="mt-1.5 text-sm text-muted-foreground">
                  {publicLink
                    ? 'A fully public link is not limited to organisations.'
                    : lock.invalid.length > 0
                      ? `Use exact domains (no * or @): ${lock.invalid.join(', ')}`
                      : lock.domains.length > MAX_LOCK_DOMAINS
                        ? `At most ${MAX_LOCK_DOMAINS} domains.`
                        : 'For confidential screenings. Only addresses at these exact domains, and the people you invite above, can open the link. Leave empty for anyone you send the link to. They still confirm an email.'}
                </p>
              </div>
            </div>
          </Step>

          <Step
            n={3}
            title="Message"
            hint={
              mailer === 'disabled'
                ? 'Both are optional. Email is off, so the message stays on the screening for you to pass on with the link.'
                : mailer
                  ? 'Both are optional. The message goes in the invitation email.'
                  : 'Both are optional.'
            }
          >
            <div className="grid gap-5">
              <div>
                <label htmlFor={titleId} className="mb-2 block text-sm font-medium">
                  Title (optional)
                </label>
                <Input
                  id={titleId}
                  value={title}
                  maxLength={TITLE_MAX}
                  placeholder="Shown to viewers. Defaults to the first video's title."
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor={messageId} className="mb-2 block text-sm font-medium">
                  Message (optional)
                </label>
                <textarea
                  id={messageId}
                  value={message}
                  maxLength={MESSAGE_MAX}
                  rows={4}
                  placeholder="A few words for the people you are inviting."
                  onChange={(e) => setMessage(e.target.value)}
                  className="w-full resize-y rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground transition-[border-color] duration-150 placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                />
                <p
                  className={cn(
                    'mt-1.5 text-right text-xs tabular-nums text-muted-foreground',
                    message.length >= MESSAGE_MAX - 100 && 'text-warning-text',
                  )}
                >
                  {message.length} / {MESSAGE_MAX}
                </p>
              </div>
            </div>
          </Step>

          <Step
            n={4}
            title="Expiry"
            hint="After this the link stops working. You can extend it later."
          >
            <ExpiryPicker value={expiry} onChange={setExpiry} />
          </Step>

          <Step n={5} title="Watermark">
            <div className="flex items-start gap-4">
              <Switch
                id={watermarkId}
                checked={watermark}
                onCheckedChange={setWatermark}
                aria-label="Watermark"
                aria-describedby={watermarkHelp}
                className="mt-0.5"
              />
              <div>
                <p className="text-base font-medium">{watermark ? 'On' : 'Off'}</p>
                <p id={watermarkHelp} className="mt-1 max-w-xl text-sm text-muted-foreground">
                  {publicLink
                    ? 'Shows “Public link” faintly over the video. A public viewer has no email address to show.'
                    : 'Shows each viewer’s email address faintly over the video. It discourages recording and shows where a leaked copy came from.'}
                </p>
              </div>
            </div>
          </Step>
        </div>

        <aside
          aria-label="Summary"
          className="relative overflow-hidden rounded-3xl bg-(image:--gradient-impact) p-6 text-white shadow-pop lg:sticky lg:top-24"
        >
          <h2 className="scroll-mb-32 text-xl font-medium text-white">Summary</h2>
          <dl className="mt-5 grid gap-4 text-sm">
            <SummaryRow label="Videos">{ids.length}</SummaryRow>
            <SummaryRow label="Recipients">
              {recipients.length > 0 ? recipients.length : 'None. You send the link.'}
            </SummaryRow>
            <SummaryRow label="Expiry">{expiryText}</SummaryRow>
            <SummaryRow label="Watermark">{watermark ? 'On' : 'Off'}</SummaryRow>
            <SummaryRow label="Access">
              {publicLink
                ? 'Fully public. No email.'
                : lock.domains.length > 0
                  ? `${lock.domains.length} organisation${lock.domains.length === 1 ? '' : 's'} + invited`
                  : 'Email required'}
            </SummaryRow>
          </dl>

          {problem ? (
            <p role="alert" className="mt-5 flex gap-2 rounded-2xl bg-white/10 p-3 text-sm">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-yellow" aria-hidden="true" />
              {problem}
            </p>
          ) : null}
          {blocker ? <p className="mt-5 text-sm text-white/80">{blocker}</p> : null}
          {videos.failed.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={videos.retry}
              className="mt-2 text-white hover:bg-white/10 hover:text-white"
            >
              Try again
            </Button>
          ) : null}

          <Button
            type="submit"
            size="lg"
            loading={create.isPending && !named}
            disabled={blocker !== null}
            className="mt-6 w-full bg-yellow text-ink hover:bg-yellow hover:brightness-95 focus-visible:outline-white"
          >
            <ShieldCheck aria-hidden="true" />
            Create screening
          </Button>
        </aside>
      </form>

      <NamedCustomerAlert
        open={named !== null}
        groups={named ?? []}
        titleOf={videos.titleOf}
        pending={create.isPending}
        onConfirm={() => submit(true)}
        onCancel={() => setNamed(null)}
      />
    </>
  );
}

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-white/15 pb-3 last:border-0 last:pb-0">
      <dt className="text-white/75">{label}</dt>
      <dd className="text-right text-base font-medium tabular-nums">{children}</dd>
    </div>
  );
}
