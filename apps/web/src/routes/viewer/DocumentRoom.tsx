import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { DocumentView, type DocumentGrant } from '@/components/documents/DocumentView';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { ApiError, api } from '@/lib/api';
import { viewerBase, type Landing } from '@/lib/viewer';
import { ScreeningEnded } from './ScreeningEnded';
import { ScreeningLanding } from './ScreeningLanding';

type Active = Extract<Landing, { state: 'active' }>;

function passwordRequired(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code === 'forbidden' &&
    (error.details as { reason?: string } | undefined)?.reason === 'password_required'
  );
}

/** A document link: the same email step as a screening, then the file in the browser. */
export function DocumentRoom({ token, landing }: { token: string; landing: Active }) {
  const [grant, setGrant] = useState<DocumentGrant | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [ended, setEnded] = useState(false);
  const [checked, setChecked] = useState(false);

  const openGrant = useCallback(async () => {
    const body = await api<DocumentGrant>(`${viewerBase(token)}/document-grant`, {
      method: 'POST',
    });
    setGrant(body);
    setNeedsPassword(false);
    setError('');
  }, [token]);

  const refresh = useCallback(async () => {
    try {
      await openGrant();
    } catch (err) {
      setGrant(null);
      if (err instanceof ApiError && err.status === 410) setEnded(true);
      else if (passwordRequired(err)) setNeedsPassword(true);
      else if (!(err instanceof ApiError && err.status === 401)) setError('Could not open');
    } finally {
      setChecked(true);
    }
  }, [openGrant]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function unlock(event: FormEvent) {
    event.preventDefault();
    setError('');
    try {
      await api(`${viewerBase(token)}/password`, { method: 'POST', body: { password } });
      await openGrant();
    } catch {
      setError('Invalid password');
    }
  }

  if (ended) return <ScreeningEnded token={token} />;
  if (!checked) {
    return (
      <ViewerShell>
        <p className="sr-only">Loading document</p>
      </ViewerShell>
    );
  }
  if (!grant && !needsPassword) {
    return (
      <ScreeningLanding
        token={token}
        landing={landing}
        sessionLost={false}
        onVerified={async () => {
          await refresh();
        }}
      />
    );
  }
  return (
    <ViewerShell>
      <div className="mx-auto grid w-full max-w-5xl gap-6 px-4 py-8">
        <h1 className="text-3xl text-white">{grant?.filename ?? landing.title}</h1>
        {error ? <p className="text-sm text-red-200">{error}</p> : null}
        {needsPassword && !grant ? (
          <form className="grid max-w-sm gap-3" onSubmit={(event) => void unlock(event)}>
            <label className="grid gap-2 text-sm text-white">
              Password
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <Button type="submit">Continue</Button>
          </form>
        ) : null}
        {grant ? <DocumentView grant={grant} /> : null}
      </div>
    </ViewerShell>
  );
}
