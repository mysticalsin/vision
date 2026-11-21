import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RequestOtpBody } from '@vision/core';
import { ArrowLeft, CircleAlert, MailCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Navigate, useSearchParams } from 'react-router';
import { SignInUnavailable } from '@/components/auth/SignInUnavailable';
import { Backdrop } from '@/components/brand/Backdrop';
import { Lockup } from '@/components/brand/Logo';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { OtpInput } from '@/components/ui/otp-input';
import { api, ApiError } from '@/lib/api';
import { safeNext, sectionsOf, useMe, type StaffUser } from '@/lib/auth';
import { useCountdown } from '@/lib/countdown';
import { useAuthProvider } from '@/lib/viewer';
import { ME_KEY } from '@/lib/query';

export const RESEND_AFTER_SECONDS = 30;
const PRIVACY_LINE = 'Your email address is only used to sign you in to Vision.';

type EmailForm = z.input<typeof RequestOtpBody>;
type EmailValues = z.output<typeof RequestOtpBody>;

function requestErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'rate_limited')
      return 'Too many requests. Wait a few minutes, then try again.';
    if (err.code === 'network') return err.message;
  }
  return 'We could not send a code. Try again.';
}

function verifyErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'rate_limited')
      return 'Too many attempts. Wait a few minutes, then request a new code.';
    if (err.code === 'network') return err.message;
    if (err.status === 400)
      return 'That code is not valid or has expired. Check it, or request a new one.';
  }
  return 'We could not check that code. Try again.';
}

function EmailStep({ onSent }: { onSent: (email: string) => void }) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<EmailForm, unknown, EmailValues>({
    resolver: zodResolver(RequestOtpBody),
    defaultValues: { email: '' },
  });
  const request = useMutation({
    mutationFn: (email: string) =>
      api<{ ok: true }>('/api/auth/otp/request', { method: 'POST', body: { email } }),
  });

  const submit = handleSubmit(({ email }) => {
    request.mutate(email, { onSuccess: () => onSent(email) });
  });
  const fieldError = errors.email ? 'Enter a valid work email address.' : null;

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-1 gap-6">
      <div>
        <h1 className="text-3xl text-white">Sign in to Vision</h1>
        <p className="mt-2 text-muted-foreground">
          Enter your work email and we will send you a code.
        </p>
      </div>
      <div>
        <Label htmlFor="email">Work email</Label>
        <Input
          id="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          placeholder="name@company.com"
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? 'email-error' : undefined}
          {...register('email')}
        />
        {fieldError ? (
          <p
            id="email-error"
            role="alert"
            className="mt-2 flex items-center gap-2 text-sm text-danger"
          >
            <CircleAlert className="size-4 shrink-0" aria-hidden="true" /> {fieldError}
          </p>
        ) : null}
      </div>
      {request.isError ? (
        <p role="alert" className="flex items-start gap-2 text-sm text-danger">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{' '}
          {requestErrorMessage(request.error)}
        </p>
      ) : null}
      <Button type="submit" size="lg" loading={request.isPending}>
        {request.isPending ? 'Sending code' : 'Send code'}
      </Button>
    </form>
  );
}

function CodeStep({ email, onBack }: { email: string; onBack: () => void }) {
  const client = useQueryClient();
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const { remaining, restart } = useCountdown(RESEND_AFTER_SECONDS);
  const otp = useRef<HTMLDivElement>(null);

  const verify = useMutation({
    mutationFn: (value: string) =>
      api<{ user: StaffUser }>('/api/auth/otp/verify', {
        method: 'POST',
        body: { email, code: value },
      }),
    // Setting the user is the sign-in: the route sees it and redirects to the destination.
    onSuccess: ({ user }) => client.setQueryData(ME_KEY, { ...user, sections: sectionsOf(user) }),
    onError: () => {
      setCode('');
      setShake((n) => n + 1);
      requestAnimationFrame(() => otp.current?.querySelector('input')?.focus());
    },
  });
  const resend = useMutation({
    mutationFn: () =>
      api<{ ok: true }>('/api/auth/otp/request', { method: 'POST', body: { email } }),
    onSuccess: () => {
      restart();
      setCode('');
      setNotice('We have sent a new code.');
      verify.reset();
    },
  });

  const complete = /^\d{6}$/.test(code);
  const submit = (value: string) => {
    if (!verify.isPending && /^\d{6}$/.test(value)) {
      setNotice(null);
      verify.mutate(value);
    }
  };

  useEffect(() => {
    if (resend.isError) setNotice(null);
  }, [resend.isError]);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit(code);
      }}
      noValidate
      className="grid grid-cols-1 gap-6"
    >
      <div>
        <h1 className="text-3xl text-white">Check your email</h1>
        <p className="mt-2 text-muted-foreground">
          If this address can use Vision, we&apos;ve sent a code.
        </p>
        <p className="mt-3 flex items-center gap-2 text-sm text-foreground">
          <MailCheck className="size-4 shrink-0 text-link" aria-hidden="true" />
          <span className="min-w-0 truncate">{email}</span>
        </p>
      </div>

      <div key={shake} ref={otp} className={shake > 0 ? 'vx-shake' : undefined}>
        <OtpInput
          value={code}
          onChange={setCode}
          onComplete={submit}
          disabled={verify.isPending}
          invalid={verify.isError}
          autoFocus
          label="Sign-in code"
          describedBy="code-status"
        />
      </div>

      <div id="code-status" className="min-h-6 text-sm" aria-live="polite">
        {verify.isPending ? <p className="text-muted-foreground">Checking your code</p> : null}
        {verify.isError ? (
          <p role="alert" className="flex items-start gap-2 text-danger">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{' '}
            {verifyErrorMessage(verify.error)}
          </p>
        ) : null}
        {resend.isError ? (
          <p role="alert" className="flex items-start gap-2 text-danger">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{' '}
            {requestErrorMessage(resend.error)}
          </p>
        ) : null}
        {notice && !verify.isError && !verify.isPending ? (
          <p className="text-success-text">{notice}</p>
        ) : null}
      </div>

      <Button type="submit" size="lg" loading={verify.isPending} disabled={!complete}>
        {verify.isPending ? 'Checking code' : 'Sign in'}
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <Button type="button" variant="ghost" size="sm" onClick={onBack} className="-ml-3">
          <ArrowLeft aria-hidden="true" /> Use a different email
        </Button>
        {remaining > 0 ? (
          <span className="text-muted-foreground">Resend code in {remaining} s</span>
        ) : (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={resend.isPending}
            onClick={() => resend.mutate()}
          >
            Resend code
          </Button>
        )}
      </div>
    </form>
  );
}

/** Cloudflare Access One-time PIN: Access emails and checks the code, then sends the browser back to /auth/staff. */
function AccessStep({ next, refused }: { next: string; refused: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-6">
      <div>
        <h1 className="text-3xl text-white">Sign in to Vision</h1>
        <p className="mt-2 text-muted-foreground">
          We&apos;ll email you a 6-digit code to confirm it&apos;s you.
        </p>
      </div>
      {refused ? (
        <p role="alert" className="flex items-start gap-2 text-sm text-danger">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> This email address
          cannot use Vision. Use your work email, or ask an administrator for access.
        </p>
      ) : null}
      <Button
        type="button"
        size="lg"
        onClick={() => window.location.assign(`/auth/staff?next=${encodeURIComponent(next)}`)}
      >
        Sign in with email code
      </Button>
    </div>
  );
}

export default function SignInPage() {
  const [params] = useSearchParams();
  const me = useMe();
  const [email, setEmail] = useState<string | null>(null);
  const { provider, retry, retrying } = useAuthProvider();

  if (me.data) return <Navigate to={safeNext(params.get('next'))} replace />;

  return (
    <Backdrop>
      <header className="px-6 py-8 sm:px-12">
        <Lockup tone="white" />
      </header>
      <main
        id="main"
        className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 items-center gap-12 px-6 pb-16 sm:px-12 lg:grid-cols-[1.2fr_1fr] lg:gap-16"
      >
        <div className="vx-rise hidden lg:block">
          <p className="text-balance text-5xl font-bold leading-[1.05] tracking-tight text-white xl:text-6xl">
            Every Mantu video.
            <br />
            <span className="text-yellow">One secure place.</span>
          </p>
          <p className="mt-6 max-w-md text-balance text-xl text-white/75">
            Find, watch and share the work we are proud of.
          </p>
        </div>

        <div
          className="vx-rise mx-auto w-full max-w-md lg:mx-0 lg:justify-self-end"
          style={
            window.matchMedia('(prefers-reduced-motion: reduce)').matches
              ? undefined
              : { animationDelay: '80ms' }
          }
        >
          {params.get('link') === 'expired' ? (
            <div
              role="alert"
              className="mb-4 flex items-start gap-3 rounded-2xl border border-warning-text/40 bg-warning-soft px-4 py-3 text-sm text-warning-text"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <p>
                This sign-in link has expired or was already used. Enter your email to get a code
                instead.
              </p>
            </div>
          ) : null}
          <div className="rounded-3xl border border-white/10 bg-card/90 p-7 shadow-pop backdrop-blur-xl sm:p-9">
            {provider === undefined ? (
              <p role="status" className="text-muted-foreground">
                Loading
              </p>
            ) : provider === 'unavailable' ? (
              <SignInUnavailable onRetry={retry} retrying={retrying} />
            ) : provider === 'cloudflare-access' ? (
              <AccessStep
                next={safeNext(params.get('next'))}
                refused={params.get('error') === 'not_allowed'}
              />
            ) : email === null ? (
              <EmailStep onSent={setEmail} />
            ) : (
              <CodeStep email={email} onBack={() => setEmail(null)} />
            )}
            <p className="mt-8 border-t border-border pt-5 text-xs leading-relaxed text-muted-foreground">
              {PRIVACY_LINE}
            </p>
          </div>
        </div>
      </main>
    </Backdrop>
  );
}
