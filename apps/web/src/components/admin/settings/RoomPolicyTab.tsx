import { TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { errorMessage, useSaveRoomPolicy, useSettings, type RoomPolicy } from '@/lib/portal';

function PolicyForm({ current }: { current: RoomPolicy }) {
  const save = useSaveRoomPolicy();
  const [policy, setPolicy] = useState<RoomPolicy>(current);
  const [error, setError] = useState<string | null>(null);
  const unchanged = policy.rightsGate === current.rightsGate;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    save.mutate(policy, {
      onSuccess: () => toast.success({ title: 'Screening room policy saved' }),
      onError: (err) => setError(errorMessage(err)),
    });
  };

  const radio = <K extends keyof RoomPolicy>(
    key: K,
    value: RoomPolicy[K],
    label: string,
    hint: string,
  ) => (
    <label className="flex items-start gap-3 text-sm">
      <input
        type="radio"
        name={key}
        checked={policy[key] === value}
        onChange={() => setPolicy((p) => ({ ...p, [key]: value }))}
        className="mt-1 size-4 accent-primary"
      />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-muted-foreground">{hint}</span>
      </span>
    </label>
  );

  return (
    <form onSubmit={submit} className="grid max-w-2xl gap-6">
      <fieldset className="grid gap-3 rounded-3xl border border-border bg-card p-6">
        <legend className="px-1 font-medium text-heading">Sharing rights for new screenings</legend>
        {radio(
          'rightsGate',
          'off',
          'Block only recorded problems',
          'Withdrawn, expired, overdue, internal-only and not-by-link stories are blocked. Stories nobody reviewed can still be shared.',
        )}
        {radio(
          'rightsGate',
          'enforce',
          'Require a recorded decision',
          'Also blocks stories nobody has reviewed. Turn this on once the stories you share have rights recorded.',
        )}
      </fieldset>
      <section
        aria-labelledby="watch-analytics-title"
        className="grid gap-2 rounded-3xl border border-border bg-card p-6"
      >
        <h3 id="watch-analytics-title" className="font-medium text-heading">
          Viewer watch analytics
        </h3>
        <p className="text-sm text-muted-foreground">
          On for every screening. Each viewer chooses Allow or No, thanks in the room; opens, plays
          and watch time are recorded only after they allow it. Watching and questions work either
          way, and who verified on a link is always recorded.
        </p>
      </section>
      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit" loading={save.isPending} disabled={unchanged}>
          Save policy
        </Button>
      </div>
    </form>
  );
}

/** The policy every screening room follows: the rights gate for new links (watch analytics always ask first). */
export function RoomPolicyTab() {
  const settings = useSettings();
  return (
    <section aria-labelledby="rooms-title" className="grid gap-6">
      <div>
        <h2 id="rooms-title" className="text-xl">
          Screening rooms
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          What may go on a new screening link, and how viewers&apos; watching is recorded.
        </p>
      </div>
      {settings.isPending ? (
        <Skeleton className="h-48 w-full max-w-2xl rounded-3xl" />
      ) : settings.isError ? (
        <div role="alert">
          <EmptyState
            icon={TriangleAlert}
            title="The screening rooms could not be loaded"
            description="Check your connection, then try again."
            action={
              <Button onClick={() => void settings.refetch()} loading={settings.isFetching}>
                Try again
              </Button>
            }
          />
        </div>
      ) : (
        <PolicyForm
          key={settings.data.rightsGate}
          current={{ rightsGate: settings.data.rightsGate ?? 'off' }}
        />
      )}
    </section>
  );
}
