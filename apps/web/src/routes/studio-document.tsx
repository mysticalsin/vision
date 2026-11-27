import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { useQuery, useQueryClient } from '@tanstack/react-query';

interface DocumentDetail {
  document: {
    id: string;
    title: string;
    fileType: string;
    byteSize: number;
    filename: string;
  };
  shares: {
    id: string;
    expiresAt: number | null;
    revokedAt: number | null;
    download: boolean;
    watermark: boolean;
    passwordRequired: boolean;
    opens: number;
  }[];
}

export default function StudioDocumentPage() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const [days, setDays] = useState(7);
  const [recipients, setRecipients] = useState('');
  const [password, setPassword] = useState('');
  const [download, setDownload] = useState(false);
  const [watermark, setWatermark] = useState(false);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const detail = useQuery({
    queryKey: ['studio', 'documents', id],
    queryFn: ({ signal }) => api<DocumentDetail>(`/api/studio/documents/${id}`, { signal }),
  });

  async function send(event: FormEvent) {
    event.preventDefault();
    setError('');
    const list = recipients
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    try {
      const created = await api<{ url: string }>(`/api/studio/documents/${id}/shares`, {
        method: 'POST',
        body: {
          recipients: list,
          expiresInDays: days,
          password,
          download,
          watermark,
        },
      });
      setLink(created.url);
      await client.invalidateQueries({ queryKey: ['studio', 'documents', id] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the link');
    }
  }

  async function copyAgain(shareId: string) {
    const body = await api<{ url: string }>(`/api/studio/shares/${shareId}/link`);
    await navigator.clipboard.writeText(body.url);
    setLink(body.url);
  }

  async function revoke(shareId: string) {
    await api(`/api/studio/shares/${shareId}/revoke`, { method: 'POST', body: {} });
    await client.invalidateQueries({ queryKey: ['studio', 'documents', id] });
  }

  const document = detail.data?.document;

  return (
    <>
      <PageHeader
        title={document?.title ?? 'Document'}
        actions={
          <Button variant="secondary" asChild>
            <Link to="/studio/documents">Documents</Link>
          </Button>
        }
      />
      {document ? (
        <p className="mb-6 text-sm text-muted-foreground">
          {document.filename} · {document.fileType.toUpperCase()} · {formatBytes(document.byteSize)}
        </p>
      ) : null}
      <form className="grid max-w-lg gap-4" onSubmit={(event) => void send(event)}>
        <label className="grid gap-2 text-sm">
          Recipients
          <Input
            value={recipients}
            onChange={(event) => setRecipients(event.target.value)}
            placeholder="ada@customer.com"
          />
        </label>
        <label className="grid gap-2 text-sm">
          Expires in days
          <Input
            type="number"
            min={1}
            max={366}
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
          />
        </label>
        <label className="grid gap-2 text-sm">
          Password
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
        </label>
        <label className="flex items-center justify-between text-sm">
          Download
          <Switch checked={download} onCheckedChange={setDownload} />
        </label>
        <label className="flex items-center justify-between text-sm">
          Watermark
          <Switch checked={watermark} onCheckedChange={setWatermark} />
        </label>
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <Button type="submit">Create link</Button>
      </form>
      {link ? (
        <p className="mt-4 break-all text-sm">
          <a href={link}>{link}</a>
        </p>
      ) : null}
      {detail.data && detail.data.shares.length > 0 ? (
        <ul className="mt-8 divide-y divide-border rounded-2xl border border-border">
          {detail.data.shares.map((share) => (
            <li
              key={share.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <span className="text-sm">
                {share.opens} {share.opens === 1 ? 'open' : 'opens'}
                {share.revokedAt ? ' · revoked' : ''}
              </span>
              <span className="flex gap-2">
                <Button variant="secondary" type="button" onClick={() => void copyAgain(share.id)}>
                  Copy link
                </Button>
                {share.revokedAt ? null : (
                  <Button variant="danger" type="button" onClick={() => void revoke(share.id)}>
                    Revoke
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
