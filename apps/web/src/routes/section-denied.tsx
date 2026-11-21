import { Lock } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

/**
 * A real section the signed-in person cannot open.
 * The copy says the section exists. It does not include a tenant record.
 */
export function SectionDeniedPage() {
  return (
    <EmptyState
      icon={Lock}
      level={1}
      title="This section exists"
      description="An admin can grant access."
      action={
        <Button asChild>
          <Link to="/">Go to the library</Link>
        </Button>
      }
    />
  );
}
