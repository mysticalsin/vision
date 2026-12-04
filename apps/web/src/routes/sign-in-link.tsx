import { BASE64URL_256BIT } from '@vision/core';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router';
import { Backdrop } from '@/components/brand/Backdrop';
import { Lockup } from '@/components/brand/Logo';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';

/**
 * Confirm step for an admin sign-in link. Opening the emailed URL only lands here.
 * The link is spent when this button POSTs, with the same `X-Vision-Request` header as every other write.
 */
export default function SignInLinkPage() {
  const { token } = useParams();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!token || !BASE64URL_256BIT.test(token)) {
    return <Navigate to="/sign-in?link=expired" replace />;
  }

  const confirm = async () => {
    setError(null);
    setPending(true);
    try {
      await api(`/api/auth/link/${encodeURIComponent(token)}`, { method: 'POST' });
      window.location.assign('/');
    } catch (err) {
      // A cross-site rejection or a network failure leaves the link unused, so stay on the page.
      if (err instanceof ApiError && (err.status === 403 || err.code === 'network')) {
        setPending(false);
        setError(
          err.code === 'network'
            ? err.message
            : 'Could not sign in from this page. Open the link again.',
        );
        return;
      }
      window.location.assign('/sign-in?link=expired');
    }
  };

  return (
    <Backdrop>
      <header className="px-6 py-8 sm:px-12">
        <Lockup tone="white" />
      </header>
      <main
        id="main"
        className="mx-auto grid w-full max-w-md flex-1 items-center px-6 pb-16 sm:px-12"
      >
        <div className="rounded-3xl border border-white/10 bg-card/90 p-7 shadow-pop backdrop-blur-xl sm:p-9">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending) void confirm();
            }}
            className="grid grid-cols-1 gap-6"
          >
            <div>
              <h1 className="text-3xl text-white">Sign in to Vision</h1>
              <p className="mt-2 text-muted-foreground">
                This sign-in link is single-use. Opening the email does not use it. Continue to sign
                in.
              </p>
            </div>
            {error ? (
              <p role="alert" className="flex items-start gap-2 text-sm text-danger">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {error}
              </p>
            ) : null}
            <Button type="submit" size="lg" loading={pending}>
              {pending ? 'Signing in' : 'Continue and sign in'}
            </Button>
          </form>
        </div>
      </main>
    </Backdrop>
  );
}
