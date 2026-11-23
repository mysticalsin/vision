import { beforeEach, describe, expect, it } from 'vitest';
import {
  docxFixture,
  mdFixture,
  pdfFixture,
  pptxFixture,
  txtFixture,
  xlsxFixture,
} from '../../../packages/cf/src/knowledge/fixtures.js';
import { call, clearKnowledge, knowledgeApp, knowledgeForm } from './knowledge-helpers.js';

const PHRASE = 'Northwind keeps the regional proposal';

const FILES = [
  ['pdf', pdfFixture, 'note.pdf', 'application/pdf'],
  [
    'docx',
    docxFixture,
    'note.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  ['txt', txtFixture, 'note.txt', 'text/plain'],
  ['md', mdFixture, 'note.md', 'text/markdown'],
  [
    'xlsx',
    xlsxFixture,
    'note.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
  [
    'pptx',
    pptxFixture,
    'note.pptx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ],
] as const;

beforeEach(clearKnowledge);

describe('knowledge multipart uploads in the worker', () => {
  it.each(FILES)('stores a %s upload and returns its text', async (label, fixture, name, type) => {
    const { app, admin } = await knowledgeApp();
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(fixture(), name, { title: `Fixture ${label}` }, type),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const body = (await res.json()) as { item: { id: string } };
    const detail = await call(app, 'GET', `/api/admin/knowledge/items/${body.item.id}`, {
      cookie: admin.cookie,
    });
    expect(detail.status).toBe(200);
    const preview = ((await detail.json()) as { preview: string }).preview;
    expect(preview).toContain(PHRASE);
  });
});
