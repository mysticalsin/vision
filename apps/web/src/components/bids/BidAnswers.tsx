import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { bidAnswerBlock, type BidAsset, type BidField } from '@/lib/bids';
import { BidOutputs } from './BidOutputs';

/** Where a built proposal is taken out, and the optional review that follows. */
export function BidAnswers({
  id,
  fields,
  assets,
  review,
}: {
  id: string;
  fields: readonly BidField[];
  assets: readonly BidAsset[];
  review: { at: number } | null;
}) {
  const block = bidAnswerBlock({
    bid: {
      id,
      title: '',
      company: 'mantu',
      templateId: 'proposal-v1',
      templateVersion: 1,
      updatedAt: 0,
    },
    fields: [...fields],
    coverage: { filled: 0, total: fields.length },
    sources: { rfp: '', context: '' },
    assets: [...assets],
    review,
  });
  const open = fields.some((field) => field.status !== 'filled');

  return (
    <section className="grid gap-4" aria-labelledby="bid-answers" data-testid="bid-answers">
      <div className="grid gap-2">
        <h2 id="bid-answers" className="text-xl text-heading">
          Output
        </h2>
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Take this proposal as a landing page, a PowerPoint, or a Word document. All three use the
          same filled fields.
        </p>
      </div>
      {open ? (
        <p className="text-sm leading-relaxed text-muted-foreground">
          Open fields are left out until someone saves a value from the file or the paste.
        </p>
      ) : null}
      <BidOutputs id={id} />
      {block === 'review' ? (
        <div>
          <Button asChild variant="secondary">
            <Link to={`/bids/${id}/review`}>Mark it reviewed</Link>
          </Button>
        </div>
      ) : null}
      {block === 'ready' ? (
        <div>
          <Button asChild variant="secondary">
            <Link to={`/bids/${id}/ready`}>Ready to send</Link>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
