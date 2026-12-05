import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { chapterAt } from '@/components/player/Chapters';
import { formatClock } from '@/components/player/time';
import {
  VisionPlayer,
  type GrantSource,
  type PlayerEvent,
  type PlayerHandle,
} from '@/components/player/VisionPlayer';
import { ConsentChoice } from '@/components/viewer/ConsentChoice';
import { ProblemRoom, type ProblemRoomPayload } from '@/components/viewer/ProblemRoom';
import { Playlist } from '@/components/viewer/Playlist';
import { QuestionsPanel } from '@/components/viewer/QuestionsPanel';
import { SenderCard } from '@/components/viewer/SenderCard';
import { UP_NEXT_SECONDS, UpNext } from '@/components/viewer/UpNext';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDuration } from '@/lib/format';
import {
  analyticsOn,
  firstAvailable,
  nextAvailable,
  resumeId,
  sendViewerEvent,
  useWatched,
  viewerBase,
  type Reel,
  type ReelItem,
} from '@/lib/viewer';
import { clearViewerStorage, setViewerPersistence } from '@/lib/viewer-storage';

export interface ScreeningRoomProps {
  token: string;
  reel: Reel;
  /** A request found the screening ended (410). */
  onGone: () => void;
  /** A request found no session for it (401). */
  onSessionLost: () => void;
}

function Chapters({
  item,
  positionMs,
  onSeek,
}: {
  item: ReelItem;
  positionMs: number;
  onSeek: (ms: number) => void;
}) {
  if (item.chapters.length === 0) return null;
  const current = chapterAt(item.chapters, positionMs);
  return (
    <section aria-labelledby="chapters-title" className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <h2 id="chapters-title" className="text-lg font-medium text-white">
        Chapters
      </h2>
      <ol className="grid max-h-72 gap-1 overflow-y-auto overscroll-contain">
        {item.chapters.map((chapter) => {
          const active = chapter === current;
          return (
            <li key={chapter.startMs}>
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => onSeek(chapter.startMs)}
                className={cn(
                  'flex w-full items-baseline gap-4 rounded-xl px-3 py-2.5 text-left text-sm transition-colors duration-150 ease-out hover:bg-white/10 motion-reduce:transition-none',
                  active ? 'bg-white/10 text-white' : 'text-white/80',
                )}
              >
                <span className="w-12 shrink-0 font-medium tabular-nums text-yellow">
                  {formatClock(chapter.startMs / 1000)}
                </span>
                <span className="min-w-0 flex-1 font-medium">{chapter.title}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The player and everything that belongs to the video playing in it. Mount with a new `key` per video. */
function Stage({
  token,
  item,
  position,
  total,
  watermarkText,
  autoPlay,
  onEvent,
  onGrantError,
  overlay,
}: {
  token: string;
  item: ReelItem;
  position: number;
  total: number;
  watermarkText: string | undefined;
  autoPlay: boolean;
  onEvent: (event: PlayerEvent, videoId: string) => void;
  onGrantError: (error: unknown) => void;
  overlay: ReactNode;
}) {
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [positionMs, setPositionMs] = useState(0);
  // The player is the same one for every video (so fullscreen survives a change): the playhead starts again.
  useEffect(() => setPositionMs(0), [item.videoId]);

  const source = useMemo<GrantSource>(
    () => ({
      getGrant: async (options) => {
        try {
          return await api(
            `${viewerBase(token)}/videos/${encodeURIComponent(item.videoId)}/playback-grant`,
            { method: 'POST', body: options?.native ? { native: true } : {} },
          );
        } catch (err) {
          onGrantError(err);
          throw err;
        }
      },
    }),
    // `onGrantError` only reads refs and stable setters: a new one must not restart playback.
    [token, item.videoId],
  );

  const seek = useCallback((ms: number) => {
    player.current?.seek(ms, { play: true });
    stage.current?.scrollIntoView({
      block: 'nearest',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }, []);

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-6">
      <div ref={stage} className="relative">
        <VisionPlayer
          ref={player}
          source={source}
          sourceKey={item.videoId}
          autoPlay={autoPlay}
          overlay={overlay}
          chapters={item.chapters}
          title={item.title}
          onTime={setPositionMs}
          onEvent={onEvent}
          className="shadow-pop ring-1 ring-white/10"
          {...(item.posterUrl ? { poster: item.posterUrl } : {})}
          {...(watermarkText ? { watermarkText } : {})}
        />
      </div>
      <header className="grid gap-2">
        <h1
          tabIndex={-1}
          className="text-balance text-3xl font-bold tracking-tight text-white outline-none sm:text-4xl"
        >
          {item.title}
        </h1>
        {item.illustrative ? (
          <p className="justify-self-start rounded-full border border-yellow/50 px-3 py-1 text-xs font-medium text-yellow">
            Illustration: not evidence from a named client
          </p>
        ) : null}
        <p className="text-sm tabular-nums text-white/75">
          {total > 1 ? `Video ${position} of ${total}` : null}
          {total > 1 && item.durationMs !== null ? ' · ' : null}
          {item.durationMs !== null ? formatDuration(item.durationMs / 1000) : null}
        </p>
      </header>
      <Chapters item={item} positionMs={positionMs} onSeek={seek} />
    </div>
  );
}

/** The room: the player, the playlist, who shared it. Reports what is watched; follows the playlist to its end. */
export function ScreeningRoom({ token, reel, onGone, onSessionLost }: ScreeningRoomProps) {
  const { items } = reel;
  const [currentId, setCurrentId] = useState<string | null>(
    () => firstAvailable(items)?.videoId ?? null,
  );
  const [seen, setSeen] = useState(items);
  const [notice, setNotice] = useState('');
  const [upNext, setUpNext] = useState<ReelItem | null>(null);
  const { watched, record, forget } = useWatched();
  const room = useRef<HTMLDivElement>(null);
  // The video picked by the viewer or by Up next starts playing by itself; the first one waits for a press.
  const [autoplayId, setAutoplayId] = useState<string | null>(null);

  // The reel can drop the story on screen. Keep it when it can still be played. Otherwise show the
  // next story, or the first one remaining, and the empty state only when nothing can be played.
  const playingId = items === seen ? currentId : resumeId(seen, items, currentId);
  if (items !== seen) {
    const dropped = currentId !== null && playingId !== currentId;
    const from = seen.find((item) => item.videoId === currentId);
    const to =
      playingId === null
        ? undefined
        : items.find((item) => item.videoId === playingId && item.available);
    setSeen(items);
    if (playingId !== currentId) setCurrentId(playingId);
    if (dropped) {
      setUpNext(null);
      setNotice(
        to
          ? `${from?.title ?? 'This video'} is no longer available. Now showing ${to.title}.`
          : `These videos are no longer available. Ask ${reel.sender.name} for an updated screening.`,
      );
    }
  }
  const current = items.find((i) => i.videoId === playingId && i.available);
  const playable = items.filter((item) => item.available);
  const position = current ? playable.findIndex((item) => item.videoId === current.videoId) + 1 : 0;
  // Counted among the videos that can be played, which is what the viewer sees numbered in "Video 2 of 3".
  const total = playable.length;

  // A dead or unauthenticated answer from anywhere sends the viewer to the right page.
  const lost = useCallback(
    (status: number) => {
      if (status === 410) onGone();
      else if (status === 401) onSessionLost();
    },
    [onGone, onSessionLost],
  );
  // Optional analytics leave the browser only when allowed (the server drops them otherwise anyway).
  const publicLink = reel.access === 'public';
  const reporting = !publicLink && analyticsOn(reel.consent);
  const choice = reel.consent?.analytics;
  // Before paint, so a refusal does not leave the playlist mark up for a frame.
  useLayoutEffect(() => {
    if (choice === false) forget();
  }, [choice, forget]);
  useEffect(() => {
    setViewerPersistence(choice === true);
    if (choice === false) clearViewerStorage();
  }, [choice]);
  const queryClient = useQueryClient();
  const problem = useQuery({
    queryKey: ['problem-room', token],
    queryFn: () => api<ProblemRoomPayload>(`${viewerBase(token)}/room`),
    enabled: !publicLink,
  });
  useEffect(() => {
    if (problem.error instanceof ApiError) lost(problem.error.status);
  }, [problem.error, lost]);
  // One calculator open while analytics are allowed. A room read is not an open, and a
  // repeat render does not send it again. A failed send is ignored so the calculator stays up.
  const calculatorOpen = useRef<string | null>(null);
  useEffect(() => {
    if (!reporting) {
      calculatorOpen.current = null;
      return;
    }
    if (problem.data?.available !== true || calculatorOpen.current === token) return;
    calculatorOpen.current = token;
    void api(`${viewerBase(token)}/room/open`, { method: 'POST' }).catch(() => undefined);
  }, [reporting, problem.data, token]);
  const refreshProblem = () => {
    void queryClient.invalidateQueries({ queryKey: ['problem-room', token] });
  };
  const saveAssumption = useMutation({
    mutationFn: (input: { assumptionId: string; value: number; unit: string }) =>
      api(`${viewerBase(token)}/room/assumptions`, { method: 'POST', body: input }),
    onSuccess: refreshProblem,
  });
  const saveBrief = useMutation({
    mutationFn: (body: string) =>
      api(`${viewerBase(token)}/room/brief`, { method: 'POST', body: { body } }),
    onSuccess: refreshProblem,
  });
  const saveError =
    (saveAssumption.error instanceof ApiError ? saveAssumption.error.message : null) ??
    (saveBrief.error instanceof ApiError ? saveBrief.error.message : null);
  const report = useCallback(
    (videoId: string, event: Parameters<typeof sendViewerEvent>[2]) => {
      if (!reporting) return;
      void sendViewerEvent(token, videoId, event).then(lost);
    },
    [token, lost, reporting],
  );

  // One "open" per page load for the first video and one per video picked afterwards.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!reporting || !current || opened.current === current.videoId) return;
    opened.current = current.videoId;
    report(current.videoId, { type: 'open', positionMs: 0, watchedDeltaMs: 0 });
  }, [current, report, reporting]);

  const select = useCallback((videoId: string) => {
    setAutoplayId(videoId);
    setUpNext(null);
    setCurrentId(videoId);
  }, []);

  // The video named by the player: a report made while swapping videos still belongs to the one that was playing.
  const onEvent = useCallback(
    (event: PlayerEvent, videoId: string) => {
      const item = items.find((i) => i.videoId === videoId);
      if (!item) return;
      report(videoId, event);
      record(videoId, event.positionMs, item.durationMs, event.type === 'complete');
      if (event.type === 'complete') setUpNext(nextAvailable(items, videoId) ?? null);
    },
    [items, record, report],
  );

  const grantError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError) lost(err.status);
    },
    [lost],
  );

  // The story that was playing has gone. Move focus to the new heading unless the viewer is typing,
  // and let the live region say what changed. A field that is still there keeps the caret.
  useEffect(() => {
    if (notice === '') return;
    const active = document.activeElement;
    if (
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLElement && active.isContentEditable)
    ) {
      return;
    }
    const heading = room.current?.querySelector('h1');
    if (heading instanceof HTMLElement) heading.focus();
  }, [notice]);

  return (
    <ViewerShell
      privacyHref={`/s/${token}/privacy`}
      headerEnd={
        <p className="flex min-w-0 max-w-full items-center gap-2 text-sm text-white/75">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-yellow" />
          <span className="truncate">
            {publicLink || reel.viewerEmail === null
              ? 'Public link'
              : `Watching as ${reel.viewerEmail}`}
          </span>
        </p>
      }
    >
      <p role="status" aria-live="polite" className="sr-only">
        {notice}
      </p>
      <div
        ref={room}
        className="mx-auto grid w-full max-w-[1600px] flex-1 grid-cols-[minmax(0,1fr)] content-start gap-10 px-4 pb-12 sm:px-8 lg:grid-cols-[minmax(0,1200px)_minmax(19rem,23rem)] lg:justify-center lg:gap-10 xl:px-12"
      >
        {problem.data?.available ? (
          <div className="order-1 lg:col-span-2">
            <ProblemRoom
              room={problem.data}
              onSaveAssumption={(input) => saveAssumption.mutate(input)}
              onSaveBrief={(body) => saveBrief.mutate(body)}
              saveError={saveError}
            />
          </div>
        ) : null}

        <aside
          aria-label="Playlist, sender and questions"
          className="order-3 grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-6 lg:col-start-2 lg:row-start-2"
        >
          {reel.consent && !publicLink ? (
            <ConsentChoice token={token} consent={reel.consent} senderName={reel.sender.name} />
          ) : null}
          {total > 1 ? (
            <Playlist
              title={reel.title}
              items={items}
              currentId={current?.videoId ?? null}
              watched={watched}
              onSelect={select}
            />
          ) : null}
          <SenderCard
            sender={reel.sender}
            title={reel.title}
            message={reel.message}
            expiresAt={reel.expiresAt}
          />
          {publicLink ? null : <QuestionsPanel token={token} current={current} />}
        </aside>

        <div className="order-2 lg:col-start-1 lg:row-start-2">
          {current ? (
            <Stage
              token={token}
              item={current}
              position={position}
              total={total}
              watermarkText={
                reel.watermark
                  ? publicLink
                    ? 'Public link'
                    : (reel.viewerEmail ?? undefined)
                  : undefined
              }
              autoPlay={autoplayId === current.videoId}
              onEvent={onEvent}
              onGrantError={grantError}
              overlay={
                <>
                  {/* Always present and empty until needed, so a screen reader hears the change once. Inside the
                    player, which is all that is on screen (and in the accessibility tree) in fullscreen. */}
                  <p role="status" aria-live="polite" className="sr-only">
                    {upNext
                      ? `Up next: ${upNext.title}. It plays in ${UP_NEXT_SECONDS} seconds. Cancel is focused.`
                      : ''}
                  </p>
                  {upNext ? (
                    <UpNext
                      key={upNext.videoId}
                      next={upNext}
                      onPlay={() => select(upNext.videoId)}
                      onCancel={() => setUpNext(null)}
                    />
                  ) : null}
                </>
              }
            />
          ) : (
            <div className="grid content-start gap-3 rounded-3xl border border-white/10 bg-white/5 p-8">
              <h1 tabIndex={-1} className="text-3xl font-bold text-white outline-none">
                These videos are no longer available
              </h1>
              <p className="text-white/75">Ask {reel.sender.name} for an updated screening.</p>
            </div>
          )}
        </div>
      </div>
    </ViewerShell>
  );
}
