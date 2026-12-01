import type { ReactNode } from 'react';
import { Link } from 'react-router';
import {
  FACT_COMPANY_LABEL,
  answerPendingMessage,
  assembleProposal,
  pastWorkText,
  bidLandingDocuments,
  composePage,
  localSampleSource,
  meetingSource,
  newsSource,
  type AnswerBlock,
  type ChosenVideo,
} from '@vision/core';
import { CustomerLanding } from '@/components/landings/CustomerLanding';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { bidAnswerBlock, useBid, type BidField } from '@/lib/bids';
import { ProposalView } from './ProposalView';

function ReviewSources({ fields }: { fields: readonly BidField[] }) {
  const cited = fields.filter(
    (field) =>
      field.status === 'filled' && field.citation !== null && field.citation.span.trim() !== '',
  );
  if (cited.length === 0) return null;
  return (
    <section className="grid gap-4" aria-labelledby="review-sources">
      <h2 id="review-sources" className="text-xl text-heading">
        Sources
      </h2>
      <ul className="grid gap-4">
        {cited.map((field) => (
          <li key={field.id} className="grid gap-1">
            <h3 className="text-sm font-medium text-muted-foreground">{field.label}</h3>
            <blockquote className="text-base leading-relaxed">{field.citation?.span}</blockquote>
          </li>
        ))}
      </ul>
    </section>
  );
}

function pending(block: AnswerBlock): string {
  if (block === 'open') return 'A field is still open. Fill it on the bid, then come back.';
  if (block === 'media') return 'Add a picture and a video on the bid, then come back.';
  return 'Review the answer first.';
}

/** A written answer. `showWhen` decides whether this screen is open yet. */
export function AnswerScreen({
  id,
  title,
  description,
  layout,
  showWhen,
  download,
  also,
  actions,
  testId,
  titleFromBid = false,
  sources = false,
}: {
  id: string;
  title: string;
  description?: string;
  layout: 'page' | 'slides' | 'document';
  showWhen: (block: AnswerBlock) => boolean;
  download?: { href: string; label: string };
  /** A second file of the same answer, such as the plain text beside Word. */
  also?: { href: string; label: string };
  actions?: ReactNode;
  testId?: string;
  /** The landing page is titled with the bid. The other screens keep their own title. */
  titleFromBid?: boolean;
  /** Staff review only. The landing page and the downloaded files stay without these passages. */
  sources?: boolean;
}) {
  const bid = useBid(id);
  if (bid.isPending) {
    return (
      <div role="status" className="grid max-w-3xl gap-4">
        <span className="sr-only">Loading</span>
        <Skeleton className="h-12 w-72 max-w-full" />
        <Skeleton className="h-64 rounded-3xl" />
      </div>
    );
  }
  if (bid.isError || !bid.data) {
    return (
      <>
        <PageHeader title={title} />
        <p role="alert" className="text-danger">
          Could not load this bid.
        </p>
      </>
    );
  }
  const draft = bid.data;
  const block = bidAnswerBlock(draft);
  if (!showWhen(block)) {
    const message = answerPendingMessage(block);
    return (
      <>
        <PageHeader title={draft.bid.title} description={message ?? pending(block)} />
        <Button asChild variant="secondary">
          <Link to={block === 'review' ? `/bids/${id}/review` : `/bids/${id}`}>
            {block === 'review' ? 'Review the answer' : 'Back to the bid'}
          </Link>
        </Button>
      </>
    );
  }
  const media = draft.assets.map((asset) => ({
    id: asset.id,
    kind: asset.kind,
    name: asset.name,
    url: `/api/bids/${id}/assets/${asset.id}`,
  }));
  const pastWork = draft.pastWork ? pastWorkText(draft.pastWork) : undefined;
  const sections = assembleProposal({
    title: draft.bid.title,
    company: draft.bid.company,
    fields: draft.fields,
    media: [],
    ...(pastWork ? { pastWork } : {}),
  }).sections;
  if (layout === 'page') {
    const uploaded: ChosenVideo[] = draft.assets
      .filter((asset) => asset.kind === 'video')
      .map((asset) => ({
        kind: 'asset' as const,
        id: asset.id,
        title: asset.name,
        src: `/api/bids/${id}/assets/${asset.id}`,
      }));
    const sample = localSampleSource.peek(draft.bid.company);
    const chosen: ChosenVideo[] =
      uploaded.length > 0
        ? uploaded
        : sample
          ? [{ kind: 'url', url: sample.video.src, title: sample.video.title }]
          : [];
    const page = composePage({
      customer: draft.bid.id,
      meeting: meetingSource(null),
      news: newsSource(null),
      bid: assembleProposal({
        title: draft.bid.title,
        company: draft.bid.company,
        fields: draft.fields,
        media: draft.assets.map((asset) => ({
          id: asset.id,
          kind: asset.kind,
          name: asset.name,
        })),
        ...(pastWork ? { pastWork } : {}),
      }),
      videos: chosen,
    });
    return (
      <div data-testid={testId} className="grid min-w-0 gap-8">
        {page ? (
          <CustomerLanding
            slug={draft.bid.id}
            page={page}
            documents={bidLandingDocuments(draft.bid.id)}
          />
        ) : null}
        {sources ? <ReviewSources fields={draft.fields} /> : null}
        {actions}
      </div>
    );
  }
  return (
    <div data-testid={testId} className="grid min-w-0 max-w-3xl gap-8">
      <PageHeader
        title={titleFromBid ? draft.bid.title : title}
        description={description ?? FACT_COMPANY_LABEL[draft.bid.company]}
        actions={
          download ? (
            <>
              <Button asChild variant="secondary">
                <a href={download.href} download>
                  {download.label}
                </a>
              </Button>
              {also ? (
                <Button asChild variant="secondary">
                  <a href={also.href} download>
                    {also.label}
                  </a>
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      <ProposalView
        layout={layout}
        title={draft.bid.title}
        company={FACT_COMPANY_LABEL[draft.bid.company]}
        sections={sections}
        media={media}
      />
      {actions}
    </div>
  );
}
