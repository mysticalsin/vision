import { FileText } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ApiError, api } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { useQuery, useQueryClient } from '@tanstack/react-query';

interface DocumentRow {
  id: string;
  title: string;
  fileType: string;
  byteSize: number;
  filename: string;
  createdAt: number;
}

export default function StudioDocumentsPage() {
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useQuery({
    queryKey: ['studio', 'documents'],
    queryFn: ({ signal }) =>
      api<{ documents: DocumentRow[] }>('/api/studio/documents', { signal }).then(
        (body) => body.documents,
      ),
  });

  async function upload(file: File) {
    setError('');
    setBusy(true);
    try {
      const created = await api<{ uploadId: string; partSize: number; partCount: number }>(
        '/api/studio/uploads',
        {
          method: 'POST',
          body: {
            filename: file.name,
            contentType: file.type || 'application/octet-stream',
            byteSize: file.size,
          },
        },
      );
      for (let index = 0; index < created.partCount; index += 1) {
        const chunk = file.slice(index * created.partSize, (index + 1) * created.partSize);
        const res = await fetch(`/api/studio/uploads/${created.uploadId}/parts/${index + 1}`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'X-Vision-Request': '1', 'Content-Type': 'application/octet-stream' },
          body: chunk,
        });
        if (!res.ok) throw new ApiError(res.status, 'upload', 'Upload failed');
      }
      await api(`/api/studio/uploads/${created.uploadId}/complete`, { method: 'POST', body: {} });
      await client.invalidateQueries({ queryKey: ['studio', 'documents'] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Documents"
        actions={
          <>
            <input
              ref={input}
              className="hidden"
              type="file"
              accept=".pdf,.docx,.pptx,.xlsx,application/pdf"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
                event.target.value = '';
              }}
            />
            <Button onClick={() => input.current?.click()} loading={busy}>
              Upload
            </Button>
          </>
        }
      />
      {error ? <p className="mb-4 text-sm text-danger">{error}</p> : null}
      {list.isPending ? <p className="text-muted-foreground">Loading</p> : null}
      {list.data && list.data.length === 0 ? (
        <EmptyState icon={FileText} title="No documents yet" />
      ) : null}
      {list.data && list.data.length > 0 ? (
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {list.data.map((document) => (
            <li key={document.id}>
              <Link
                to={`/studio/${document.id}`}
                className="flex items-baseline justify-between gap-4 px-4 py-3 hover:bg-accent"
              >
                <span>
                  {document.title}{' '}
                  <span className="text-sm uppercase text-muted-foreground">
                    {document.fileType}
                  </span>
                </span>
                <span className="text-sm text-muted-foreground">
                  {formatBytes(document.byteSize)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
