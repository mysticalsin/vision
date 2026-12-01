import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { useAddBidAsset, useRemoveBidAsset, type BidAsset } from '@/lib/bids';

/** Pictures and videos that are placed in every answer. */
export function BidMedia({ id, assets }: { id: string; assets: readonly BidAsset[] }) {
  const add = useAddBidAsset(id);
  const remove = useRemoveBidAsset(id);
  const [error, setError] = useState('');
  const pictureRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const pictures = assets.filter((asset) => asset.kind === 'image').length;
  const videos = assets.filter((asset) => asset.kind === 'video').length;

  const onFile = (file: File | undefined, input: HTMLInputElement | null) => {
    if (!file) return;
    setError('');
    add.mutate(file, {
      onError: (err) =>
        setError(err instanceof ApiError ? err.message : 'Could not add that file. Try again.'),
    });
    if (input) input.value = '';
  };

  return (
    <section className="grid gap-5" aria-labelledby="bid-media">
      <div className="grid gap-2">
        <h2 id="bid-media" className="text-xl text-heading">
          Pictures and videos
        </h2>
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          A picture and a video you add are placed in the landing page, the PowerPoint, and the Word
          document. The proposal can be taken out without them.
        </p>
      </div>
      {error ? (
        <p
          role="alert"
          className="rounded-2xl border border-danger/40 bg-danger-soft px-5 py-4 text-danger"
        >
          {error}
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="bid-picture">Picture</Label>
          <input
            ref={pictureRef}
            id="bid-picture"
            type="file"
            accept="image/png,image/jpeg"
            disabled={add.isPending || pictures >= 4}
            className="block w-full text-sm"
            onChange={(event) => onFile(event.target.files?.[0], pictureRef.current)}
          />
          <p className="mt-2 text-sm text-muted-foreground">PNG or JPEG. Up to four.</p>
        </div>
        <div>
          <Label htmlFor="bid-video">Video</Label>
          <input
            ref={videoRef}
            id="bid-video"
            type="file"
            accept="video/mp4"
            disabled={add.isPending || videos >= 4}
            className="block w-full text-sm"
            onChange={(event) => onFile(event.target.files?.[0], videoRef.current)}
          />
          <p className="mt-2 text-sm text-muted-foreground">MP4. Up to four.</p>
        </div>
      </div>
      {assets.length > 0 ? (
        <ul className="grid gap-3">
          {assets.map((asset) => (
            <li
              key={asset.id}
              data-testid={`asset-${asset.kind}`}
              className="flex flex-wrap items-center gap-4 rounded-2xl border border-border bg-card px-4 py-3"
            >
              {asset.kind === 'image' ? (
                <img
                  src={`/api/bids/${id}/assets/${asset.id}`}
                  alt=""
                  className="size-16 rounded-lg object-cover"
                />
              ) : (
                <video
                  src={`/api/bids/${id}/assets/${asset.id}`}
                  muted
                  playsInline
                  preload="metadata"
                  aria-label={asset.name}
                  className="size-16 rounded-lg bg-black object-cover"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm text-muted-foreground">
                  {asset.kind === 'image' ? 'Picture' : 'Video'}
                </p>
                <p className="break-all text-base text-heading">{asset.name}</p>
              </div>
              <Button
                type="button"
                variant="secondary"
                aria-label={`Remove ${asset.name}`}
                loading={remove.isPending}
                onClick={() => {
                  setError('');
                  remove.mutate(asset.id, {
                    onError: () => setError('Could not remove that file. Try again.'),
                  });
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
