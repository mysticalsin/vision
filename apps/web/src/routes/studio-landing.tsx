import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatLongDate } from '@/lib/format';

interface LandingDetail {
  id: string;
  slug: string;
  status: 'draft' | 'published';
  videoId: string;
  publishedAt: number | null;
  document: { blocks: { type: string; headline?: string }[] };
}

interface Visit {
  id: string;
  email: string;
  occurredAt: number;
}

export default function StudioLandingPage() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: ['studio', 'landings', id],
    queryFn: ({ signal }) => api<LandingDetail>(`/api/landings/${id}`, { signal }),
  });
  const visits = useQuery({
    queryKey: ['studio', 'landings', id, 'events'],
    queryFn: ({ signal }) =>
      api<{ events: Visit[] }>(`/api/landings/${id}/events`, { signal }).then(
        (body) => body.events,
      ),
  });

  async function publish() {
    await api(`/api/landings/${id}/publish`, { method: 'POST', body: {} });
    await client.invalidateQueries({ queryKey: ['studio', 'landings', id] });
    await client.invalidateQueries({ queryKey: ['studio', 'landings'] });
  }

  const pack = detail.data;
  const headline = pack?.document.blocks.find((block) => block.type === 'hero')?.headline;

  return (
    <>
      <PageHeader
        title={pack?.slug ?? 'Landing page'}
        actions={
          <Button variant="secondary" asChild>
            <Link to="/studio/landings">Landing pages</Link>
          </Button>
        }
      />
      {pack ? (
        <div className="mb-8 grid gap-3">
          {headline ? <p>{headline}</p> : null}
          <p className="text-sm text-muted-foreground">{pack.status}</p>
          {pack.status === 'published' ? (
            <a className="text-sm" href={`/l/${pack.slug}`}>
              /l/{pack.slug}
            </a>
          ) : (
            <Button type="button" onClick={() => void publish()}>
              Publish
            </Button>
          )}
        </div>
      ) : null}
      {visits.data && visits.data.length > 0 ? (
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {visits.data.map((visit) => (
            <li key={visit.id} className="flex justify-between gap-4 px-4 py-3 text-sm">
              <span>{visit.email}</span>
              <span className="text-muted-foreground">{formatLongDate(visit.occurredAt)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
