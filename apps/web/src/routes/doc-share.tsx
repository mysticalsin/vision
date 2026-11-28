import { landingOfficeDocument, shareOffer, type ComposedPage } from '@vision/core';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { CustomerLanding } from '@/components/landings/CustomerLanding';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import '@/styles/landings.css';

type Title = {
  title: string;
  page: string;
  passwordRequired: boolean;
  signIn: 'otp' | 'cloudflare-access';
};

type Ready = { page: ComposedPage; download: boolean; watermark: string | null };

/** A shared landing document. A dead link says only that it is not found. */
export default function DocSharePage() {
  const { token = '' } = useParams();
  const [boundToken, setBoundToken] = useState<string | null>(null);
  const [title, setTitle] = useState<Title | null | undefined>(undefined);
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [step, setStep] = useState<'email' | 'code' | 'password' | 'ready'>('email');
  const [ready, setReady] = useState<Ready | null>(null);
  const [error, setError] = useState('');
  const [codePending, setCodePending] = useState(false);
  const [passwordPending, setPasswordPending] = useState(false);
  const [verifyPending, setVerifyPending] = useState(false);
  const sendingCode = useRef(false);
  const sendingPassword = useRef(false);
  const verifying = useRef(false);

  useEffect(() => {
    let live = true;
    setEmail('');
    setSentTo('');
    setCode('');
    setPassword('');
    setError('');
    void (async () => {
      let found: Title;
      try {
        found = await api<Title>(`/api/public/d/${token}`);
      } catch {
        if (!live) return;
        setTitle(null);
        setReady(null);
        setStep('email');
        setBoundToken(token);
        return;
      }
      if (!live) return;
      try {
        const body = await api<Ready>(`/api/public/d/${token}/view`);
        if (!live) return;
        setTitle(found);
        setReady(body);
        setStep('ready');
        setError('');
        setBoundToken(token);
      } catch (err) {
        if (!live) return;
        setTitle(found);
        setReady(null);
        setStep(err instanceof ApiError && err.status === 403 ? 'password' : 'email');
        setBoundToken(token);
      }
    })();
    return () => {
      live = false;
    };
  }, [token]);

  function sendCode() {
    if (sendingCode.current || verifying.current) return;
    sendingCode.current = true;
    setCodePending(true);
    setError('');
    void api(`/api/public/d/${token}/otp/request`, { method: 'POST', body: { email } })
      .then(() => {
        setSentTo(email);
        setCode('');
        setStep('code');
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Could not send a code');
      })
      .finally(() => {
        sendingCode.current = false;
        setCodePending(false);
      });
  }

  async function loadView() {
    try {
      const body = await api<Ready>(`/api/public/d/${token}/view`);
      setReady(body);
      setStep('ready');
      setError('');
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setStep('password');
      else setError(err instanceof Error ? err.message : 'Not found');
    }
  }

  if (boundToken !== token || title === undefined) {
    return (
      <main className="story-status">
        <p role="status">Loading</p>
      </main>
    );
  }
  if (!title) {
    return (
      <main className="story-status">
        <h1>Not found</h1>
      </main>
    );
  }
  if (ready && step === 'ready') {
    const shared = landingOfficeDocument(ready.page, ready.watermark);
    const files = shareOffer({
      token,
      download: ready.download,
      videos: ready.page.videos,
    }).documents;
    return (
      <CustomerLanding
        slug={ready.page.slug}
        page={ready.page}
        watermark={ready.watermark}
        extra={
          <section className="story-wrap story-section" aria-labelledby="shared-document">
            <h2 id="shared-document">Document</h2>
            <h3>{shared.title}</h3>
            <p>{shared.companyLabel}</p>
            {shared.sections.map((section) => (
              <div key={section.id} className="grid gap-2">
                <h3>{section.label}</h3>
                <p className="whitespace-pre-wrap">{section.value}</p>
              </div>
            ))}
            {shared.images.map((image) => (
              <figure key={image.id} className="grid gap-2">
                <img src={image.name} alt={image.name} />
              </figure>
            ))}
            {shared.videos.map((video) => (
              <figure key={video.id} className="grid gap-2">
                <video src={video.name} controls playsInline aria-label={video.name} />
              </figure>
            ))}
            {files.length > 0 ? (
              <p>
                {files.map((file, index) => (
                  <span key={file.href}>
                    {index > 0 ? ' · ' : null}
                    <a href={file.href} data-offer="document">
                      {file.label}
                    </a>
                  </span>
                ))}
              </p>
            ) : null}
          </section>
        }
      />
    );
  }
  return (
    <main className="story-status">
      <form
        className="grid w-full max-w-md gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError('');
          if (title.signIn === 'cloudflare-access' && step !== 'password') return;
          if (step === 'password') {
            if (sendingPassword.current) return;
            sendingPassword.current = true;
            setPasswordPending(true);
            void api(`/api/public/d/${token}/password`, { method: 'POST', body: { password } })
              .then(() => loadView())
              .catch((err: unknown) => {
                setError(err instanceof Error ? err.message : 'That password is not right');
              })
              .finally(() => {
                sendingPassword.current = false;
                setPasswordPending(false);
              });
            return;
          }
          if (step === 'email') {
            sendCode();
            return;
          }
          if (!/^\d{6}$/.test(code)) {
            setError('Enter the 6-digit code.');
            return;
          }
          if (verifying.current) return;
          verifying.current = true;
          setVerifyPending(true);
          void api(`/api/public/d/${token}/otp/verify`, {
            method: 'POST',
            body: { email, code },
          })
            .then(() => loadView())
            .catch((err: unknown) => {
              setError(err instanceof Error ? err.message : 'That code is invalid or expired');
            })
            .finally(() => {
              verifying.current = false;
              setVerifyPending(false);
            });
        }}
      >
        <h1 className="text-2xl">{title.title}</h1>
        {title.signIn === 'cloudflare-access' ? (
          <p>The landing page needs no sign-in. A proposal or a personalized presentation does.</p>
        ) : null}
        {title.signIn === 'otp' && step !== 'password' ? (
          <>
            <label className="grid gap-1 text-sm" htmlFor="doc-email">
              Email
              <input
                id="doc-email"
                className="h-12 rounded-xl border px-4"
                type="email"
                required
                disabled={verifyPending}
                value={email}
                onChange={(event) => {
                  if (verifying.current) return;
                  const next = event.target.value;
                  setEmail(next);
                  if (step === 'code' && next !== sentTo) {
                    setCode('');
                    setStep('email');
                  }
                }}
              />
            </label>
            {step === 'code' ? (
              <>
                <label className="grid gap-1 text-sm" htmlFor="doc-code">
                  Code
                  <input
                    id="doc-code"
                    className="h-12 rounded-xl border px-4"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    disabled={verifyPending}
                    value={code}
                    aria-invalid={error === 'Enter the 6-digit code.' ? true : undefined}
                    aria-describedby={
                      error === 'Enter the 6-digit code.' ? 'doc-code-error' : undefined
                    }
                    onChange={(event) => {
                      const next = event.target.value;
                      setCode(next);
                      if (/^\d{6}$/.test(next)) setError('');
                    }}
                  />
                </label>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={sendCode}
                  disabled={codePending || verifyPending}
                >
                  Send a new code
                </Button>
              </>
            ) : null}
          </>
        ) : null}
        {step === 'password' ? (
          <label className="grid gap-1 text-sm" htmlFor="doc-password">
            Password
            <input
              id="doc-password"
              className="h-12 rounded-xl border px-4"
              type="password"
              required
              value={password}
              aria-invalid={error === 'That password is not right' ? true : undefined}
              aria-describedby={
                error === 'That password is not right' ? 'doc-password-error' : undefined
              }
              onChange={(event) => {
                setPassword(event.target.value);
                if (error === 'That password is not right') setError('');
              }}
            />
          </label>
        ) : null}
        {error ? (
          <p
            id={
              error === 'Enter the 6-digit code.'
                ? 'doc-code-error'
                : error === 'That password is not right'
                  ? 'doc-password-error'
                  : undefined
            }
            role="alert"
            className="text-sm text-danger"
          >
            {error}
          </p>
        ) : null}
        {title.signIn === 'otp' || step === 'password' ? (
          <Button type="submit" disabled={codePending || passwordPending || verifyPending}>
            {step === 'email' ? 'Send a code' : 'Open'}
          </Button>
        ) : title.page ? (
          <Button asChild>
            <a href={`/for/${title.page}`}>Landing page</a>
          </Button>
        ) : null}
      </form>
    </main>
  );
}
