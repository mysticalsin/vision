import { env } from 'cloudflare:test';
import { PDFDocument } from 'pdf-lib';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps, ORIGIN, csrfHeaders } from './helpers.js';

const VIEWER = '__Host-vision_viewer';

async function pdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 200]);
  return doc.save();
}

async function upload(
  app: ReturnType<typeof testApp>,
  cookie: string,
  file: { name: string; type: string; bytes: Uint8Array },
) {
  const started = await call(app, 'POST', '/api/studio/uploads', {
    cookie,
    json: { filename: file.name, contentType: file.type, byteSize: file.bytes.byteLength },
  });
  expect(started.status).toBe(201);
  const created = (await started.json()) as { uploadId: string; partCount: number };
  expect(created.partCount).toBe(1);
  const part = await app.request(`${ORIGIN}/api/studio/uploads/${created.uploadId}/parts/1`, {
    method: 'PUT',
    headers: {
      ...csrfHeaders,
      Cookie: cookie,
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(file.bytes.byteLength),
    },
    body: file.bytes,
  });
  expect(part.status).toBe(200);
  const done = await call(app, 'POST', `/api/studio/uploads/${created.uploadId}/complete`, {
    cookie,
    json: {},
  });
  expect(done.status).toBe(200);
  return (await done.json()) as { documentId: string };
}

describe('studio documents', () => {
  it('refuses a role without the studio section', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const { cookie, user } = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(user.id).run();
    await env.DB.prepare('INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)')
      .bind(user.id, 'role_reviewer', deps.clock.now())
      .run();
    const res = await call(app, 'GET', '/api/studio/documents', { cookie });
    expect(res.status).toBe(403);
    expect((await call(app, 'GET', '/api/landings', { cookie })).status).toBe(403);
  });

  it('uploads a PDF, shares it, and serves the same bytes only through a viewer grant', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    const bytes = await pdfBytes();
    const { documentId } = await upload(app, owner.cookie, {
      name: 'Northwind.pdf',
      type: 'application/pdf',
      bytes,
    });

    const list = await call(app, 'GET', '/api/studio/documents', { cookie: owner.cookie });
    expect(await list.json()).toMatchObject({
      documents: [{ id: documentId, fileType: 'pdf', title: 'Northwind' }],
    });
    expect(
      (await call(app, 'GET', `/api/studio/documents/${documentId}`, { cookie: other.cookie }))
        .status,
    ).toBe(404);

    const shared = await call(app, 'POST', `/api/studio/documents/${documentId}/shares`, {
      cookie: owner.cookie,
      json: {
        recipients: ['buyer@example.com'],
        expiresInDays: 7,
        download: false,
        watermark: false,
      },
    });
    expect(shared.status).toBe(201);
    const createdShare = (await shared.json()) as { id: string; url: string };
    const token = createdShare.url.split('/s/')[1] ?? '';
    const landing = await call(app, 'GET', `/api/public/s/${token}`);
    expect(await landing.json()).toMatchObject({
      state: 'active',
      kind: 'document',
      document: { fileType: 'pdf', passwordRequired: false, download: false },
    });

    const ask = await call(app, 'POST', `/api/public/s/${token}/otp/request`, {
      json: { email: 'buyer@example.com' },
    });
    expect(ask.status).toBe(202);
    const mailed = await env.DB.prepare(
      'SELECT text FROM dev_outbox WHERE to_email = ? ORDER BY rowid DESC',
    )
      .bind('buyer@example.com')
      .first<{ text: string }>();
    const code = /\b(\d{6})\b/.exec(mailed?.text ?? '')?.[1] ?? '';
    const verified = await call(app, 'POST', `/api/public/s/${token}/otp/verify`, {
      json: { email: 'buyer@example.com', code },
    });
    expect(verified.status).toBe(200);
    const cookie = `${VIEWER}=${/__Host-vision_viewer=([^;]*)/.exec(verified.headers.get('set-cookie') ?? '')?.[1]}`;
    const grantRes = await call(app, 'POST', `/api/public/s/${token}/document-grant`, { cookie });
    expect(grantRes.status).toBe(200);
    const grant = (await grantRes.json()) as { grant: string; download: boolean };
    expect(grant.download).toBe(false);
    const view = await app.request(`${ORIGIN}/api/public/documents/${grant.grant}`, {
      headers: { Cookie: cookie },
    });
    expect(view.status).toBe(200);
    expect(new Uint8Array(await view.arrayBuffer())).toEqual(bytes);
    const download = await app.request(`${ORIGIN}/api/public/documents/${grant.grant}/file`, {
      headers: { Cookie: cookie },
    });
    expect(download.status).toBe(403);

    const revoked = await call(app, 'POST', `/api/studio/shares/${createdShare.id}/revoke`, {
      cookie: owner.cookie,
    });
    expect(revoked.status).toBe(200);
    expect(await (await call(app, 'GET', `/api/public/s/${token}`)).json()).toEqual({
      state: 'ended',
    });
  });

  it('hides a revoked document link the same way as an unknown one, and previews a docx', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello studio</w:t></w:r></w:p></w:body></w:document>`;
    const packed = zipSync({ 'word/document.xml': strToU8(xml) });
    const { documentId } = await upload(app, owner.cookie, {
      name: 'note.docx',
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: packed,
    });
    const shared = await call(app, 'POST', `/api/studio/documents/${documentId}/shares`, {
      cookie: owner.cookie,
      json: {
        expiresInDays: 3,
        password: 'correct-horse',
        download: true,
        watermark: false,
      },
    });
    const body = (await shared.json()) as { id: string; url: string };
    const token = body.url.split('/s/')[1] ?? '';
    expect((await call(app, 'GET', '/api/public/s/not-a-real-token')).status).toBe(200);
    const unknown = await (await call(app, 'GET', '/api/public/s/not-a-real-token')).json();
    await call(app, 'POST', `/api/studio/shares/${body.id}/revoke`, { cookie: owner.cookie });
    const revoked = await (await call(app, 'GET', `/api/public/s/${token}`)).json();
    expect(revoked).toEqual(unknown);

    const again = await call(app, 'POST', `/api/studio/documents/${documentId}/shares`, {
      cookie: owner.cookie,
      json: { expiresInDays: 3, download: true, watermark: false },
    });
    const live = (await again.json()) as { url: string };
    const liveToken = live.url.split('/s/')[1] ?? '';
    await call(app, 'POST', `/api/public/s/${liveToken}/otp/request`, {
      json: { email: 'reader@example.com' },
    });
    const mailed = await env.DB.prepare(
      'SELECT text FROM dev_outbox WHERE to_email = ? ORDER BY rowid DESC',
    )
      .bind('reader@example.com')
      .first<{ text: string }>();
    const code = /\b(\d{6})\b/.exec(mailed?.text ?? '')?.[1] ?? '';
    const verified = await call(app, 'POST', `/api/public/s/${liveToken}/otp/verify`, {
      json: { email: 'reader@example.com', code },
    });
    const cookie = `${VIEWER}=${/__Host-vision_viewer=([^;]*)/.exec(verified.headers.get('set-cookie') ?? '')?.[1]}`;
    const blocked = await call(app, 'POST', `/api/public/s/${token}/document-grant`, { cookie });
    expect(blocked.status).toBe(410);
    const grantRes = await call(app, 'POST', `/api/public/s/${liveToken}/document-grant`, {
      cookie,
    });
    expect(grantRes.status).toBe(200);
    const { grant } = (await grantRes.json()) as { grant: string };
    const view = await app.request(`${ORIGIN}/api/public/documents/${encodeURIComponent(grant)}`, {
      headers: { Cookie: cookie },
    });
    expect(view.status).toBe(200);
    expect(await view.json()).toMatchObject({ kind: 'docx' });
    const file = await app.request(
      `${ORIGIN}/api/public/documents/${encodeURIComponent(grant)}/file`,
      { headers: { Cookie: cookie } },
    );
    expect(file.status).toBe(200);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(packed);
  });
});
