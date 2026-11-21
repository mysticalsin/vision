import {
  FACT_COMPANY_LABEL,
  FACT_KIND_LABEL,
  FACT_SOURCE_MAX,
  FACT_VALUE_MAX,
  sectionLabel,
} from '@vision/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { TextArea } from '@/components/facts/FactFields';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import {
  dayToEpoch,
  deleteFailure,
  epochToDay,
  focusFactAfterDelete,
  loadFailure,
  saveFailure,
  useDeleteFact,
  useFact,
  useUpdateFact,
  useVerifyFact,
} from '@/lib/facts';

/** One fact, its source, and the previous value when it has changed. */
export default function FactPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const fact = useFact(id, { enabled: !leaving });
  const update = useUpdateFact(id);
  const verify = useVerifyFact(id);
  const remove = useDeleteFact(id);
  const row = fact.data?.data;
  const [value, setValue] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  if (fact.isPending) return <p>Loading</p>;
  if (fact.isError || !row) {
    return (
      <>
        <PageHeader title={loadFailure(fact.error)} />
        <Button asChild variant="secondary">
          <Link to="/bids/facts">Back to company facts</Link>
        </Button>
      </>
    );
  }

  const currentValue = value ?? row.value;
  const currentSource = source ?? row.source;
  const currentDay = day ?? epochToDay(row.reviewDueAt);
  const revisions = fact.data?.revisions ?? [];

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const reviewDueAt = dayToEpoch(currentDay);
    if (reviewDueAt === null) {
      setError('A review date is required');
      return;
    }
    setError('');
    update.mutate(
      { value: currentValue, source: currentSource, reviewDueAt },
      {
        onSuccess: () => {
          setValue(null);
          setSource(null);
          setDay(null);
        },
        onError: (err) => setError(saveFailure(err)),
      },
    );
  };

  return (
    <>
      <PageHeader
        title={row.subject}
        actions={
          <div className="flex flex-wrap gap-3">
            <Button variant="danger" onClick={() => setConfirm(true)}>
              Delete
            </Button>
            <Button asChild variant="secondary">
              <Link to="/bids/facts">Company facts</Link>
            </Button>
          </div>
        }
      />
      <div data-testid="fact-page" className="grid min-w-0 max-w-3xl gap-8">
        <p className="break-words">
          {FACT_COMPANY_LABEL[row.company]} · {FACT_KIND_LABEL[row.kind]} ·{' '}
          {sectionLabel(row.ownerSection)}
        </p>
        <p className="break-words">
          Verified {row.verifiedAt === null ? 'not yet' : `${epochToDay(row.verifiedAt)} UTC`}
        </p>
        {row.overdue ? <p>Overdue</p> : null}
        {revisions.length > 0 ? (
          <section className="grid min-w-0 gap-3">
            <h2 className="text-lg">Previous</h2>
            <ul className="grid min-w-0 gap-3">
              {revisions.map((revision) => (
                <li
                  key={`${revision.changedAt}-${revision.changedBy.id}`}
                  className="min-w-0 break-words"
                >
                  <p>Previous value {revision.previousValue}</p>
                  <p>Changed by {revision.changedBy.email ?? revision.changedBy.id}</p>
                  <p>Changed {epochToDay(revision.changedAt)} UTC</p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <form className="grid min-w-0 gap-4" onSubmit={onSubmit}>
          <TextArea
            id="fact-value"
            label="Value"
            maxLength={FACT_VALUE_MAX}
            value={currentValue}
            onChange={setValue}
          />
          <TextArea
            id="fact-source"
            label="Source"
            maxLength={FACT_SOURCE_MAX}
            value={currentSource}
            onChange={setSource}
          />
          <div className="min-w-0">
            <Label htmlFor="fact-review">Review due</Label>
            <input
              id="fact-review"
              type="date"
              required
              value={currentDay}
              onChange={(event) => setDay(event.target.value)}
              className="h-12 w-full min-w-0 max-w-full rounded-xl border border-input bg-card px-4 text-base text-foreground"
            />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" loading={update.isPending}>
              Save
            </Button>
            <Button
              type="button"
              variant="secondary"
              loading={verify.isPending}
              onClick={() => {
                setError('');
                verify.mutate(undefined, {
                  onError: (err) => setError(saveFailure(err)),
                });
              }}
            >
              Verify
            </Button>
          </div>
        </form>
        <ConfirmDialog
          open={confirm}
          onOpenChange={(open) => {
            setConfirm(open);
            if (!open) setDeleteError('');
          }}
          title="Delete this fact?"
          description="This can't be undone."
          confirmLabel="Delete this fact"
          danger
          pending={remove.isPending}
          error={deleteError || null}
          onConfirm={() => {
            setDeleteError('');
            remove.mutate(undefined, {
              onSuccess: () => {
                setLeaving(true);
                void queryClient.cancelQueries({ queryKey: ['facts', 'one', id] });
                const focusFactId = focusFactAfterDelete(queryClient, id);
                void navigate('/bids/facts', {
                  state: { deletedFact: true, focusFactId, deletedId: id },
                });
              },
              onError: (err) => setDeleteError(deleteFailure(err)),
            });
          }}
        />
      </div>
    </>
  );
}
