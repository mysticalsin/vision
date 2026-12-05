import {
  CalendarClock,
  CalendarDays,
  Infinity as InfinityIcon,
  Ban,
  ChevronDown,
  Globe,
  Lock,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { formatDate } from '@/lib/format';
import {
  endOfDay,
  extendOptions,
  isDateWithin,
  resolvedExpiryText,
  useExtendShare,
  useRevokeShare,
  useSetShareAccess,
  type ExpiryInput,
} from '@/lib/shares';

const message = (error: unknown) => (error instanceof Error ? error.message : 'Try again.');

/** The calendar day in the same words as the date error (`26 Dec 2026`). */
function dayLabel(day: string): string {
  return formatDate(endOfDay(day) ?? 0);
}

/**
 * Day-end hint for extending a screening. The first allowed day is the day after the current expiry
 * when that is later than tomorrow, so the sentence names that day instead of saying tomorrow.
 */
function extendDateHint(min: string, max: string, value: string): string {
  const at = endOfDay(value);
  const chosen = at !== null && isDateWithin(value, min, max) ? formatDate(at) : null;
  const end = chosen
    ? `The link works until the end of ${chosen}.`
    : 'The link works until the end of that day.';
  return `${end} Choose from ${dayLabel(min)} up to ${dayLabel(max)}.`;
}

/**
 * "Extend" menu: 7 or 30 days from now, a chosen date, or never. Only choices later than the current expiry are
 * offered, so extending never shortens a screening. Also lifts an expired screening. Nothing to offer, no menu.
 */
export function ExtendMenu({ shareId, expiresAt }: { shareId: string; expiresAt: number | null }) {
  const extend = useExtendShare(shareId);
  const [picking, setPicking] = useState(false);
  const options = extendOptions(expiresAt);
  if (!options.any) return null;

  const apply = (expiry: ExpiryInput, done?: () => void) =>
    extend.mutate(expiry, {
      onSuccess: () => {
        toast.success({ title: 'Expiry updated' });
        done?.();
      },
      onError: (error) =>
        toast.error({ title: 'Could not change the expiry', description: message(error) }),
    });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" loading={extend.isPending && !picking}>
            <CalendarClock aria-hidden="true" />
            Extend
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {options.days7 ? (
            <DropdownMenuItem onSelect={() => apply({ kind: 'days', days: 7 })}>
              <CalendarDays aria-hidden="true" />7 days from now
            </DropdownMenuItem>
          ) : null}
          {options.days30 ? (
            <DropdownMenuItem onSelect={() => apply({ kind: 'days', days: 30 })}>
              <CalendarDays aria-hidden="true" />
              30 days from now
            </DropdownMenuItem>
          ) : null}
          {options.minDate <= options.maxDate ? (
            <DropdownMenuItem onSelect={() => setPicking(true)}>
              <CalendarClock aria-hidden="true" />
              Pick a date…
            </DropdownMenuItem>
          ) : null}
          {options.never ? (
            <DropdownMenuItem onSelect={() => apply({ kind: 'never' })}>
              <InfinityIcon aria-hidden="true" />
              Never expires
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <DatePickDialog
        open={picking}
        min={options.minDate}
        max={options.maxDate}
        pending={extend.isPending}
        onCancel={() => setPicking(false)}
        onPick={(at) => apply({ kind: 'date', at }, () => setPicking(false))}
      />
    </>
  );
}

function DatePickDialog({
  open,
  min,
  max,
  pending,
  onCancel,
  onPick,
}: {
  open: boolean;
  /** `YYYY-MM-DD`, recomputed by the caller at each render. */
  min: string;
  max: string;
  pending: boolean;
  onCancel: () => void;
  onPick: (at: number) => void;
}) {
  const [value, setValue] = useState('');
  const hintId = useId();
  const errorId = useId();
  const valid = isDateWithin(value, min, max);
  const at = endOfDay(value);
  const problem = value !== '' && !valid;
  const hint = extendDateHint(min, max, value);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pick an expiry date</DialogTitle>
          <DialogDescription id={hintId}>{hint}</DialogDescription>
        </DialogHeader>
        <div>
          <label htmlFor="extend-date" className="mb-2 block text-sm font-medium">
            Expiry date
          </label>
          <Input
            id="extend-date"
            type="date"
            min={min}
            max={max}
            value={value}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${hintId} ${errorId}` : hintId}
            onChange={(e) => setValue(e.target.value)}
          />
          {valid ? (
            <p className="mt-2 text-sm text-foreground" data-testid="resolved-expiry">
              Expires {resolvedExpiryText(value)}.
            </p>
          ) : null}
          {problem ? (
            <p id={errorId} role="alert" className="mt-2 text-sm text-danger">
              Choose a date between {dayLabel(min)} and {dayLabel(max)}.
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
          <Button
            disabled={!valid || at === null}
            loading={pending}
            onClick={() => at !== null && onPick(at)}
          >
            Extend
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Switch an existing screening between the email gate and a fully public link.
 * Making it public removes an organisation limit. That limit is not put back later.
 */
export function AccessModeButton({
  shareId,
  accessMode,
  domainLock,
}: {
  shareId: string;
  accessMode: 'email' | 'public' | undefined;
  domainLock: string[] | null | undefined;
}) {
  const [open, setOpen] = useState(false);
  const change = useSetShareAccess(shareId);
  const publicNow = accessMode === 'public';
  const next = publicNow ? 'email' : 'public';
  const locked = !publicNow && (domainLock?.length ?? 0) > 0;
  const title = publicNow ? 'Require an email again?' : 'Make this screening fully public?';
  const label = publicNow ? 'Require email' : 'Make fully public';
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {publicNow ? <Lock aria-hidden="true" /> : <Globe aria-hidden="true" />}
        {label}
      </Button>
      <Dialog open={open} onOpenChange={(nextOpen) => !change.isPending && setOpen(nextOpen)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {publicNow
                ? 'People must confirm an email before they watch. Anyone watching with no email is stopped on the next request.'
                : locked
                  ? `Anyone with the link can watch, with no email. The organisation limit (${domainLock?.join(', ')}) is removed and is not restored if you require email again.`
                  : 'Anyone with the link can watch, with no email.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={change.isPending}>
              Cancel
            </Button>
            <Button
              loading={change.isPending}
              onClick={() =>
                change.mutate(next, {
                  onSuccess: () => {
                    setOpen(false);
                    toast.success({
                      title: publicNow ? 'Email required' : 'Screening is fully public',
                    });
                  },
                  onError: (error) =>
                    toast.error({
                      title: 'Could not change who can watch',
                      description: message(error),
                    }),
                })
              }
            >
              {label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "Revoke screening" with a confirmation: the link stops working at once and this cannot be undone. */
export function RevokeButton({ shareId, onRevoked }: { shareId: string; onRevoked?: () => void }) {
  const [open, setOpen] = useState(false);
  const revoked = useRef(false);
  const revoke = useRevokeShare(shareId);
  return (
    <>
      <Button
        variant="secondary"
        onClick={() => setOpen(true)}
        className="text-danger hover:border-danger"
      >
        <Ban aria-hidden="true" />
        Revoke screening
      </Button>
      <Dialog open={open} onOpenChange={(next) => !revoke.isPending && setOpen(next)}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            // The button that opened this is gone once the screening is revoked: focus goes to the page instead.
            // Closing while still pending means the refetched screening already shows as revoked and unmounted
            // this before the mutation's own callback ran (the dialog refuses to close while pending otherwise).
            if (!revoked.current && !revoke.isPending) return;
            event.preventDefault();
            onRevoked?.();
          }}
        >
          <DialogHeader>
            <DialogTitle>Revoke this screening?</DialogTitle>
            <DialogDescription>
              The link stops working straight away and nobody can open it again. A video that is
              already playing can carry on for a few minutes. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={revoke.isPending}>
              Keep screening
            </Button>
            <Button
              variant="danger"
              loading={revoke.isPending}
              onClick={() =>
                revoke.mutate(undefined, {
                  onSuccess: () => {
                    revoked.current = true;
                    setOpen(false);
                    toast.success({ title: 'Screening revoked' });
                    onRevoked?.();
                  },
                  onError: (error) =>
                    toast.error({
                      title: 'Could not revoke the screening',
                      description: message(error),
                    }),
                })
              }
            >
              Revoke screening
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
