import { env } from 'cloudflare:test';
import { parseDocument } from '@vision/cf';
import { quoteSpan, SAMPLE_CONTEXT, SAMPLE_RFP, SAMPLE_RFP_NAME, SAMPLE_TITLE } from '@vision/core';
import JSZip from 'jszip';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';
import { knowledgeForm } from './knowledge-helpers.js';

const FUTURE = 1_900_000_000_000;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0x02, 0xfe, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const MP4 = Uint8Array.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
]);

const FACTS = [
  {
    company: 'mantu',
    kind: 'fact',
    subject: 'legal_name',
    value: 'TEST Mantu Group',
    source: 'The legal name is TEST Mantu Group.',
    ownerSection: 'bid.qualify',
    reviewDueAt: FUTURE,
  },
  {
    company: 'mantu',
    kind: 'fact',
    subject: 'overview',
    value: 'A delivery practice for warehouses.',
    source: 'A delivery practice for warehouses.',
    ownerSection: 'bid.solution',
    reviewDueAt: FUTURE,
  },
  {
    company: 'mantu',
    kind: 'fact',
    subject: 'certification',
    value: 'ISO 27001',
    source: 'The current certification is ISO 27001.',
    ownerSection: 'bid.qualify',
    reviewDueAt: FUTURE,
  },
] as const;

const SAVES: Record<string, string> = {
  relevant_work: 'warehouse delivery plan',
  price: 'EUR 500 a day',
  legal_terms: 'Net 30 days',
  staffing: 'Two planners on site',
  dates: '1 December 2026',
  client_claim: 'TEST Client Northwind',
};

interface Draft {
  bid: { id: string };
  fields: { id: string; status: string; value: string }[];
  assets: { id: string; kind: string; name: string }[];
  review: { at: number } | null;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM bid_reviews'),
    env.DB.prepare('DELETE FROM bid_assets'),
    env.DB.prepare('DELETE FROM bid_shares'),
    env.DB.prepare('DELETE FROM bid_fields'),
    env.DB.prepare('DELETE FROM bids'),
    env.DB.prepare('DELETE FROM company_fact_revisions'),
    env.DB.prepare('DELETE FROM company_facts'),
  ]);
});

async function upload(
  app: ReturnType<typeof testApp>,
  cookie: string,
  id: string,
  bytes: Uint8Array,
  name: string,
  type: string,
) {
  return app.request(`${ORIGIN}/api/bids/${id}/assets`, {
    method: 'POST',
    headers: { ...csrfHeaders, Cookie: cookie },
    body: knowledgeForm(bytes, name, {}, type),
  });
}

describe('bid answers', () => {
  it('writes a landing page, a PowerPoint, and a Word proposal from one RFP', async () => {
    let sent = 0;
    const deps = testDeps({
      mailer: {
        async send() {
          sent += 1;
        },
      },
    });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');

    for (const fact of FACTS) {
      const created = await call(app, 'POST', '/api/bids/facts', {
        cookie: admin.cookie,
        json: fact,
      });
      expect(created.status).toBe(201);
      const factId = ((await created.json()) as { fact: { id: string } }).fact.id;
      expect(
        (await call(app, 'POST', `/api/bids/facts/${factId}/verify`, { cookie: admin.cookie }))
          .status,
      ).toBe(200);
    }

    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: knowledgeForm(new TextEncoder().encode(SAMPLE_RFP), SAMPLE_RFP_NAME, {
        title: SAMPLE_TITLE,
        company: 'mantu',
        context: SAMPLE_CONTEXT,
      }),
    });
    expect(created.status).toBe(201);
    const draft = (await created.json()) as Draft;
    const byId = (id: string) => draft.fields.find((field) => field.id === id);
    expect(byId('buyer')?.value).toBe('TEST Harbour');
    expect(byId('legal_name')?.status).toBe('filled');
    expect(byId('price')?.status).toBe('empty');
    const earlyPptx = await call(app, 'GET', `/api/bids/${draft.bid.id}/answers/pptx`, {
      cookie: admin.cookie,
    });
    const earlyDocx = await call(app, 'GET', `/api/bids/${draft.bid.id}/answers/docx`, {
      cookie: admin.cookie,
    });
    const earlyTxt = await call(app, 'GET', `/api/bids/${draft.bid.id}/answers/txt`, {
      cookie: admin.cookie,
    });
    expect(earlyPptx.status).toBe(200);
    expect(earlyDocx.status).toBe(200);
    expect(earlyTxt.status).toBe(200);
    expect(earlyPptx.headers.get('content-type')).toBe(PPTX);
    expect(earlyDocx.headers.get('content-type')).toBe(DOCX);
    const earlyWords = await earlyTxt.text();
    expect(earlyWords).toContain('TEST Harbour');
    expect(earlyWords).toContain('Spotlight Rev is not connected');
    expect(earlyWords).not.toContain('Montu');
    expect(await parseDocument(new Uint8Array(await earlyPptx.arrayBuffer()), PPTX)).toContain(
      'TEST Harbour',
    );
    expect(await parseDocument(new Uint8Array(await earlyDocx.arrayBuffer()), DOCX)).toContain(
      'TEST Harbour',
    );
    expect(
      (
        await upload(
          app,
          admin.cookie,
          draft.bid.id,
          new TextEncoder().encode('nope'),
          'note.txt',
          'text/plain',
        )
      ).status,
    ).toBe(400);

    expect(
      (await upload(app, admin.cookie, draft.bid.id, PNG, 'harbour.png', 'image/png')).status,
    ).toBe(201);
    expect(
      (await upload(app, admin.cookie, draft.bid.id, MP4, 'harbour.mp4', 'video/mp4')).status,
    ).toBe(201);

    for (const [fieldId, value] of Object.entries(SAVES)) {
      const span = quoteSpan(SAMPLE_RFP, value);
      expect(span, value).not.toBeNull();
      const saved = await call(
        app,
        'POST',
        `/api/bids/${draft.bid.id}/fields/${fieldId}/validate`,
        {
          cookie: admin.cookie,
          json: { value, citation: { type: 'rfp', start: span?.start, end: span?.end } },
        },
      );
      expect(saved.status, fieldId).toBe(200);
    }

    const reviewed = await call(app, 'POST', `/api/bids/${draft.bid.id}/review`, {
      cookie: admin.cookie,
    });
    expect(reviewed.status).toBe(200);
    expect(((await reviewed.json()) as { href: string }).href).toBe(`/bids/${draft.bid.id}`);
    expect(sent).toBe(0);

    const pptx = await call(app, 'GET', `/api/bids/${draft.bid.id}/answers/pptx`, {
      cookie: admin.cookie,
    });
    const docx = await call(app, 'GET', `/api/bids/${draft.bid.id}/answers/docx`, {
      cookie: admin.cookie,
    });
    expect(pptx.status).toBe(200);
    expect(docx.status).toBe(200);
    const txt = await call(app, 'GET', `/api/bids/${draft.bid.id}/answers/txt`, {
      cookie: admin.cookie,
    });
    expect(txt.status).toBe(200);
    expect(txt.headers.get('content-type')).toContain('text/plain');
    expect(txt.headers.get('content-disposition')).toContain('proposal.txt');
    const words = await txt.text();
    expect(words).toContain('TEST Harbour');
    expect(words).toContain('EUR 500 a day');
    expect(words).not.toContain('harbour.png');
    expect(pptx.headers.get('content-type')).toBe(PPTX);
    expect(docx.headers.get('content-type')).toBe(DOCX);
    const pptxBytes = new Uint8Array(await pptx.arrayBuffer());
    const docxBytes = new Uint8Array(await docx.arrayBuffer());
    expect(await parseDocument(pptxBytes, PPTX)).toContain('TEST Harbour');
    expect(await parseDocument(pptxBytes, PPTX)).toContain('EUR 500 a day');
    expect(await parseDocument(docxBytes, DOCX)).toContain('EUR 500 a day');
    const pptxZip = await JSZip.loadAsync(pptxBytes);
    const docxZip = await JSZip.loadAsync(docxBytes);
    expect(await pptxZip.file('ppt/media/image1.png')?.async('uint8array')).toEqual(PNG);
    expect(await pptxZip.file('ppt/media/video1.mp4')?.async('uint8array')).toEqual(MP4);
    expect(await docxZip.file('word/media/image1.png')?.async('uint8array')).toEqual(PNG);
    expect(await docxZip.file('word/media/video1.mp4')?.async('uint8array')).toEqual(MP4);
    expect(sent).toBe(0);

    const ready = (await (
      await call(app, 'GET', `/api/bids/${draft.bid.id}`, { cookie: admin.cookie })
    ).json()) as Draft;
    const video = ready.assets.find((asset) => asset.kind === 'video');
    expect(video).toBeDefined();
    expect(
      (
        await call(app, 'DELETE', `/api/bids/${draft.bid.id}/assets/${video?.id}`, {
          cookie: admin.cookie,
        })
      ).status,
    ).toBe(200);
    const after = await call(app, 'GET', `/api/bids/${draft.bid.id}/answers/pptx`, {
      cookie: admin.cookie,
    });
    expect(after.status).toBe(200);
    const afterZip = await JSZip.loadAsync(new Uint8Array(await after.arrayBuffer()));
    expect(afterZip.file('ppt/media/video1.mp4')).toBeNull();
    expect(
      (await call(app, 'GET', `/api/bids/${draft.bid.id}/answers/pptx`, { cookie: member.cookie }))
        .status,
    ).toBe(404);
  });
});
