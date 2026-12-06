import { useState } from 'react';
import { useParams } from 'react-router';
import { DocumentFilePanel } from '@/components/documents/DocumentFilePanel';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, ApiError } from '@/lib/api';
import { documentFileFacts } from '@/lib/document-file';
import { usePublicDocument, type PublicDocument } from '@/lib/documents';
import { isStatus, useAuthProvider } from '@/lib/viewer';

function fileHref(token: string, inline: boolean): string {
  const path = `/api/public/files/${encodeURIComponent(token)}/file`;
  return inline ? `${path}?disposition=inline` : path;
}

function OpenFile({ token, doc }: { token: string; doc: PublicDocument }) {
  const title = doc.title.trim();
  const named = title !== '' && title !== doc.filename;
  const facts = documentFileFacts({
    filename: doc.filename,
    contentType: doc.contentType,
    size: doc.size,
  });
  return (
    <ViewerShell>
      <div className="mx-auto grid w-full max-w-xl flex-1 content-center gap-6 px-4 pb-16">
        {named ? <h1 className="text-balance text-4xl font-bold text-white">{title}</h1> : null}
        <DocumentFilePanel
          filename={doc.filename}
          contentType={doc.contentType}
          size={doc.size}
          tone="dark"
          level={named ? 2 : 1}
          actions={
            <>
              {facts.preview ? (
                <Button asChild>
                  <a href={fileHref(token, true)} target="_blank" rel="noreferrer">
                    Preview
                  </a>
                </Button>
              ) : null}
              <Button variant={facts.preview ? 'secondary' : 'primary'} asChild>
                <a href={fileHref(token, false)}>Download</a>
              </Button>
            </>
          }
        />
        {doc.message ? <p className="whitespace-pre-wrap text-white/80">{doc.message}</p> : null}
      </div>
    </ViewerShell>
  );
}

function Verify({ token, onVerified }: { token: string; onVerified: () => Promise<void> }) {
  const { provider } = useAuthProvider();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const failed = new URLSearchParams(window.location.search).get('error') === 'verify';

  const requestCode = async () => {
    setPending(true);
    setProblem(null);
    try {
      await api(`/api/public/files/${encodeURIComponent(token)}/otp/request`, {
        method: 'POST',
        body: { email },
      });
      setSent(email);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'Could not send a code.');
    } finally {
      setPending(false);
    }
  };

  const verify = async () => {
    if (!sent) return;
    setPending(true);
    setProblem(null);
    try {
      await api(`/api/public/files/${encodeURIComponent(token)}/otp/verify`, {
        method: 'POST',
        body: { email: sent, code },
      });
      await onVerified();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'Could not verify that code.');
    } finally {
      setPending(false);
    }
  };

  return (
    <ViewerShell>
      <div className="mx-auto grid w-full max-w-md flex-1 content-center gap-6 px-4 pb-16">
        <h1 className="text-balance text-4xl font-bold text-white">
          Verify your email to open this file
        </h1>
        {provider === 'cloudflare-access' ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              window.location.assign(`/auth/s/d/${encodeURIComponent(token)}`);
            }}
          >
            <p className="text-white/75">
              You&apos;ll get a 6-digit code by email to confirm it&apos;s you.
            </p>
            {failed ? (
              <p className="text-sm text-danger">We could not verify your email. Try again.</p>
            ) : null}
            <Button type="submit">Verify my email</Button>
          </form>
        ) : sent === null ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void requestCode();
            }}
          >
            <label className="grid gap-2 text-sm text-white" htmlFor="doc-email">
              Email
              <Input
                id="doc-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            {problem ? <p className="text-sm text-danger">{problem}</p> : null}
            <Button type="submit" loading={pending}>
              Send code
            </Button>
          </form>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void verify();
            }}
          >
            <label className="grid gap-2 text-sm text-white" htmlFor="doc-code">
              Code for {sent}
              <Input
                id="doc-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
            {problem ? <p className="text-sm text-danger">{problem}</p> : null}
            <Button type="submit" loading={pending}>
              Open the file
            </Button>
          </form>
        )}
      </div>
    </ViewerShell>
  );
}

/** `/files/:token`. A public link shows the file. An email-gated link asks for the same confirmation as a screening. */
export default function FileSharePage() {
  const { token = '' } = useParams();
  const doc = usePublicDocument(token);
  if (doc.data) return <OpenFile token={token} doc={doc.data} />;
  if (doc.isError && isStatus(doc.error, 410)) {
    return (
      <ViewerShell>
        <div className="grid flex-1 place-items-center px-6 pb-16 text-center">
          <h1 className="text-4xl font-bold text-white">This link has ended</h1>
        </div>
      </ViewerShell>
    );
  }
  if (doc.isError && !isStatus(doc.error, 401)) {
    return (
      <ViewerShell>
        <div className="grid flex-1 place-items-center px-6 pb-16 text-center">
          <h1 className="text-4xl font-bold text-white">We could not open this file</h1>
          <Button className="mt-4" onClick={() => void doc.refetch()}>
            Try again
          </Button>
        </div>
      </ViewerShell>
    );
  }
  if (doc.isPending && !doc.isError) {
    return (
      <ViewerShell>
        <p role="status" className="grid flex-1 place-items-center text-white/70">
          Loading
        </p>
      </ViewerShell>
    );
  }
  return (
    <Verify
      token={token}
      onVerified={async () => {
        const result = await doc.refetch();
        if (result.isError) throw result.error;
      }}
    />
  );
}
