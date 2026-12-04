import { CircleAlert, Clock, Film, Lock } from 'lucide-react';
import { Capsule } from '@/components/ui/capsule';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { formatLongDate } from '@/lib/format';
import type { Landing } from '@/lib/viewer';
import { VerifyEmail } from './VerifyEmail';

type Active = Extract<Landing, { state: 'active' }>;
type Verify = Extract<Landing, { state: 'verify' }>;

export interface ScreeningLandingProps {
  token: string;
  landing: Active | Verify;
  /** The viewer had a session and lost it: say so before asking for a new code. */
  sessionLost: boolean;
  onVerified: () => Promise<void>;
}

/** What a customer sees first. Before a session the page does not name the sender or the title. */
export function ScreeningLanding({
  token,
  landing,
  sessionLost,
  onVerified,
}: ScreeningLandingProps) {
  if (landing.state === 'verify') {
    return (
      <ViewerShell privacyHref={`/s/${token}/privacy`}>
        <div className="mx-auto grid w-full max-w-md flex-1 content-center gap-8 px-4 pb-12 sm:px-8">
          <div className="vx-rise grid gap-4">
            <p className="inline-flex w-fit items-center gap-2 rounded-full bg-white/10 px-4 py-1.5 text-sm font-medium text-white">
              <Film className="size-4 text-yellow" aria-hidden="true" /> Private screening
            </p>
            <h1 className="text-balance text-4xl font-bold leading-[1.08] tracking-tight text-white">
              Verify your email to open this screening
            </h1>
          </div>
          <div className="vx-rise">
            {sessionLost ? (
              <div
                role="status"
                className="mb-4 flex items-start gap-3 rounded-2xl border border-warning-text/40 bg-warning-soft px-4 py-3 text-sm text-warning-text"
              >
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <p>Your session ended. Verify your email again to keep watching.</p>
              </div>
            ) : null}
            <VerifyEmail token={token} sender="the sender" onVerified={onVerified} />
          </div>
        </div>
      </ViewerShell>
    );
  }
  const count = landing.itemCount;
  // Same card the room shows when the playlist is empty. A link with no videos gets this too.
  if (count === 0) {
    return (
      <ViewerShell privacyHref={`/s/${token}/privacy`}>
        <div className="grid flex-1 place-items-center px-6 pb-24">
          <div className="grid max-w-xl content-start gap-3 rounded-3xl border border-white/10 bg-white/5 p-8">
            <h1 className="text-3xl font-bold text-white">These videos are no longer available</h1>
            <p className="text-white/75">Ask {landing.sender.name} for an updated screening.</p>
          </div>
        </div>
      </ViewerShell>
    );
  }
  return (
    <ViewerShell privacyHref={`/s/${token}/privacy`}>
      <div className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 content-center gap-10 px-4 pb-12 sm:px-8 lg:grid-cols-[1.15fr_1fr] lg:items-center lg:gap-16 xl:px-12">
        <div className="vx-rise grid content-start gap-6">
          <p className="inline-flex w-fit items-center gap-2 rounded-full bg-white/10 px-4 py-1.5 text-sm font-medium text-white">
            <Film className="size-4 text-yellow" aria-hidden="true" /> Private screening
          </p>
          <h1 className="text-balance text-4xl font-bold leading-[1.08] tracking-tight text-white sm:text-5xl xl:text-6xl">
            {landing.sender.name} shared{' '}
            <span className="whitespace-nowrap text-yellow">
              {count} {count === 1 ? 'video' : 'videos'}
            </span>{' '}
            with you
          </h1>
          {landing.title ? (
            <p className="text-xl font-medium text-white/90">{landing.title}</p>
          ) : null}
          {landing.expiresAt !== null ? (
            <p className="flex items-center gap-2 text-sm text-white/75">
              <Clock className="size-4 shrink-0" aria-hidden="true" />
              Available until {formatLongDate(landing.expiresAt)}
            </p>
          ) : null}
          {landing.access?.limited ? (
            <p className="flex items-center gap-2 text-sm text-white/75">
              <Lock className="size-4 shrink-0" aria-hidden="true" />
              Limited to invited people and the organisations {landing.sender.name} chose
            </p>
          ) : null}
        </div>

        <div
          className="vx-rise relative mx-auto w-full max-w-md lg:mx-0 lg:justify-self-end"
          style={{ animationDelay: '80ms' }}
        >
          <Capsule
            size="md"
            tone="purple"
            className="-right-10 -top-8 -z-10 -rotate-12 opacity-30"
          />
          {sessionLost ? (
            <div
              role="status"
              className="mb-4 flex items-start gap-3 rounded-2xl border border-warning-text/40 bg-warning-soft px-4 py-3 text-sm text-warning-text"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <p>Your session ended. Verify your email again to keep watching.</p>
            </div>
          ) : null}
          <VerifyEmail token={token} sender={landing.sender.name} onVerified={onVerified} />
        </div>
      </div>
    </ViewerShell>
  );
}
