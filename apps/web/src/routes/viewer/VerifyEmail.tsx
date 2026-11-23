import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { ACCESS_LIMITED, VIEWER_CODE_REQUESTED, ViewerRequestOtpBody } from '@vision/core';
import { ArrowLeft, CircleAlert, MailCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { SignInUnavailable } from '@/components/auth/SignInUnavailable';
import { PrivacyNoticeShort } from '@/components/viewer/PrivacyNotice';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { OtpInput } from '@/components/ui/otp-input';
import { api, ApiError } from '@/lib/api';
import { useCountdown } from '@/lib/countdown';
import {
  formatWait,
  retryAfterSeconds,
  useAuthProvider,
  useViewerMeta,
  viewerBase,
} from '@/lib/viewer';

export const RESEND_AFTER_SECONDS = 30;

type EmailForm = z.input<typeof ViewerRequestOtpBody>;
type EmailValues = z.output<typeof ViewerRequestOtpBody>;

const wait = (err: unknown) => {
  const seconds = retryAfterSeconds(err);
  return seconds === undefined ? 'in a few minutes' : `in ${formatWait(seconds)}`;
};

// Shown wherever the server refuses a verified address: it must not say why, or that a lock exists.
const REFUSED =
  'We could not open this screening for that address. Check the address you used, or ask the person who shared it.';

function Notice({
  sender,
  token,
  retentionMonths,
}: {
  sender: string;
  token: string;
  retentionMonths: number | null;
}) {
  return (
    <PrivacyNoticeShort
      sender={sender}
      fullHref={`/s/${token}/privacy`}
      retentionMonths={retentionMonths}
    />
  );
}

function accessLimited(err: ApiError): boolean {
  return (
    err.status === 403 &&
    (err.details as { reason?: unknown } | undefined)?.reason === ACCESS_LIMITED
  );
}

function requestErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'rate_limited')
      return `Too many codes have been requested. You can ask for another ${wait(err)}.`;
    if (err.code === 'network') return err.message;
    if (accessLimited(err)) return REFUSED;
  }
  return 'We could not send a code. Try again.';
}

function verifyErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'rate_limited') return `Too many attempts. You can try again ${wait(err)}.`;
    if (err.code === 'network') return err.message;
    if (err.status === 400)
      return 'That code is not valid or has expired. Check it, or request a new one.';
    if (err.status === 401)
      return 'Your browser did not keep the sign-in. Allow cookies for this site, then try again.';
    if (accessLimited(err)) return REFUSED;
  }
  return 'We could not check that code. Try again.';
}

const ErrorLine = ({ children }: { children: string }) => (
  <p role="alert" className="flex items-start gap-2 text-sm text-danger">
    <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {children}
  </p>
);

interface StepProps {
  token: string;
}

function EmailStep({
  token,
  sender,
  initialEmail,
  onSent,
  retentionMonths,
}: StepProps & {
  sender: string;
  initialEmail: string;
  onSent: (email: string) => void;
  retentionMonths: number | null;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<EmailForm, unknown, EmailValues>({
    resolver: zodResolver(ViewerRequestOtpBody),
    defaultValues: { email: initialEmail },
  });
  const request = useMutation({
    mutationFn: (email: string) =>
      api<{ ok: true }>(`${viewerBase(token)}/otp/request`, { method: 'POST', body: { email } }),
  });
  const submit = handleSubmit(({ email }) => {
    request.mutate(email, { onSuccess: () => onSent(email) });
  });
  const fieldError = errors.email ? 'Enter a valid email address.' : null;

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-1 gap-6">
      <div>
        <h2 className="text-2xl font-bold text-white">Watch the screening</h2>
        <p className="mt-2 text-muted-foreground">
          Enter the email address this screening was sent to — or yours, if it was forwarded to you.
          We&apos;ll send a 6-digit code.
        </p>
      </div>
      <div>
        <Label htmlFor="viewer-email">Email address</Label>
        <Input
          id="viewer-email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="name@company.com"
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? 'viewer-email-error' : undefined}
          {...register('email')}
        />
        {fieldError ? (
          <p
            id="viewer-email-error"
            role="alert"
            className="mt-2 flex items-center gap-2 text-sm text-danger"
          >
            <CircleAlert className="size-4 shrink-0" aria-hidden="true" /> {fieldError}
          </p>
        ) : null}
      </div>
      {request.isError ? <ErrorLine>{requestErrorMessage(request.error)}</ErrorLine> : null}
      <Button type="submit" size="lg" loading={request.isPending}>
        {request.isPending ? 'Sending code' : 'Send code'}
      </Button>
      <div className="border-t border-white/10 pt-5">
        <Notice sender={sender} token={token} retentionMonths={retentionMonths} />
      </div>
    </form>
  );
}

function CodeStep({
  token,
  email,
  onBack,
  onVerified,
}: StepProps & {
  email: string;
  onBack: () => void;
  onVerified: () => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const { remaining, restart } = useCountdown(RESEND_AFTER_SECONDS);
  const otp = useRef<HTMLDivElement>(null);

  const verify = useMutation({
    mutationFn: (value: string) =>
      api<{ ok: true }>(`${viewerBase(token)}/otp/verify`, {
        method: 'POST',
        body: { email, code: value },
      }),
    // The room replaces this page once the playlist has loaded: stay "checking" until then.
    onSuccess: () => onVerified(),
    onError: () => {
      setCode('');
      setShake((n) => n + 1);
      requestAnimationFrame(() => otp.current?.querySelector('input')?.focus());
    },
  });
  const resend = useMutation({
    mutationFn: () =>
      api<{ ok: true }>(`${viewerBase(token)}/otp/request`, { method: 'POST', body: { email } }),
    onSuccess: () => {
      restart();
      setCode('');
      setNotice('If this address can view this link, a new code is on its way.');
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
        <h2 className="text-2xl font-bold text-white">Enter your code</h2>
        <p className="mt-2 text-muted-foreground">{VIEWER_CODE_REQUESTED}</p>
        <p className="mt-2 flex items-center gap-2 text-sm text-foreground">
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
          label="Screening code"
          describedBy="viewer-code-status"
        />
      </div>

      <div id="viewer-code-status" className="min-h-6 text-sm" aria-live="polite">
        {verify.isPending ? <p className="text-muted-foreground">Checking your code</p> : null}
        {verify.isError ? <ErrorLine>{verifyErrorMessage(verify.error)}</ErrorLine> : null}
        {resend.isError ? <ErrorLine>{requestErrorMessage(resend.error)}</ErrorLine> : null}
        {notice && !verify.isError && !verify.isPending ? (
          <p className="text-success-text">{notice}</p>
        ) : null}
      </div>

      <Button type="submit" size="lg" loading={verify.isPending} disabled={!complete}>
        {verify.isPending ? 'Checking code' : 'Watch now'}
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

export interface VerifyEmailProps {
  token: string;
  sender: string;
  /** Resolves once the playlist has been asked for after a correct code; rejects when the browser kept no session. */
  onVerified: () => Promise<void>;
}

/** Cloudflare Access One-time PIN: Access emails and checks the code, then sends the browser to /auth/s/:token. */
function AccessVerify({
  token,
  sender,
  retentionMonths,
}: {
  token: string;
  sender: string;
  retentionMonths: number | null;
}) {
  const error = new URLSearchParams(window.location.search).get('error');
  const failed = error === 'verify';
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        window.location.assign(`/auth/s/${encodeURIComponent(token)}`);
      }}
      className="grid grid-cols-1 gap-6"
    >
      <div>
        <h2 className="text-2xl font-bold text-white">Watch the screening</h2>
        <p className="mt-2 text-muted-foreground">
          You&apos;ll get a 6-digit code by email to confirm it&apos;s you.
        </p>
      </div>
      {failed ? <ErrorLine>We could not verify your email. Try again.</ErrorLine> : null}
      {error === 'access' ? <ErrorLine>{REFUSED}</ErrorLine> : null}
      <Button type="submit" size="lg">
        Verify my email
      </Button>
      <div className="border-t border-white/10 pt-5">
        <Notice sender={sender} token={token} retentionMonths={retentionMonths} />
      </div>
    </form>
  );
}

/** The glass card of the landing page: email, then the six-digit code (or one button when Cloudflare Access sends it). */
export function VerifyEmail({ token, sender, onVerified }: VerifyEmailProps) {
  const { provider, retry, retrying } = useAuthProvider();
  const meta = useViewerMeta();
  const retentionMonths = meta.data?.retentionMonths ?? null;
  const [email, setEmail] = useState<string | null>(null);
  // "Use a different email" brings the last address back to edit, not an empty field.
  const [last, setLast] = useState('');
  return (
    <div className="rounded-3xl border border-white/10 bg-card/90 p-6 shadow-pop backdrop-blur-xl sm:p-9">
      {provider === undefined ? (
        <p role="status" className="text-muted-foreground">
          Loading
        </p>
      ) : provider === 'unavailable' ? (
        <div className="grid gap-6">
          <SignInUnavailable onRetry={retry} retrying={retrying} />
          <div className="border-t border-white/10 pt-5">
            <Notice sender={sender} token={token} retentionMonths={retentionMonths} />
          </div>
        </div>
      ) : provider === 'cloudflare-access' ? (
        <AccessVerify token={token} sender={sender} retentionMonths={retentionMonths} />
      ) : email === null ? (
        <EmailStep
          token={token}
          sender={sender}
          initialEmail={last}
          retentionMonths={retentionMonths}
          onSent={(value) => {
            setLast(value);
            setEmail(value);
          }}
        />
      ) : (
        <CodeStep
          token={token}
          email={email}
          onBack={() => setEmail(null)}
          onVerified={onVerified}
        />
      )}
    </div>
  );
}
