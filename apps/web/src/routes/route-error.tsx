import { isRouteErrorResponse, useRouteError } from 'react-router';
import { NotFoundPage } from '@/routes/not-found';
import { SectionDeniedPage } from '@/routes/section-denied';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { beginReload, isStaleChunkError } from '@/lib/stale-chunk';
import { TriangleAlert } from 'lucide-react';

/** Shown when a page throws or its code fails to load (for example after a new release). */
export default function RouteError() {
  const error = useRouteError();
  if (isStaleChunkError(error) && beginReload()) return null;
  if (isRouteErrorResponse(error) && error.status === 403) return <SectionDeniedPage />;
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage embedded />;
  if (import.meta.env.DEV) console.error(error);
  return (
    <div role="alert">
      <EmptyState
        icon={TriangleAlert}
        title="This page could not load"
        description="Reload to try again. If it keeps happening, tell the Vision team."
        action={<Button onClick={() => window.location.reload()}>Reload</Button>}
      />
    </div>
  );
}
