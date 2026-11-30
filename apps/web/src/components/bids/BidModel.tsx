import { LLM_PROVIDERS, modelKeyStatus, type LlmProviderId } from '@vision/core';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { ApiError, api } from '@/lib/api';

const selectClass =
  'h-12 w-full min-w-0 rounded-xl border border-input bg-card px-4 text-base text-foreground transition-[border-color,box-shadow] duration-150 focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

interface ModelState {
  saved?: boolean;
  provider?: LlmProviderId | null;
}

/** The bid pipeline's model key. The field clears on save and the value is never shown again. */
export function BidModel() {
  const [provider, setProvider] = useState<LlmProviderId>('anthropic');
  const [key, setKey] = useState('');
  const [saved, setSaved] = useState<ModelState | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let live = true;
    void api<ModelState>('/api/bids/model-key').then(
      (body) => {
        if (!live) return;
        setSaved(body);
        if (body.provider === 'anthropic' || body.provider === 'gemini') setProvider(body.provider);
      },
      () => {
        if (live) setSaved(null);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const body = await api<ModelState>('/api/bids/model-key', {
        method: 'PUT',
        body: { provider, key },
      });
      setSaved(body);
      setKey('');
      if (body.provider === 'anthropic' || body.provider === 'gemini') setProvider(body.provider);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the key.');
    } finally {
      setPending(false);
    }
  }

  const status =
    saved === null ? '' : modelKeyStatus(saved.saved ? (saved.provider ?? null) : null);

  return (
    <form
      data-testid="bid-model"
      className="grid max-w-xl gap-4"
      onSubmit={(event) => void save(event)}
    >
      <div>
        <h2 className="text-xl text-heading">Model</h2>
        <p className="mt-2 text-base leading-relaxed text-muted-foreground">
          Choose a provider. Leave the key empty and bids stay on the current path. Saving an empty
          key clears a saved one. The key stays on the server and is not shown again.
        </p>
      </div>
      {status ? <p className="text-sm text-muted-foreground">{status}</p> : null}
      <div>
        <Label htmlFor="bid-model-provider">Provider</Label>
        <select
          id="bid-model-provider"
          className={selectClass}
          value={provider}
          onChange={(event) => setProvider(event.target.value as LlmProviderId)}
        >
          {LLM_PROVIDERS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="bid-model-key">Key</Label>
        <Input
          id="bid-model-key"
          type="password"
          autoComplete="off"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="w-fit" disabled={pending}>
        Save key
      </Button>
    </form>
  );
}
