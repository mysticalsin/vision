import { openCredential } from '@vision/cf/seal';
import {
  bidPastWork,
  citedPastWork,
  parseSpotlightReferences,
  pastWorkText,
  spotlightRefArguments,
  SPOTLIGHT_CONNECTION_NAME,
  SPOTLIGHT_REF_TOOL,
  type BidPastWork,
  type SpotlightReference,
} from '@vision/core';
import { connections } from '@vision/db';
import type { AppDeps } from '../deps.js';

/**
 * Past work for one company.
 * An injected client is used as given. Otherwise Spotlight Ref is called only
 * when a saved row is connected and its stored tools include `spotlight_ref`.
 * The URL and token come from that row. A miss stays on the local sample.
 */
export async function pastWorkFor(deps: AppDeps, company: string): Promise<BidPastWork> {
  if (deps.spotlight) return bidPastWork(deps.spotlight, company);
  return pastWorkFromConnection(deps, company);
}

async function pastWorkFromConnection(deps: AppDeps, company: string): Promise<BidPastWork> {
  let rows: { name: string; status: string; tools: readonly string[]; id: string }[];
  try {
    rows = await connections.listConnections(deps.db);
  } catch {
    return bidPastWork(null, company, 'absent');
  }
  const named = rows.filter((row) => SPOTLIGHT_CONNECTION_NAME.test(row.name));
  if (named.length === 0) return bidPastWork(null, company, 'absent');
  const ready = named.find(
    (row) => row.status === 'connected' && row.tools.includes(SPOTLIGHT_REF_TOOL),
  );
  if (!ready) {
    const connected = named.some((row) => row.status === 'connected');
    return bidPastWork(null, company, connected ? 'not_pulled' : 'not_connected');
  }
  const args = spotlightRefArguments({ query: company });
  if (!args) return bidPastWork(null, company, 'not_pulled');
  const references = await readSpotlightRef(deps, ready.id, args);
  if (!references) return bidPastWork(null, company, 'not_pulled');
  return citedPastWork(company, references);
}

async function readSpotlightRef(
  deps: AppDeps,
  id: string,
  args: { query: string; industry?: string; tags?: string[]; limit?: number },
): Promise<SpotlightReference[] | null> {
  const key = deps.config.secrets.mcpCredentialKey;
  if (!key) return null;
  try {
    const row = await connections.findConnectionRecord(deps.db, id);
    if (!row?.credentialCiphertext) return null;
    if (row.status !== 'connected' || !row.tools.includes(SPOTLIGHT_REF_TOOL)) return null;
    if (!SPOTLIGHT_CONNECTION_NAME.test(row.name)) return null;
    const token = await openCredential(key, row.id, row.credentialCiphertext);
    if (token.trim() === '') return null;
    const allowlist = await connections.allowlistOrigins(deps.db);
    const called = await deps.mcp.call({
      serverUrl: row.serverUrl,
      token,
      allowlist,
      name: SPOTLIGHT_REF_TOOL,
      args: { ...args },
    });
    if (called.outcome !== 'success') return null;
    const references = parseSpotlightReferences(called.result);
    if (!references || references.length === 0) return null;
    const visible = references.filter(
      (reference) =>
        !reference.title.includes(token) && !(reference.description ?? '').includes(token),
    );
    return visible.length === 0 ? null : visible;
  } catch {
    return null;
  }
}

export { pastWorkText };
