import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Announcements,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronUp, Film, GripVertical, X } from 'lucide-react';
import { useEffect, useRef, type CSSProperties } from 'react';
import { CustomerLine } from '@/components/library/CustomerLine';
import { Poster } from '@/components/library/Poster';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { formatDuration } from '@/lib/format';
import { ApiError } from '@/lib/api';
import { useVideos, type VideoDetail } from '@/lib/library';

export interface VideoListProps {
  ids: readonly string[];
  onReorder: (ids: string[]) => void;
  onRemove: (id: string) => void;
  /** Accessible name of the list. */
  label: string;
  /** What "remove" is called in button labels: "from reel" or "from screening". */
  removeFrom: string;
  /** Tray rows: no poster. */
  compact?: boolean;
  className?: string;
}

type Direction = 'up' | 'down';

/**
 * A reorderable list of videos. Drag a row by its handle (mouse, touch, or keyboard: Space to lift, arrows, Space to
 * drop) or use the move up / move down buttons. Built on @dnd-kit, which sets only style attributes (CSP-safe).
 * A video that cannot be loaded (unpublished, deleted) stays in the list, greyed, so it can be removed.
 */
export function VideoList({
  ids,
  onReorder,
  onRemove,
  label,
  removeFrom,
  compact = false,
  className,
}: VideoListProps) {
  const results = useVideos(ids);
  const videos = new Map<string, VideoDetail | null>(
    ids.map((id, i) => [id, results[i]?.data ?? null]),
  );
  const loading = new Set(ids.filter((_, i) => results[i]?.isPending));
  // Only a 4xx (unpublished, deleted) means "no longer available"; anything else is a failed load worth retrying.
  const failed = new Map(
    ids.flatMap((id, i) => {
      const r = results[i];
      const temporary =
        r?.isError && !r.data && !(r.error instanceof ApiError && r.error.status < 500);
      return temporary && r ? [[id, () => void r.refetch()] as const] : [];
    }),
  );
  const titleOf = (id: string) => videos.get(id)?.title ?? 'Unavailable video';

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const refocus = useRef<{ id: string; direction: Direction } | null>(null);
  useEffect(() => {
    const want = refocus.current;
    if (!want) return;
    refocus.current = null;
    const same = buttons.current.get(`${want.id}:${want.direction}`);
    const other = buttons.current.get(`${want.id}:${want.direction === 'up' ? 'down' : 'up'}`);
    (same && !same.disabled ? same : other)?.focus();
  }, [ids]);

  const move = (id: string, direction: Direction) => {
    const from = ids.indexOf(id);
    const to = direction === 'up' ? from - 1 : from + 1;
    if (from < 0 || to < 0 || to >= ids.length) return;
    refocus.current = { id, direction };
    onReorder(arrayMove([...ids], from, to));
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from >= 0 && to >= 0) onReorder(arrayMove([...ids], from, to));
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(String(active.id))}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `${titleOf(String(active.id))} is over position ${ids.indexOf(String(over.id)) + 1} of ${ids.length}.`
        : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? `${titleOf(String(active.id))} moved to position ${ids.indexOf(String(over.id)) + 1} of ${ids.length}.`
        : `${titleOf(String(active.id))} dropped where it was.`,
    onDragCancel: ({ active }) => `Moving ${titleOf(String(active.id))} cancelled.`,
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            'To reorder, press Space to pick up the video, use the arrow keys to move it and press Space to drop it. Press Escape to cancel.',
        },
      }}
    >
      <SortableContext items={[...ids]} strategy={verticalListSortingStrategy}>
        <ul aria-label={label} className={cn('grid grid-cols-1 gap-2', className)}>
          {ids.map((id, index) => (
            <Row
              key={id}
              id={id}
              video={videos.get(id) ?? null}
              loading={loading.has(id)}
              onRetry={failed.get(id) ?? null}
              first={index === 0}
              last={index === ids.length - 1}
              compact={compact}
              removeFrom={removeFrom}
              onMove={(direction) => move(id, direction)}
              onRemove={() => onRemove(id)}
              register={(key, el) =>
                el ? buttons.current.set(key, el) : buttons.current.delete(key)
              }
            />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function Row({
  id,
  video,
  loading,
  onRetry,
  first,
  last,
  compact,
  removeFrom,
  onMove,
  onRemove,
  register,
}: {
  id: string;
  video: VideoDetail | null;
  loading: boolean;
  /** Set when loading the video failed for a reason other than it being gone: tries again. */
  onRetry: (() => void) | null;
  first: boolean;
  last: boolean;
  compact: boolean;
  removeFrom: string;
  onMove: (direction: Direction) => void;
  onRemove: () => void;
  register: (key: string, el: HTMLButtonElement | null) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });
  const style: CSSProperties = { transform: CSS.Transform.toString(transform), transition };
  const title = video?.title ?? (onRetry ? 'Video' : 'Unavailable video');
  const unavailable = !loading && !video && !onRetry;

  const iconButton =
    'inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-ring';

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-2xl border border-border bg-card p-2 pr-1.5',
        isDragging && 'relative z-10 shadow-pop',
        unavailable && 'bg-muted/50',
      )}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`Drag ${title} to reorder`}
        className={cn(iconButton, 'cursor-grab touch-none active:cursor-grabbing')}
      >
        <GripVertical className="size-4" aria-hidden="true" />
      </button>

      {compact ? null : loading ? (
        <Skeleton className="aspect-video w-24 shrink-0 rounded-lg" />
      ) : (
        <div
          className={cn(
            'w-24 shrink-0 overflow-hidden rounded-lg',
            unavailable && 'opacity-50 grayscale',
          )}
        >
          {video ? (
            <Poster src={video.posterUrl} title={video.title} />
          ) : (
            <div className="grid aspect-video place-items-center bg-muted text-muted-foreground">
              <Film className="size-5" aria-hidden="true" />
            </div>
          )}
        </div>
      )}

      <div className="min-w-0 flex-1 px-1">
        {loading ? (
          <Skeleton className="h-4 w-2/3" />
        ) : (
          <>
            <p
              className={cn(
                'truncate text-sm font-medium',
                unavailable ? 'text-muted-foreground' : 'text-foreground',
              )}
            >
              {title}
            </p>
            <p
              className={cn(
                'text-xs text-muted-foreground',
                (onRetry || unavailable) && 'truncate',
              )}
            >
              {onRetry ? (
                <>
                  Could not load this video.{' '}
                  <button
                    type="button"
                    onClick={onRetry}
                    className="font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    Try again
                  </button>
                </>
              ) : unavailable ? (
                'No longer available. Remove it to continue.'
              ) : (
                <span className="flex min-w-0 items-baseline">
                  {video?.durationMs ? (
                    <span className="shrink-0">{formatDuration(video.durationMs / 1000)}</span>
                  ) : null}
                  {video?.durationMs &&
                  (video.customers.length > 0 || (video.customerOverflow ?? 0) > 0) ? (
                    <span className="shrink-0">&nbsp;·&nbsp;</span>
                  ) : null}
                  {video ? (
                    <CustomerLine video={video} className="text-xs text-muted-foreground" />
                  ) : null}
                </span>
              )}
            </p>
          </>
        )}
      </div>

      <button
        type="button"
        ref={(el) => register(`${id}:up`, el)}
        aria-label={`Move ${title} up`}
        disabled={first}
        onClick={() => onMove('up')}
        className={iconButton}
      >
        <ChevronUp className="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        ref={(el) => register(`${id}:down`, el)}
        aria-label={`Move ${title} down`}
        disabled={last}
        onClick={() => onMove('down')}
        className={iconButton}
      >
        <ChevronDown className="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={`Remove ${title} ${removeFrom}`}
        onClick={onRemove}
        className={iconButton}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </li>
  );
}
