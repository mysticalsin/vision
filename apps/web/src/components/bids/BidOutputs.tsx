import { Link } from 'react-router';
import { Button } from '@/components/ui/button';

/** Landing page, PowerPoint, and Word for one built proposal. Each control is the file itself. */
export function BidOutputs({ id }: { id: string }) {
  return (
    <div data-testid="bid-outputs" className="flex flex-wrap gap-3">
      <Button asChild>
        <Link to={`/bids/${id}/page`}>Landing page</Link>
      </Button>
      <Button asChild variant="secondary">
        <a href={`/api/bids/${id}/answers/pptx`} download>
          PowerPoint
        </a>
      </Button>
      <Button asChild variant="secondary">
        <a href={`/api/bids/${id}/answers/docx`} download>
          Word document
        </a>
      </Button>
    </div>
  );
}
