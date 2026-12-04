import { openCredential, sealCredential } from '@vision/cf/seal';
import { AppError, llmProvider, type LlmProviderId } from '@vision/core';
import { settingsRepo } from '@vision/db';
import type { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';

const MODEL_SETTING = 'bid-model-key';
const MODEL_ROW = 'bid-model-key';
const KEY_MAX = 500;

interface StoredModel {
  provider: LlmProviderId | null;
  sealed: string | null;
}

function readStored(value: unknown): StoredModel {
  if (typeof value !== 'object' || value === null) return { provider: null, sealed: null };
  const record = value as { provider?: unknown; sealed?: unknown };
  const provider = typeof record.provider === 'string' ? llmProvider(record.provider) : null;
  const sealed = typeof record.sealed === 'string' && record.sealed !== '' ? record.sealed : null;
  return { provider: provider?.id ?? null, sealed };
}

/**
 * The bid pipeline's model key. The value stays sealed. Responses name the
 * provider and whether a key is saved. They never include the key.
 */
export function mountBidModelRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  async function opened(): Promise<
    { saved: false; provider: null } | { saved: true; provider: LlmProviderId }
  > {
    const secret = deps.config.secrets.mcpCredentialKey;
    const stored = readStored(await settingsRepo.get(deps.db, MODEL_SETTING));
    if (!secret || !stored.sealed || !stored.provider) return { saved: false, provider: null };
    try {
      const key = await openCredential(secret, MODEL_ROW, stored.sealed);
      if (key.trim() === '') return { saved: false, provider: null };
      return { saved: true, provider: stored.provider };
    } catch {
      return { saved: false, provider: null };
    }
  }

  app.get('/api/bids/model-key', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(await opened());
  });

  app.put('/api/bids/model-key', async (c) => {
    let body: { provider?: unknown; key?: unknown };
    try {
      body = (await c.req.json()) as { provider?: unknown; key?: unknown };
    } catch {
      throw new AppError('validation', 'Request body must be valid JSON');
    }
    if (typeof body.key !== 'string') {
      throw new AppError('validation', 'Enter a key, or leave it empty.');
    }
    const value = body.key.trim();
    if (value.length > KEY_MAX) throw new AppError('validation', 'That key is too long.');
    const secret = deps.config.secrets.mcpCredentialKey;
    if (value !== '' && secret === null) {
      throw new AppError('unavailable', 'A key cannot be saved on this server.');
    }
    const chosen = typeof body.provider === 'string' ? llmProvider(body.provider) : null;
    if (value !== '' && !chosen) throw new AppError('validation', 'Choose a provider.');
    const sealed =
      value === '' || secret === null || !chosen
        ? null
        : await sealCredential(secret, MODEL_ROW, value);
    const provider = sealed && chosen ? chosen.id : null;
    await settingsRepo.put(
      deps.db,
      MODEL_SETTING,
      { provider, sealed },
      auditFor(deps, c, {
        action: 'bid.model',
        targetType: 'bid',
        targetId: 'model-key',
        metadata: { saved: sealed !== null, provider },
        at: deps.clock.now(),
      }),
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ saved: sealed !== null, provider });
  });
}
