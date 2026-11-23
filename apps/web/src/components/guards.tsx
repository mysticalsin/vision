import { RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { NotFoundPage } from '@/routes/not-found';
import { useMe } from '@/lib/auth';

export function Splash() {
  return (
    <div role="status" aria-live="polite" className="grid min-h-dvh place-items-center">
      <span className="sr-only">Loading Vision</span>
      <Skeleton className="h-3 w-40 rounded-full" />
    </div>
  );
}

/** Lets staff in; anyone else goes to sign-in and comes back to where they were headed afterwards. */
export function RequireUser({ children }: { children?: ReactNode }) {
  const me = useMe();
  const location = useLocation();

  if (me.isPending) return <Splash />;
  if (me.isError) {
    return (
      <div role="alert" className="grid min-h-dvh place-items-center px-6 text-center">
        <div className="grid max-w-sm justify-items-center gap-4">
          <h1 className="text-2xl">Vision is not reachable</h1>
          <p className="text-muted-foreground">
            We could not check your session. Check your connection and try again.
          </p>
          <Button onClick={() => void me.refetch()} loading={me.isFetching}>
            <RefreshCw aria-hidden="true" /> Try again
          </Button>
        </div>
      </div>
    );
  }
  if (!me.data) {
    const here = `${location.pathname}${location.search}${location.hash}`;
    const to = here === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(here)}`;
    return <Navigate to={to} replace />;
  }
  return children ?? <Outlet />;
}

/**
 * Admin-only routes. Anyone without platform.admin gets the not-found page, so the area does not reveal itself.
 * The API enforces the section again on every /api/admin route; this guard is only the interface.
 */
export function RequireSection({ section, children }: { section: string; children?: ReactNode }) {
  const me = useMe();
  if (!me.data?.sections?.includes(section)) return <NotFoundPage embedded />;
  return children ?? <Outlet />;
}

export function RequireAdmin({ children }: { children?: ReactNode }) {
  return <RequireSection section="platform.admin">{children}</RequireSection>;
}
