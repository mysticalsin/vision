import { CONSENT_POLICY_VERSION } from '@vision/core';
import { VideoOff } from 'lucide-react';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { clearViewerStorage } from '@/lib/viewer-storage';
import { useConsentChoice } from '@/lib/viewer';

function withdrawError(error: unknown): string {
  if (error instanceof ApiError && (error.status === 404 || error.code === 'not_found')) {
    return 'This link was not found.';
  }
  return 'Your choice was not saved.';
}

/**
 * Revoked, expired and ended links land here and stay indistinguishable. A token that matches no screening is
 * the exception: withdrawing then says the link was not found. The page still does not say who shared it or
 * what it held.
 */
export function ScreeningEnded({ token }: { token: string }) {
  const choose = useConsentChoice(token);
  return (
    <ViewerShell>
      <div className="grid flex-1 place-items-center px-6 pb-24 text-center">
        <div className="vx-rise grid max-w-md justify-items-center gap-5">
          <span
            aria-hidden="true"
            className="grid h-16 w-28 place-items-center rounded-full bg-white/10 text-yellow"
          >
            <VideoOff className="size-7" />
          </span>
          <h1 className="text-balance text-4xl text-white sm:text-5xl">This screening has ended</h1>
          <p className="text-balance text-lg text-white/75">
            Ask the person who shared it for a new link.
          </p>
          <Button
            type="button"
            variant="secondary"
            loading={choose.isPending}
            onClick={() =>
              choose.mutate(
                { analytics: false, policyVersion: CONSENT_POLICY_VERSION },
                { onSuccess: () => clearViewerStorage() },
              )
            }
          >
            Withdraw
          </Button>
          {choose.isSuccess ? <p>Tracking is withdrawn.</p> : null}
          {choose.isError ? (
            <p role="alert" className="text-sm text-danger">
              {withdrawError(choose.error)}
            </p>
          ) : null}
        </div>
      </div>
    </ViewerShell>
  );
}
