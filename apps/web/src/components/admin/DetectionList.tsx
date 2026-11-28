import { ShieldCheck } from 'lucide-react';
import { useId, useState } from 'react';
import { EvidenceCard } from '@/components/admin/EvidenceCard';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { useAdminCustomers, useAdminMutation, type Detection } from '@/lib/admin';
import { api, ApiError } from '@/lib/api';

type Resolve =
  | { action: 'confirm'; customerId: string; addAlias?: string }
  | { action: 'confirm'; newCustomerName: string; addAlias?: string }
  | { action: 'dismiss'; reason: string; ignoreForever?: boolean };

function useResolve(detection: Detection, onDone: () => void) {
  const resolve = useAdminMutation(
    (body: Resolve) =>
      api(`/api/admin/detections/${detection.id}/resolve`, { method: 'POST', body }),
    { library: true },
  );
  return {
    pending: resolve.isPending,
    error:
      resolve.error instanceof ApiError
        ? resolve.error.message
        : resolve.error
          ? 'Try again.'
          : null,
    submit: (body: Resolve, success: string) =>
      resolve.mutate(body, {
        onSuccess: () => {
          toast.success({ title: success });
          onDone();
        },
      }),
  };
}

const NAME_MAX = 120;

/** A new customer name the server accepts. A longer detection text is cut to that limit. */
export function customerNameDraft(text: string): string {
  return text.trim().slice(0, NAME_MAX);
}

const radio =
  'size-5 shrink-0 accent-(--primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

export function ConfirmCustomerDialog({
  detection,
  onClose,
}: {
  detection: Detection;
  onClose: () => void;
}) {
  const customers = useAdminCustomers();
  const [mode, setMode] = useState<'existing' | 'new'>(
    detection.matchedCustomerId ? 'existing' : 'new',
  );
  const [customerId, setCustomerId] = useState(detection.matchedCustomerId ?? '');
  const [name, setName] = useState(customerNameDraft(detection.text));
  const [alias, setAlias] = useState(false);
  const nameId = useId();
  const { pending, error, submit } = useResolve(detection, onClose);

  const selected = customers.data?.find((c) => c.id === customerId);
  const aliasUseful =
    mode === 'existing' && selected && selected.name.toLowerCase() !== detection.text.toLowerCase();
  const ready = mode === 'existing' ? customerId !== '' : name.trim() !== '';

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm customer</DialogTitle>
          <DialogDescription>
            “{detection.text}” names a customer. Confirming links this video to that customer in the
            library.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready) return;
            const extra = alias && aliasUseful ? { addAlias: detection.text } : {};
            submit(
              mode === 'existing'
                ? { action: 'confirm', customerId, ...extra }
                : { action: 'confirm', newCustomerName: customerNameDraft(name) },
              'Customer confirmed',
            );
          }}
        >
          <fieldset className="grid gap-3">
            <legend className="mb-1 text-sm font-medium">Which customer is this?</legend>
            <label className="flex items-center gap-3 text-base">
              <input
                type="radio"
                name="mode"
                className={radio}
                checked={mode === 'existing'}
                onChange={() => setMode('existing')}
              />
              An existing customer
            </label>
            {mode === 'existing' ? (
              <div className="pl-8">
                <Select value={customerId} onValueChange={setCustomerId}>
                  <SelectTrigger aria-label="Existing customer">
                    <SelectValue placeholder="Choose a customer" />
                  </SelectTrigger>
                  <SelectContent>
                    {(customers.data ?? []).map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {aliasUseful ? (
                  <label className="mt-3 flex items-center gap-3 text-sm">
                    <Checkbox checked={alias} onCheckedChange={(v) => setAlias(v === true)} />
                    Also recognise “{detection.text}” as another name for {selected?.name}
                  </label>
                ) : null}
              </div>
            ) : null}
            <label className="flex items-center gap-3 text-base">
              <input
                type="radio"
                name="mode"
                className={radio}
                checked={mode === 'new'}
                onChange={() => setMode('new')}
              />
              A new customer
            </label>
            {mode === 'new' ? (
              <div className="pl-8">
                <Label htmlFor={nameId}>Customer name</Label>
                <Input
                  id={nameId}
                  value={name}
                  maxLength={120}
                  onChange={(e) => setName(e.target.value)}
                />
                <p className="mt-2 text-sm text-muted-foreground">
                  “{detection.text}” is remembered as a name for this customer.
                </p>
              </div>
            ) : null}
          </fieldset>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={pending} disabled={!ready}>
              Confirm customer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DismissDialog({
  detection,
  onClose,
}: {
  detection: Detection;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [forever, setForever] = useState(false);
  const reasonId = useId();
  const noteId = useId();
  const known = detection.matchedCustomerId !== null;
  const { pending, error, submit } = useResolve(detection, onClose);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Dismiss detection</DialogTitle>
          <DialogDescription>
            Say why “{detection.text}” is not a customer named or shown in this video. The reason is
            kept with the review.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim() === '') return;
            submit(
              {
                action: 'dismiss',
                reason: reason.trim(),
                ...(forever ? { ignoreForever: true } : {}),
              },
              'Detection dismissed',
            );
          }}
        >
          <div>
            <Label htmlFor={reasonId}>Reason</Label>
            <textarea
              id={reasonId}
              required
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
            />
          </div>
          <div className="flex items-start gap-3">
            <Checkbox
              id={`${noteId}-box`}
              checked={forever && !known}
              disabled={known}
              onCheckedChange={(v) => setForever(v === true)}
              aria-describedby={known ? noteId : undefined}
              className="mt-0.5"
            />
            <div className="grid gap-1">
              <label htmlFor={`${noteId}-box`} className="text-sm font-medium">
                Never flag this name again
              </label>
              {known ? (
                <p id={noteId} className="text-sm text-muted-foreground">
                  This name matches the known customer {detection.matchedCustomerName}, so it can
                  never be ignored.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Future videos will not flag “{detection.text}”. Use it for names of your own
                  products or partners that are not customers.
                </p>
              )}
            </div>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={pending} disabled={reason.trim() === ''}>
              Dismiss detection
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface DetectionListProps {
  detections: readonly Detection[];
  onSeek: (ms: number) => void;
  /** The version is live: nothing here can change any more. */
  locked: boolean;
}

/** Every possible customer mention in a version, pending ones first, each with its evidence and decisions. */
export function DetectionList({ detections, onSeek, locked }: DetectionListProps) {
  const [confirming, setConfirming] = useState<Detection | null>(null);
  const [dismissing, setDismissing] = useState<Detection | null>(null);
  const order = { pending: 0, confirmed: 1, dismissed: 2 } as const;
  const sorted = [...detections].sort(
    (a, b) => order[a.status] - order[b.status] || (a.startMs ?? 0) - (b.startMs ?? 0),
  );
  const pending = detections.filter((d) => d.status === 'pending').length;

  return (
    <section aria-labelledby="detections-title" className="grid gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="detections-title" className="text-xl">
          Customer names
        </h2>
        <p role="status" className="text-sm font-medium text-muted-foreground tabular-nums">
          {detections.length === 0
            ? 'None detected'
            : pending === 0
              ? `All ${detections.length} decided`
              : `${pending} of ${detections.length} still to decide`}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        Vision lists every name that may belong to a customer, from speech and from what appears on
        screen. Decide each one before publishing. Watch the video as well: a logo is not text.
      </p>
      {locked ? (
        <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">
          This version is live, so its review is locked. Upload a new version to change it.
        </p>
      ) : null}
      {detections.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          title="No customer names detected"
          description="Vision found no names in the speech or on screen. Check the video before you publish it as Anonymised."
        />
      ) : (
        <ul className="grid gap-3">
          {sorted.map((d) => (
            <EvidenceCard
              key={d.id}
              detection={d}
              onSeek={onSeek}
              onConfirm={setConfirming}
              onDismiss={setDismissing}
              locked={locked}
            />
          ))}
        </ul>
      )}
      {confirming ? (
        <ConfirmCustomerDialog detection={confirming} onClose={() => setConfirming(null)} />
      ) : null}
      {dismissing ? (
        <DismissDialog detection={dismissing} onClose={() => setDismissing(null)} />
      ) : null}
    </section>
  );
}
