import { Button } from '@/components/ui/button';
import { useConsentChoice, type ViewerConsent } from '@/lib/viewer';

/**
 * The optional-analytics choice. Accept and reject carry equal weight and nothing is pre-selected; watching and
 * questions work either way. Until a choice is made, nothing optional is reported.
 */
export function ConsentChoice({
  token,
  consent,
  senderName,
}: {
  token: string;
  consent: ViewerConsent;
  senderName: string;
}) {
  const choose = useConsentChoice(token);
  if (!consent.required) return null;
  const pick = (analytics: boolean) =>
    choose.mutate({ analytics, policyVersion: consent.policyVersion });
  // A saved choice stays changeable. One button, the opposite of the current choice, and no second explanation.
  if (consent.analytics !== null) {
    const next = !consent.analytics;
    return (
      <div className="grid justify-start gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={choose.isPending}
          onClick={() => pick(next)}
        >
          {consent.analytics ? 'Withdraw' : 'Allow'}
        </Button>
        {choose.isError ? (
          <p role="alert" className="text-sm text-danger">
            Your choice was not saved.
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <section
      aria-labelledby="consent-title"
      className="grid gap-3 rounded-3xl border border-yellow/40 bg-white/5 p-5 backdrop-blur"
    >
      <h2 id="consent-title" className="text-lg font-medium text-white">
        Share how you watch?
      </h2>
      <p className="text-sm text-white/80">
        With your permission, {senderName} sees which videos you opened and how far you watched.
        Saying no changes nothing else: you can still watch every video and ask questions. You can
        withdraw this at any time.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Button
          type="button"
          variant="secondary"
          loading={choose.isPending && choose.variables?.analytics === false}
          onClick={() => pick(false)}
        >
          No, thanks
        </Button>
        <Button
          type="button"
          variant="secondary"
          loading={choose.isPending && choose.variables?.analytics === true}
          onClick={() => pick(true)}
        >
          Allow
        </Button>
      </div>
      {choose.isError ? (
        <p role="alert" className="text-sm text-danger">
          Your choice was not saved. Nothing optional is recorded until it is.
        </p>
      ) : null}
    </section>
  );
}
