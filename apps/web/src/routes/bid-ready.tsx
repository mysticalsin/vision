import { Link, useParams } from 'react-router';
import { answerPendingMessage } from '@vision/core';
import { BidOutputs } from '@/components/bids/BidOutputs';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { bidAnswerBlock, useBid } from '@/lib/bids';

/** The bid can be sent inside Vision. Nothing is emailed. */
export default function BidReadyPage() {
  const { id = '' } = useParams();
  const bid = useBid(id);
  if (bid.isPending) {
    return (
      <div role="status" className="grid max-w-3xl gap-4">
        <span className="sr-only">Loading</span>
        <Skeleton className="h-12 w-72" />
        <Skeleton className="h-40 rounded-3xl" />
      </div>
    );
  }
  if (bid.isError || !bid.data) {
    return (
      <>
        <PageHeader title="Ready to send" />
        <p role="alert" className="text-danger">
          Could not load this bid.
        </p>
      </>
    );
  }
  const block = bidAnswerBlock(bid.data);
  if (block !== 'ready') {
    return (
      <>
        <PageHeader
          title={bid.data.bid.title}
          description={answerPendingMessage(block) ?? 'The answer is not ready.'}
        />
        <Button asChild variant="secondary">
          <Link to={block === 'review' ? `/bids/${id}/review` : `/bids/${id}`}>
            {block === 'review' ? 'Review the answer' : 'Back to the bid'}
          </Link>
        </Button>
      </>
    );
  }
  return (
    <div data-testid="send-ready" className="grid min-w-0 max-w-3xl gap-8">
      <PageHeader
        title="Ready to send"
        description="The landing page, the PowerPoint, and the Word proposal are ready. The link stays in Vision. Nothing is emailed."
      />
      <BidOutputs id={id} />
      <section className="grid gap-2 rounded-3xl border border-border bg-card px-6 py-5">
        <h2 className="text-lg text-heading">Internal link</h2>
        <p className="break-all font-mono text-base">{`/bids/${id}`}</p>
        <p className="text-sm text-muted-foreground">
          A person with Bid Pipeline can open it. Nothing is emailed.
        </p>
      </section>
      <div>
        <Button asChild variant="secondary">
          <Link to={`/bids/${id}`}>Back to the bid</Link>
        </Button>
      </div>
    </div>
  );
}
