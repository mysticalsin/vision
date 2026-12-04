import { CircleCheck, Ear, EyeOff, Maximize2, MonitorPlay } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Detection } from '@/lib/admin';
import { formatDuration } from '@/lib/format';

const SOURCE = {
  speech: { label: 'Speech', Icon: Ear },
  screen: { label: 'Screen', Icon: MonitorPlay },
} as const;

export interface EvidenceCardProps {
  detection: Detection;
  /** Move the player to this time. */
  onSeek: (ms: number) => void;
  onConfirm: (detection: Detection) => void;
  onDismiss: (detection: Detection) => void;
  /** The version is live: its review can no longer change. */
  locked: boolean;
}

/** One possible customer mention with its evidence: the frame, where it came from, when, and what it matched. */
export function EvidenceCard({
  detection: d,
  onSeek,
  onConfirm,
  onDismiss,
  locked,
}: EvidenceCardProps) {
  const [enlarged, setEnlarged] = useState(false);
  const { label, Icon } = SOURCE[d.source];
  const time = d.startMs === null ? null : formatDuration(d.startMs / 1000);
  const confidence = d.confidence === null ? null : `${Math.round(d.confidence * 100)}%`;

  return (
    <li
      className="grid gap-4 rounded-2xl border border-border bg-card p-4 data-[status=pending]:border-warning-text/60"
      data-status={d.status}
      data-testid="detection"
    >
      <div className="flex gap-4">
        {d.frameUrl ? (
          <button
            type="button"
            onClick={() => setEnlarged(true)}
            className="group relative aspect-video w-36 shrink-0 self-start overflow-hidden rounded-xl bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:w-44"
            aria-label={`Enlarge the frame where "${d.text}" was detected`}
          >
            {/* Eager. A lazy thumbnail inside this button stays at naturalWidth 0 in WebKit after the JPEG has already arrived. */}
            <img
              src={d.frameUrl}
              alt={`Video frame${time ? ` at ${time}` : ''} where "${d.text}" was detected`}
              className="size-full object-cover"
            />
            <span className="absolute right-1.5 bottom-1.5 grid size-7 place-items-center rounded-full bg-black/75 text-white">
              <Maximize2 className="size-3.5" aria-hidden="true" />
            </span>
          </button>
        ) : (
          <div className="grid aspect-video w-36 shrink-0 place-items-center self-start rounded-xl bg-muted text-muted-foreground sm:w-44">
            <span className="grid justify-items-center gap-1 text-xs">
              <Icon className="size-5" aria-hidden="true" />
              {d.source === 'screen' ? 'No frame: shown on screen' : 'No frame: heard in speech'}
            </span>
          </div>
        )}

        <div className="grid min-w-0 flex-1 content-start gap-2">
          <p className="text-lg font-bold break-words text-heading">
            <span className="sr-only">Detected text: </span>“{d.text}”
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="purple">
              <Icon aria-hidden="true" />
              {label}
            </Badge>
            {time ? (
              <button
                type="button"
                onClick={() => d.startMs !== null && onSeek(d.startMs)}
                className="inline-flex items-center rounded-full border border-input px-3 py-1 text-xs font-medium text-link tabular-nums hover:border-primary hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                aria-label={`Play from ${time}`}
              >
                {time}
              </button>
            ) : null}
            {confidence ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                Confidence {confidence}
              </span>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">
            {d.matchedCustomerName ? (
              <>
                Matches known customer{' '}
                <strong className="text-foreground">{d.matchedCustomerName}</strong>
              </>
            ) : (
              'Not a known customer yet'
            )}
          </p>
        </div>
      </div>

      {d.status === 'pending' ? (
        locked ? null : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onConfirm(d)}>
              <CircleCheck aria-hidden="true" />
              Confirm customer
              <span className="sr-only">: {d.text}</span>
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onDismiss(d)}>
              <EyeOff aria-hidden="true" />
              Dismiss
              <span className="sr-only">: {d.text}</span>
            </Button>
          </div>
        )
      ) : (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          {d.status === 'confirmed' ? (
            <Badge tone="warning">
              <CircleCheck aria-hidden="true" />
              Confirmed
            </Badge>
          ) : (
            <Badge tone="neutral">
              <EyeOff aria-hidden="true" />
              Dismissed
            </Badge>
          )}
          <span className="text-muted-foreground">
            {d.status === 'confirmed'
              ? `Customer: ${d.matchedCustomerName ?? 'unknown'}`
              : d.resolutionNote
                ? `Reason: ${d.resolutionNote}`
                : null}
          </span>
        </p>
      )}

      {d.frameUrl ? (
        <Dialog open={enlarged} onOpenChange={setEnlarged}>
          <DialogContent className="max-w-4xl">
            <DialogHeader>
              <DialogTitle>Where “{d.text}” appears</DialogTitle>
              <DialogDescription>
                {label}
                {time ? ` at ${time}` : ''}
              </DialogDescription>
            </DialogHeader>
            <img
              src={d.frameUrl}
              alt={`Enlarged video frame${time ? ` at ${time}` : ''} where "${d.text}" was detected`}
              className="w-full rounded-xl"
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </li>
  );
}
