import { useQueryClient } from '@tanstack/react-query';
import { canActForSection, sectionLabel } from '@vision/core';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useBid, useDeleteBid, useValidateField, type BidField } from '@/lib/bids';

function FieldBlock({
  field,
  canValidate,
  onValidate,
  pending,
}: {
  field: BidField;
  canValidate: boolean;
  onValidate: (value: string, start: string, end: string) => void;
  pending: boolean;
}) {
  const [value, setValue] = useState('');
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState('');
  if (field.status === 'filled') {
    return (
      <section
        data-testid={`field-${field.id}`}
        data-status="filled"
        className="grid min-w-0 gap-2"
      >
        <h2 className="text-lg">{field.label}</h2>
        <p className="break-words">{field.value}</p>
        {field.citation ? <p className="break-words text-sm">{field.citation.span}</p> : null}
      </section>
    );
  }
  return (
    <section
      data-testid={`field-${field.id}`}
      data-status="empty"
      className="grid min-w-0 gap-2 rounded-xl bg-[var(--yellow)] px-4 py-3 text-[var(--black)]"
    >
      <h2 className="text-lg">{field.label}</h2>
      <p>{field.reason}</p>
      <p>{sectionLabel(field.ownerSection)}</p>
      {canValidate ? (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            onValidate(value, start, end);
          }}
        >
          <div className="min-w-0 sm:col-span-2">
            <Label htmlFor={`value-${field.id}`}>Value</Label>
            <Input
              id={`value-${field.id}`}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
          <div className="min-w-0">
            <Label htmlFor={`start-${field.id}`}>Start</Label>
            <Input
              id={`start-${field.id}`}
              inputMode="numeric"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </div>
          <div className="min-w-0">
            <Label htmlFor={`end-${field.id}`}>End</Label>
            <Input
              id={`end-${field.id}`}
              inputMode="numeric"
              value={end}
              onChange={(event) => setEnd(event.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" loading={pending}>
              Validate
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

/** The draft, with yellow fields and the span each filled field came from. */
export default function BidPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const bid = useBid(id, { enabled: !leaving });
  const me = useMe();
  const validate = useValidateField(id);
  const remove = useDeleteBid(id);
  const [error, setError] = useState('');
  const draft = bid.data;

  if (bid.isPending) return <p>Loading</p>;
  if (bid.isError || !draft) return <p className="text-danger">Could not load</p>;

  return (
    <>
      <PageHeader
        title={draft.bid.title}
        actions={
          <div className="flex flex-wrap gap-3">
            <Button variant="danger" onClick={() => setConfirm(true)}>
              Delete
            </Button>
            <Button asChild variant="secondary">
              <Link to="/bids">Bid Pipeline</Link>
            </Button>
          </div>
        }
      />
      <div data-testid="bid-page" className="grid min-w-0 max-w-3xl gap-6">
        <p data-testid="coverage">
          {draft.coverage.filled} of {draft.coverage.total} fields filled
        </p>
        {error ? <p className="text-danger">{error}</p> : null}
        {draft.fields.map((field) => (
          <FieldBlock
            key={field.id}
            field={field}
            pending={validate.isPending}
            canValidate={canActForSection(me.data?.sections ?? [], field.ownerSection)}
            onValidate={(value, start, end) => {
              setError('');
              validate.mutate(
                {
                  fieldId: field.id,
                  value,
                  citation: { type: 'rfp', start: Number(start), end: Number(end) },
                },
                {
                  onError: (err) =>
                    setError(err instanceof ApiError ? err.message : 'Could not save'),
                },
              );
            }}
          />
        ))}
        <ConfirmDialog
          open={confirm}
          onOpenChange={(open) => {
            setConfirm(open);
            if (!open) setDeleteError('');
          }}
          title="Delete this bid?"
          description={
            <>
              <span>This can't be undone.</span>
              <span>The uploaded file stays in Knowledge.</span>
            </>
          }
          confirmLabel="Delete this bid"
          danger
          pending={remove.isPending}
          error={deleteError || null}
          onConfirm={() => {
            setDeleteError('');
            remove.mutate(undefined, {
              onSuccess: () => {
                setLeaving(true);
                void queryClient.cancelQueries({ queryKey: ['bids', 'one', id] });
                void navigate('/bids', { state: { deletedBid: true, deletedId: id } });
              },
              onError: (err) =>
                setDeleteError(
                  err instanceof ApiError && err.status === 403
                    ? 'You do not have access to do that.'
                    : 'Could not delete. Try again.',
                ),
            });
          }}
        />
      </div>
    </>
  );
}
