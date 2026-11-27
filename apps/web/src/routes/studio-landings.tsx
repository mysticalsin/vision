import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';

interface LandingRow {
  id: string;
  slug: string;
  status: 'draft' | 'published';
  videoId: string;
  createdAt: number;
  publishedAt: number | null;
}

export default function StudioLandingsPage() {
  const client = useQueryClient();
  const [slug, setSlug] = useState('');
  const [videoId, setVideoId] = useState('');
  const [headline, setHeadline] = useState('');
  const [label, setLabel] = useState('');
  const [href, setHref] = useState('');
  const [anonymize, setAnonymize] = useState(false);
  const [error, setError] = useState('');
  const list = useQuery({
    queryKey: ['studio', 'landings'],
    queryFn: ({ signal }) =>
      api<{ landings: LandingRow[] }>('/api/landings', { signal }).then((body) => body.landings),
  });

  async function create(event: FormEvent) {
    event.preventDefault();
    setError('');
    try {
      await api('/api/landings', {
        method: 'POST',
        body: {
          videoId,
          slug,
          anonymize,
          document: {
            version: 1,
            blocks: [
              { type: 'hero', headline },
              { type: 'video', videoId },
              { type: 'cta', label, href },
            ],
          },
        },
      });
      setSlug('');
      setHeadline('');
      setLabel('');
      setHref('');
      await client.invalidateQueries({ queryKey: ['studio', 'landings'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the page');
    }
  }

  return (
    <>
      <PageHeader title="Landing pages" />
      <form className="mb-8 grid max-w-lg gap-4" onSubmit={(event) => void create(event)}>
        <label className="grid gap-2 text-sm">
          Address
          <Input value={slug} onChange={(event) => setSlug(event.target.value)} required />
        </label>
        <label className="grid gap-2 text-sm">
          Video
          <Input value={videoId} onChange={(event) => setVideoId(event.target.value)} required />
        </label>
        <label className="grid gap-2 text-sm">
          Headline
          <Input value={headline} onChange={(event) => setHeadline(event.target.value)} required />
        </label>
        <label className="grid gap-2 text-sm">
          Button
          <Input value={label} onChange={(event) => setLabel(event.target.value)} required />
        </label>
        <label className="grid gap-2 text-sm">
          Link
          <Input
            type="url"
            value={href}
            onChange={(event) => setHref(event.target.value)}
            required
          />
        </label>
        <label className="flex items-center justify-between text-sm">
          Anonymise
          <Switch checked={anonymize} onCheckedChange={setAnonymize} />
        </label>
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <Button type="submit">Create</Button>
      </form>
      {list.data && list.data.length > 0 ? (
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {list.data.map((pack) => (
            <li key={pack.id}>
              <Link
                to={`/studio/landings/${pack.id}`}
                className="flex items-baseline justify-between gap-4 px-4 py-3 hover:bg-accent"
              >
                <span>{pack.slug}</span>
                <span className="text-sm text-muted-foreground">{pack.status}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
