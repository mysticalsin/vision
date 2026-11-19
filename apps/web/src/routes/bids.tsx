import { PageHeader } from '@/components/shell/PageHeader';
import { EmptyState } from '@/components/ui/empty-state';

/** Bid Pipeline. Hidden, and a 404, unless the person holds `bid`. */
export default function BidsPage() {
  return (
    <>
      <PageHeader title="Bid Pipeline" />
      <EmptyState title="Bids will appear here" />
    </>
  );
}
