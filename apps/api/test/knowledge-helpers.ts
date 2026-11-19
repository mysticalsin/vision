import { env } from 'cloudflare:test';
import { csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

export const PHRASE = 'Northwind keeps the regional proposal';

export async function clearKnowledge(): Promise<void> {
  const { objects } = await env.BUCKET.list({ prefix: 'knowledge/' });
  if (objects.length > 0) await env.BUCKET.delete(objects.map((object) => object.key));
  await env.DB.batch(
    [
      'knowledge_drafts',
      'knowledge_chunks',
      'item_versions',
      'source_items',
      'knowledge_sources',
      'audit_log',
      'sessions',
      'users',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}

export async function knowledgeApp() {
  const deps = testDeps();
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  return { app, deps, admin };
}

export function call(
  app: ReturnType<typeof testApp>,
  method: string,
  path: string,
  opts: { cookie?: string; body?: BodyInit; headers?: Record<string, string> } = {},
) {
  return app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(method === 'GET' ? {} : csrfHeaders),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...opts.headers,
    },
    ...(opts.body === undefined ? {} : { body: opts.body }),
  });
}

export function knowledgeForm(
  bytes: Uint8Array,
  name: string,
  fields: Record<string, string> = {},
  type = 'text/plain',
): FormData {
  const form = new FormData();
  form.set('file', new File([bytes], name, { type }));
  const sent = { title: 'Note', confidentiality: 'internal', ...fields };
  for (const [key, value] of Object.entries(sent)) form.set(key, value);
  return form;
}

export async function count(sql: string): Promise<number> {
  const row = await env.DB.prepare(sql).first<{ n: number }>();
  return row?.n ?? 0;
}
