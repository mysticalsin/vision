import { CONSENT_POLICY_VERSION } from '@vision/core';
import { VideoOff } from 'lucide-react';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { Button } from '@/components/ui/button';
import { clearViewerStorage } from '@/lib/viewer-storage';
import { useConsentChoice } from '@/lib/viewer';

/**
 * Every dead link lands here: revoked, expired, ended, never existed. It says nothing else, so it cannot be used
 * to find out which of those it was, who shared it or what it held. Withdraw still posts the denial, for a viewer
 * who kept their cookie.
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
              Your choice was not saved.
            </p>
          ) : null}
        </div>
      </div>
    </ViewerShell>
  );
}
