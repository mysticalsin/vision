import { useQueryClient } from '@tanstack/react-query';
import { canActForSection, FACT_COMPANY_LABEL, sectionLabel } from '@vision/core';
import { ArrowLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { BidAnswers } from '@/components/bids/BidAnswers';
import { BidMedia } from '@/components/bids/BidMedia';
import { ApiError } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { citationFor, useBid, useDeleteBid, useValidateField, type BidField } from '@/lib/bids';

/** The server sentence, in words a person can fix. */
function plainFieldError(message: string): string {
  switch (message) {
    case 'The value is not in the cited span':
      return 'That value is not inside this range. Change the value, or widen the start and end.';
    case 'A value is required':
      return 'Enter a value.';
    case 'A citation is required':
      return 'Enter where the quote starts and ends.';
    case 'The citation is too long':
      return 'That range is longer than 500 characters. Shorten it.';
    case 'Company claims come from the facts register':
      return 'A company claim has to come from company facts, not this quote.';
    case 'Forbidden':
      return 'You cannot save this field.';
    case 'Could not save':
      return 'Could not save this field. Try again.';
    default:
      return message;
  }
}

function plainReason(reason: string): string {
  switch (reason) {
    case 'No company fact':
      return 'No company fact covers this yet.';
    case 'No buyer line':
      return 'The file has no Buyer line.';
    case 'No need line':
      return 'The file has no Need line.';
    case 'No scope line':
      return 'The file has no Scope line.';
    case 'No context line':
      return 'The paste has no Context line.';
    case 'No passage':
      return 'No matching passage in Knowledge.';
    default: {
      const held = /^(.+?) stays? empty until (.+) validates it$/.exec(reason);
      if (held?.[2]) return `Stays empty until ${held[2]} saves a value from the source.`;
      return reason;
    }
  }
}

function scrollTo(node: HTMLElement | null) {
  if (!node || typeof node.scrollIntoView !== 'function') return;
  node.scrollIntoView({ block: 'center' });
}

function FieldBlock({
  field,
  canValidate,
  onValidate,
  pending,
  blocked,
  message,
  notice,
}: {
  field: BidField;
  canValidate: boolean;
  onValidate: (value: string) => void;
  pending: boolean;
  blocked: boolean;
  message: string;
  notice: number;
}) {
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState(false);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const owner = sectionLabel(field.ownerSection);
  const showForm = editing || Boolean(message);

  useEffect(() => {
    if (!notice) return;
    const node = alertRef.current;
    if (!node) return;
    node.focus();
    scrollTo(node);
  }, [notice]);

  useEffect(() => {
    if (!showForm || message) return;
    valueRef.current?.focus();
  }, [showForm, message]);

  if (field.status === 'filled') {
    return (
      <section
        id={`field-${field.id}`}
        data-testid={`field-${field.id}`}
        data-status="filled"
        className="scroll-mt-24 grid min-w-0 gap-2 rounded-3xl border border-border bg-card px-6 py-5 shadow-(--shadow-card)"
      >
        <h3 className="text-sm font-medium text-muted-foreground">{field.label}</h3>
        <p className="break-words text-lg leading-snug text-heading">{field.value}</p>
        {field.citation ? (
          <figure className="mt-3 border-t border-border pt-3">
            <figcaption className="text-sm font-medium text-muted-foreground">Source</figcaption>
            <blockquote className="mt-1 break-words text-sm leading-relaxed text-muted-foreground">
              {field.citation.span}
            </blockquote>
          </figure>
        ) : null}
      </section>
    );
  }

  const hintId = `range-${field.id}`;
  const errorId = `field-error-${field.id}`;

  return (
    <section
      id={`field-${field.id}`}
      data-testid={`field-${field.id}`}
      data-status="empty"
      className="scroll-mt-24 grid min-w-0 gap-5 rounded-3xl bg-[var(--yellow)] px-6 py-6 text-[var(--black)] [&_label]:text-[var(--black)]"
    >
      <div className="grid gap-2">
        <h3 className="text-xl leading-tight">{field.label}</h3>
        {field.reason ? (
          <p className="text-sm leading-relaxed">{plainReason(field.reason)}</p>
        ) : null}
        <p className="text-sm">Owner: {owner}</p>
      </div>
      {message ? (
        <p
          ref={alertRef}
          id={errorId}
          tabIndex={-1}
          role="alert"
          className="rounded-xl bg-white px-4 py-3 text-base font-medium text-[#9f1c14] outline-none"
        >
          {message}
        </p>
      ) : null}
      {canValidate && showForm ? (
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onValidate(value);
          }}
        >
          <div className="min-w-0">
            <Label htmlFor={`value-${field.id}`}>Value</Label>
            <Input
              ref={valueRef}
              id={`value-${field.id}`}
              value={value}
              aria-invalid={Boolean(message) || undefined}
              aria-describedby={message ? `${hintId} ${errorId}` : hintId}
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
          <p id={hintId} className="text-sm leading-relaxed text-[var(--black)]/80">
            The value has to appear in the file or the paste.
          </p>
          <div>
            <Button type="submit" loading={pending} disabled={blocked}>
              Save
            </Button>
          </div>
        </form>
      ) : canValidate ? (
        <div>
          <Button
            type="button"
            aria-label={`Add a value for ${field.label}`}
            onClick={() => setEditing(true)}
          >
            Add a value
          </Button>
        </div>
      ) : (
        <p className="text-sm">Only {owner} can save this.</p>
      )}
    </section>
  );
}

function Coverage({ filled, total }: { filled: number; total: number }) {
  const ratio = total === 0 ? 0 : (filled / total) * 100;
  const open = total - filled;
  return (
    <section
      data-testid="coverage"
      aria-labelledby="coverage-heading"
      className="rounded-3xl border border-border bg-card px-6 py-5 shadow-(--shadow-card)"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="coverage-heading" className="text-lg text-heading">
          Progress
        </h2>
        <p className="text-base tabular-nums">
          <span className="text-2xl font-medium text-heading">{filled}</span>
          <span className="text-muted-foreground">{` of ${total} fields filled`}</span>
        </p>
      </div>
      <div aria-hidden="true" className="mt-4 h-2 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary"
          style={{ width: `${Math.round(ratio)}%` }}
        />
      </div>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
        {open > 0
          ? 'Yellow fields stay empty until someone saves a value from the source.'
          : 'Every field is filled.'}
      </p>
    </section>
  );
}

/** The draft. Filled fields show their source. Open fields stay yellow until saved. */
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
  const [problem, setProblem] = useState<{ fieldId: string; message: string; at: number } | null>(
    null,
  );
  const problemTick = useRef(0);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ id: string; at: number } | null>(null);
  const draft = bid.data;

  useEffect(() => {
    if (!saved || !draft) return;
    const field = draft.fields.find((item) => item.id === saved.id);
    if (field?.status !== 'filled') return;
    scrollTo(document.getElementById(`field-${saved.id}`));
  }, [saved, draft]);

  if (bid.isPending) {
    return (
      <div role="status" className="grid max-w-3xl gap-4">
        <span className="sr-only">Loading</span>
        <Skeleton className="h-12 w-72 max-w-full" />
        <Skeleton className="h-28 rounded-3xl" />
        <Skeleton className="h-40 rounded-3xl" />
      </div>
    );
  }
  if (bid.isError || !draft) {
    return (
      <>
        <PageHeader title="Bid" />
        <div
          role="alert"
          className="max-w-3xl rounded-3xl border border-danger/40 bg-danger-soft px-6 py-5 text-danger"
        >
          <p className="text-lg font-medium">Could not load this bid</p>
          <p className="mt-2 text-sm leading-relaxed">
            It may have been deleted, or the link is no longer valid.
          </p>
        </div>
        <div className="mt-6">
          <Button asChild variant="secondary">
            <Link to="/bids">
              <ArrowLeft aria-hidden="true" />
              All bids
            </Link>
          </Button>
        </div>
      </>
    );
  }

  const filled = draft.fields.filter((field) => field.status === 'filled');
  const open = draft.fields.filter((field) => field.status === 'empty');

  return (
    <>
      <PageHeader
        title={draft.bid.title}
        description={FACT_COMPANY_LABEL[draft.bid.company]}
        actions={
          <Button asChild variant="secondary">
            <Link to="/bids">
              <ArrowLeft aria-hidden="true" />
              All bids
            </Link>
          </Button>
        }
      />
      <div data-testid="bid-page" className="grid min-w-0 max-w-3xl gap-10">
        <BidAnswers
          id={draft.bid.id}
          fields={draft.fields}
          assets={draft.assets ?? []}
          review={draft.review ?? null}
        />
        <Coverage filled={draft.coverage.filled} total={draft.coverage.total} />
        {draft.pastWork ? (
          <section
            data-testid="past-work"
            data-origin={draft.pastWork.origin}
            aria-labelledby="past-work-heading"
            className="grid gap-3 rounded-3xl border border-border bg-card px-6 py-5 shadow-(--shadow-card)"
          >
            <h2 id="past-work-heading" className="text-xl text-heading">
              Past work
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">{draft.pastWork.note}</p>
            {draft.pastWork.title ? (
              <h3 className="text-lg text-heading">{draft.pastWork.title}</h3>
            ) : null}
            {draft.pastWork.summary ? (
              <p className="text-base leading-relaxed">{draft.pastWork.summary}</p>
            ) : null}
            {draft.pastWork.work.length > 0 ? (
              <ul className="grid list-disc gap-2 pl-5 text-base leading-relaxed">
                {draft.pastWork.work.map((line, index) => (
                  <li key={`${index}-${line}`}>{line}</li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
        {filled.length > 0 ? (
          <section className="grid gap-4" aria-labelledby="filled-heading">
            <div className="flex items-baseline justify-between gap-4">
              <h2 id="filled-heading" className="text-xl text-heading">
                Filled
              </h2>
              <p className="text-sm tabular-nums text-muted-foreground">{filled.length}</p>
            </div>
            {filled.map((field) => (
              <FieldBlock
                key={field.id}
                field={field}
                pending={false}
                blocked={false}
                message=""
                notice={0}
                canValidate={false}
                onValidate={() => undefined}
              />
            ))}
          </section>
        ) : null}
        {open.length > 0 ? (
          <section className="grid gap-5" aria-labelledby="open-heading">
            <div className="grid gap-2">
              <div className="flex items-baseline justify-between gap-4">
                <h2 id="open-heading" className="text-xl text-heading">
                  Open
                </h2>
                <p className="text-sm tabular-nums text-muted-foreground">{open.length}</p>
              </div>
              <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
                These stay yellow until someone saves a value from the source.
              </p>
            </div>
            {open.map((field) => (
              <FieldBlock
                key={field.id}
                field={field}
                pending={validate.isPending && savingId === field.id}
                blocked={validate.isPending && savingId !== field.id}
                message={problem?.fieldId === field.id ? problem.message : ''}
                notice={problem?.fieldId === field.id ? problem.at : 0}
                canValidate={canActForSection(me.data?.sections ?? [], field.ownerSection)}
                onValidate={(value) => {
                  const citation = citationFor(
                    value,
                    draft.sources?.rfp ?? '',
                    draft.sources?.context ?? '',
                  );
                  if (!citation) {
                    problemTick.current += 1;
                    setProblem({
                      fieldId: field.id,
                      message: 'That value is not in the file or the paste.',
                      at: problemTick.current,
                    });
                    return;
                  }
                  setProblem(null);
                  setSavingId(field.id);
                  validate.mutate(
                    {
                      fieldId: field.id,
                      value,
                      citation,
                    },
                    {
                      onSuccess: () => {
                        setProblem(null);
                        setSaved({ id: field.id, at: Date.now() });
                      },
                      onError: (err) => {
                        problemTick.current += 1;
                        setProblem({
                          fieldId: field.id,
                          message: plainFieldError(
                            err instanceof ApiError ? err.message : 'Could not save',
                          ),
                          at: problemTick.current,
                        });
                      },
                      onSettled: () =>
                        setSavingId((current) => (current === field.id ? null : current)),
                    },
                  );
                }}
              />
            ))}
          </section>
        ) : null}
        {draft.sources?.rfp || draft.sources?.context ? (
          <section className="grid gap-4" aria-labelledby="bid-source-text">
            <h2 id="bid-source-text" className="text-xl text-heading">
              Source
            </h2>
            {draft.sources.rfp ? (
              <div className="grid gap-2">
                <h3 className="text-sm font-medium text-muted-foreground">File</h3>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-2xl bg-muted px-4 py-3 font-sans text-sm leading-relaxed text-foreground">
                  {draft.sources.rfp}
                </pre>
              </div>
            ) : null}
            {draft.sources.context ? (
              <div className="grid gap-2">
                <h3 className="text-sm font-medium text-muted-foreground">Paste</h3>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-2xl bg-muted px-4 py-3 font-sans text-sm leading-relaxed text-foreground">
                  {draft.sources.context}
                </pre>
              </div>
            ) : null}
          </section>
        ) : null}
        <BidMedia id={draft.bid.id} assets={draft.assets ?? []} />
        <section className="grid gap-2 border-t border-border pt-8" aria-labelledby="delete-bid">
          <h2 id="delete-bid" className="text-lg text-heading">
            Delete
          </h2>
          <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">
            Removes the bid. The file in Knowledge is not removed.
          </p>
          <div className="mt-3">
            <Button variant="danger" onClick={() => setConfirm(true)}>
              Delete
            </Button>
          </div>
        </section>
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
