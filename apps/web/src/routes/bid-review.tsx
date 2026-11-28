import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AnswerScreen } from '@/components/bids/AnswerScreen';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { useReviewBid } from '@/lib/bids';

/** Read the answer written from the fields, then mark it reviewed. */
export default function BidReviewPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const review = useReviewBid(id);
  const [error, setError] = useState('');
  return (
    <AnswerScreen
      id={id}
      title="Review"
      description="This is the answer written from the filled fields. Nothing is emailed."
      layout="page"
      showWhen={(block) => block === 'review' || block === 'ready'}
      sources
      testId="bid-review"
      actions={
        <div className="grid gap-4">
          {error ? (
            <p role="alert" className="text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              loading={review.isPending}
              onClick={() => {
                setError('');
                review.mutate(undefined, {
                  onSuccess: () => void navigate(`/bids/${id}/ready`),
                  onError: (err) =>
                    setError(err instanceof ApiError ? err.message : 'Could not save. Try again.'),
                });
              }}
            >
              Mark reviewed
            </Button>
            <Button asChild variant="secondary">
              <Link to={`/bids/${id}`}>Back to the bid</Link>
            </Button>
          </div>
        </div>
      }
    />
  );
}
