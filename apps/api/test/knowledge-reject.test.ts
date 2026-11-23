import { beforeEach, describe, expect, it } from 'vitest';
import { call, clearKnowledge, knowledgeApp, knowledgeForm } from './knowledge-helpers.js';

const MARKER = 'MARKER-DO-NOT-ECHO-9f3a';
const MAX_BYTES = 25 * 1024 * 1024;

beforeEach(clearKnowledge);

describe('knowledge upload rejection', () => {
  it('rejects an oversized or unsupported file with a plain 400 that does not echo the content', async () => {
    const { app, admin } = await knowledgeApp();
    const oversized = new Uint8Array(MAX_BYTES + 1);
    oversized.set(new TextEncoder().encode(MARKER), 0);
    const tooBig = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(oversized, `${MARKER}.txt`),
    });
    expect(tooBig.status).toBe(400);
    const tooBigBody = await tooBig.text();
    expect(tooBigBody).not.toContain(MARKER);
    expect(tooBigBody).toContain('too large');

    const html = new TextEncoder().encode(`<script>${MARKER}</script>`);
    const unsupported = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(html, `${MARKER}.html`, {}, 'text/html'),
    });
    expect(unsupported.status).toBe(400);
    const unsupportedBody = await unsupported.text();
    expect(unsupportedBody).not.toContain(MARKER);
    expect(unsupportedBody).not.toContain('<script>');
    expect(unsupportedBody).toContain('not supported');

    const jsonBody = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: JSON.stringify({ file: MARKER }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(jsonBody.status).toBe(400);
    expect(await jsonBody.text()).not.toContain(MARKER);
  });
});
