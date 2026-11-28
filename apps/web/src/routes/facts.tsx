import { useQueryClient } from '@tanstack/react-query';
import { FACT_COMPANY_LABEL, FACT_KIND_LABEL, sectionLabel } from '@vision/core';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import {
  epochToDay,
  loadFailure,
  rebindDeletedFactCaches,
  useFacts,
  useOverdueFacts,
  type CompanyFact,
} from '@/lib/facts';

function FactLine({ fact }: { fact: CompanyFact }) {
  return (
    <li className="min-w-0">
      <Link
        to={`/bids/facts/${fact.id}`}
        data-fact-id={fact.id}
        className="break-words text-lg text-heading"
      >
        {fact.subject}
      </Link>
      <p className="break-words text-sm">
        {FACT_COMPANY_LABEL[fact.company]} · {FACT_KIND_LABEL[fact.kind]} ·{' '}
        {sectionLabel(fact.ownerSection)} · {epochToDay(fact.reviewDueAt)} UTC
      </p>
    </li>
  );
}

/** Company facts. Bid Pipeline, for an administrator or the owner section. */
export default function FactsPage() {
  const location = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const placed = useRef(false);
  const list = useFacts();
  const overdue = useOverdueFacts();
  const queryClient = useQueryClient();
  const focus = location.state as {
    deletedFact?: boolean;
    focusFactId?: string | null;
    deletedId?: string;
  } | null;

  useEffect(() => {
    if (!focus?.deletedId) return;
    void queryClient.cancelQueries({ queryKey: ['facts', 'one', focus.deletedId] });
    queryClient.removeQueries({ queryKey: ['facts', 'one', focus.deletedId] });
    rebindDeletedFactCaches(queryClient, focus.deletedId);
  }, [focus?.deletedId, queryClient]);

  useEffect(() => {
    if (!focus?.deletedFact || placed.current) return;
    if (list.isPending || overdue.isPending) return;
    placed.current = true;
    requestAnimationFrame(() => {
      const id = focus.focusFactId;
      const link = id
        ? [...document.querySelectorAll<HTMLElement>('a[data-fact-id]')].find(
            (anchor) => anchor.getAttribute('data-fact-id') === id,
          )
        : null;
      (link ?? heading.current)?.focus();
    });
  }, [focus, list.isPending, overdue.isPending]);
  const facts = list.data?.data ?? [];
  const due = overdue.data?.data ?? [];
  const overdueIds = new Set(due.map((fact) => fact.id));
  const current = facts.filter((fact) => !overdueIds.has(fact.id));
  const empty = !list.isPending && !list.isError && facts.length === 0;
  const failure = list.isError ? list.error : overdue.isError ? overdue.error : null;

  return (
    <>
      <PageHeader
        titleRef={heading}
        title="Company facts"
        actions={
          empty ? null : (
            <Button asChild>
              <Link to="/bids/facts/new">New fact</Link>
            </Button>
          )
        }
      />
      <div data-testid="facts-page" className="grid min-w-0 max-w-3xl gap-8">
        {list.isPending || overdue.isPending ? <p>Loading</p> : null}
        {failure ? (
          <p role="alert" className="text-sm text-danger">
            {loadFailure(failure)}
          </p>
        ) : null}
        {!list.isPending &&
        !overdue.isPending &&
        !list.isError &&
        !overdue.isError &&
        due.length > 0 ? (
          <section aria-label="Overdue" className="grid min-w-0 gap-3">
            <h2 className="text-lg">Overdue</h2>
            <ul className="grid min-w-0 gap-3">
              {due.map((fact) => (
                <FactLine key={fact.id} fact={fact} />
              ))}
            </ul>
          </section>
        ) : null}
        {empty ? (
          <EmptyState
            title="No company facts"
            action={
              <Button asChild>
                <Link to="/bids/facts/new">New fact</Link>
              </Button>
            }
          />
        ) : null}
        {!list.isPending && !overdue.isPending && !list.isError && current.length > 0 ? (
          <ul className="grid min-w-0 gap-4">
            {current.map((fact) => (
              <FactLine key={fact.id} fact={fact} />
            ))}
          </ul>
        ) : null}
      </div>
    </>
  );
}
