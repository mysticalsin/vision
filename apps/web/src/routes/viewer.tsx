import { RefreshCw } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useParams } from 'react-router';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useViewerStorageGuard } from '@/lib/viewer-storage';
import { isStatus, useLanding, useScreeningReel, useViewerDocument } from '@/lib/viewer';
import { DocumentRoom } from './viewer/DocumentRoom';
import { ScreeningEnded } from './viewer/ScreeningEnded';
import { ScreeningLanding } from './viewer/ScreeningLanding';
import { ScreeningRoom } from './viewer/ScreeningRoom';

function Loading() {
  return (
    <ViewerShell>
      <div
        role="status"
        className="mx-auto grid w-full max-w-6xl flex-1 content-center gap-6 px-6 pb-24"
      >
        <span className="sr-only">Loading screening</span>
        <Skeleton className="h-4 w-40 rounded-full bg-white/10" />
        <Skeleton className="h-14 w-full max-w-xl rounded-2xl bg-white/10" />
        <Skeleton className="h-24 w-full max-w-md rounded-2xl bg-white/10" />
      </div>
    </ViewerShell>
  );
}

function LoadError({ retry, busy }: { retry: () => void; busy: boolean }) {
  return (
    <ViewerShell>
      <div role="alert" className="grid flex-1 place-items-center px-6 pb-24 text-center">
        <div className="grid max-w-md justify-items-center gap-5">
          <h1 className="text-balance text-4xl text-white">We could not load this screening</h1>
          <p className="text-lg text-white/75">Check your connection, then try again.</p>
          <Button onClick={retry} loading={busy}>
            <RefreshCw aria-hidden="true" /> Try again
          </Button>
        </div>
      </div>
    </ViewerShell>
  );
}

/**
 * `/s/:token`, the one page a customer opens: landing and email code for a new viewer, the room for a verified
 * one (a session that still resolves skips straight to it), and the ended page for any link that is dead.
 */
export default function ViewerPage() {
  const { token = '' } = useParams();
  useViewerDocument();
  useViewerStorageGuard();
  const landing = useLanding(token);
  const documentShare = landing.data?.state === 'active' && landing.data.kind === 'document';
  const reel = useScreeningReel(
    token,
    landing.data?.state === 'active' && landing.data.kind !== 'document',
  );
  const [lost, setLost] = useState<'ended' | 'session' | null>(null);
  const onGone = useCallback(() => setLost('ended'), []);
  const onSessionLost = useCallback(() => setLost('session'), []);

  const { refetch } = reel;
  const onVerified = useCallback(async () => {
    const result = await refetch();
    if (result.isError && isStatus(result.error, 401)) {
      // The code was accepted but the browser kept no session (cookies blocked): say so on the code step.
      throw result.error;
    }
    // Any other failure leaves the reel in error, which shows the retry card instead of a silent landing page.
    setLost(null);
  }, [refetch]);

  // Ended whatever the reason: the server answers identically for revoked, expired and unknown links.
  const ended =
    lost === 'ended' ||
    isStatus(reel.error, 410) ||
    (landing.data !== undefined && landing.data.state === 'ended');

  if (documentShare && landing.data?.state === 'active') {
    return <DocumentRoom token={token} landing={landing.data} />;
  }
  if (reel.data && lost !== 'session' && !ended) {
    return (
      <ScreeningRoom token={token} reel={reel.data} onGone={onGone} onSessionLost={onSessionLost} />
    );
  }
  if (ended) return <ScreeningEnded token={token} />;
  if (reel.isPending || landing.isPending) {
    // A failed landing request with an answered reel never gets here; both answers are needed to choose a page.
    if (!landing.isError && !(reel.isError && !isStatus(reel.error, 401))) return <Loading />;
  }
  if (landing.isError || (reel.isError && !isStatus(reel.error, 401))) {
    return (
      <LoadError
        retry={() => void Promise.all([landing.refetch(), reel.refetch()])}
        busy={landing.isFetching || reel.isFetching}
      />
    );
  }
  if (landing.data?.state === 'active') {
    return (
      <ScreeningLanding
        token={token}
        landing={landing.data}
        sessionLost={lost === 'session'}
        onVerified={onVerified}
      />
    );
  }
  return <Loading />;
}
