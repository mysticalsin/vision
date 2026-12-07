import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_DOCUMENT_BYTES,
  UPLOAD_PART_SIZE,
  VIEWER_CODE_REQUESTED,
  type DirectUploadSigner,
} from '@vision/core';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testConfig, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const COOKIE = '__Host-vision_doc';

async function reset() {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((object) => object.key));
  await env.DB.batch(
    [
      'document_otp_challenges',
      'document_viewer_sessions',
      'document_viewers',
      'document_share_items',
      'document_shares',
      'documents',
      'upload_aborts',
      'audit_log',
      'dev_outbox',
      'rate_limits',
      'sessions',
      'users',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}

beforeEach(reset);
afterEach(reset);

async function setup(overrides: Parameters<typeof testDeps>[0] = {}) {
  const deps = testDeps({ clock: { now: () => START }, ...overrides });
  const app = testApp(deps);
  const member = await signedIn(deps, 'member');
  const other = await signedIn(deps, 'member');
  return { app, deps, member, other };
}

function putPart(ctx: Awaited<ReturnType<typeof setup>>, id: string, n: number, body: Uint8Array) {
  return ctx.app.request(`${ORIGIN}/api/documents/${id}/parts/${n}`, {
    method: 'PUT',
    headers: {
      ...csrfHeaders,
      Cookie: ctx.member.cookie,
      'Content-Length': String(body.byteLength),
    },
    body,
  });
}

async function outbox() {
  const { results } = await env.DB.prepare(
    'SELECT to_email, text FROM dev_outbox ORDER BY rowid',
  ).all<{ to_email: string; text: string }>();
  return results;
}

async function latestCode(email: string): Promise<string> {
  const mail = (await outbox()).filter((row) => row.to_email === email).pop();
  const code = /\b(\d{6})\b/.exec(mail?.text ?? '')?.[1];
  if (!code) throw new Error(`no code mailed to ${email}`);
  return code;
}

function cookieOf(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  const match = new RegExp(`${COOKIE}=([^;]*)`).exec(set);
  if (!match?.[1]) throw new Error('no document viewer cookie');
  return `${COOKIE}=${match[1]}`;
}

const createBody = (over: Record<string, unknown> = {}) => ({
  filename: 'brief.pdf',
  size: 11,
  contentType: 'application/pdf',
  access: 'email',
  expiry: { kind: 'days', days: 7 },
  ...over,
});

async function createDocument(
  ctx: Awaited<ReturnType<typeof setup>>,
  body: Record<string, unknown> = createBody(),
) {
  const res = await call(ctx.app, 'POST', '/api/documents', {
    cookie: ctx.member.cookie,
    json: body,
  });
  const json = (await res.clone().json()) as {
    documentId: string;
    partSize: number;
    partCount: number;
    directUpload: boolean;
    partUrls?: Record<string, string>;
  };
  return { res, ...json };
}

async function uploadTiny(
  ctx: Awaited<ReturnType<typeof setup>>,
  access: 'email' | 'public',
  bytes = new TextEncoder().encode('%PDF-1.7\nSECRET-BYTES'),
  opts: { filename?: string; contentType?: string } = {},
) {
  const filename = opts.filename ?? 'brief.pdf';
  const contentType = opts.contentType ?? 'application/pdf';
  const created = await createDocument(
    ctx,
    createBody({ access, size: bytes.byteLength, filename, contentType }),
  );
  expect(created.res.status).toBe(201);
  expect((await putPart(ctx, created.documentId, 1, bytes)).status).toBe(200);
  const done = await call(ctx.app, 'POST', `/api/documents/${created.documentId}/complete`, {
    cookie: ctx.member.cookie,
  });
  expect(done.status).toBe(200);
  const detail = (await done.json()) as {
    id: string;
    contentType: string;
    preview: boolean;
    previewKind: string;
    fileType: { extension: string; label: string; category: string };
    safety: { level: string; label: string; verified: boolean; mismatch: boolean };
    share: { id: string; url: string; accessMode: 'email' | 'public' };
  };
  const token = detail.share.url.split('/files/')[1] ?? '';
  return { token, detail, bytes };
}

describe('document upload plan', () => {
  it('plans a 3 GiB file as 384 presigned parts and does not accept the body', async () => {
    const signed: { partNumber: number; contentLength: number }[] = [];
    const directUpload: DirectUploadSigner = {
      origin: 'https://example.r2.cloudflarestorage.com',
      async signUploadPart(input) {
        signed.push({ partNumber: input.partNumber, contentLength: input.contentLength });
        return `https://example.r2.cloudflarestorage.com/part-${input.partNumber}`;
      },
    };
    const ctx = await setup({ directUpload });
    const created = await createDocument(
      ctx,
      createBody({
        filename: 'deck.pptx',
        size: MAX_DOCUMENT_BYTES,
        contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        access: 'public',
      }),
    );
    expect(created.res.status).toBe(201);
    expect(created.partSize).toBe(UPLOAD_PART_SIZE);
    expect(created.partCount).toBe(384);
    expect(created.directUpload).toBe(true);
    expect(Object.keys(created.partUrls ?? {})).toHaveLength(32);
    expect(signed).toHaveLength(32);
    expect(signed[0]).toEqual({ partNumber: 1, contentLength: UPLOAD_PART_SIZE });
    expect(created.res.headers.get('content-length')).not.toBe(String(MAX_DOCUMENT_BYTES));
    expect(
      (
        await call(ctx.app, 'DELETE', `/api/documents/${created.documentId}`, {
          cookie: ctx.member.cookie,
        })
      ).status,
    ).toBe(204);
  });

  it('rejects files over 3 GiB and MIME spoofing, while accepting .dmg, .exe, .html, and extensionless files', async () => {
    const ctx = await setup();
    expect(
      (await createDocument(ctx, createBody({ size: MAX_DOCUMENT_BYTES + 1 }))).res.status,
    ).toBe(400);
    expect((await createDocument(ctx, createBody({ contentType: 'text/html' }))).res.status).toBe(
      400,
    );
    expect((await createDocument(ctx, createBody({ filename: '..' }))).res.status).toBe(400);

    for (const sample of [
      { filename: 'Vision-1.2.dmg', contentType: 'application/x-apple-diskimage' },
      { filename: 'Setup.exe', contentType: 'application/octet-stream' },
      { filename: 'page.html', contentType: 'text/html' },
      { filename: 'README', contentType: '' },
    ]) {
      const created = await createDocument(ctx, createBody(sample));
      expect(created.res.status, sample.filename).toBe(201);
    }
  });
});

describe('multipart assembly', () => {
  it('stores two parts and serves the same bytes', async () => {
    const ctx = await setup();
    const size = UPLOAD_PART_SIZE + 1;
    const head = new Uint8Array(UPLOAD_PART_SIZE);
    head[0] = 0x41;
    head[head.length - 1] = 0x42;
    const tail = new Uint8Array([0x43]);
    const created = await createDocument(
      ctx,
      createBody({ filename: 'deck.pptx', size, contentType: '', access: 'public' }),
    );
    expect(created.res.status).toBe(201);
    expect(created.partCount).toBe(2);
    expect((await putPart(ctx, created.documentId, 1, head)).status).toBe(200);
    expect((await putPart(ctx, created.documentId, 2, tail)).status).toBe(200);
    const done = await call(ctx.app, 'POST', `/api/documents/${created.documentId}/complete`, {
      cookie: ctx.member.cookie,
    });
    expect(done.status).toBe(200);
    const detail = (await done.json()) as { share: { url: string; accessMode: string } };
    expect(detail.share.accessMode).toBe('public');
    const token = detail.share.url.split('/files/')[1] ?? '';
    const file = await ctx.app.request(`${ORIGIN}/api/public/files/${token}/file`);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-length')).toBe(String(size));
    expect(file.headers.get('content-type')).toContain('presentationml.presentation');
    const downloaded = new Uint8Array(await file.arrayBuffer());
    expect(downloaded.byteLength).toBe(size);
    expect(downloaded[0]).toBe(0x41);
    expect(downloaded[UPLOAD_PART_SIZE - 1]).toBe(0x42);
    expect(downloaded[UPLOAD_PART_SIZE]).toBe(0x43);
    const last = await ctx.app.request(`${ORIGIN}/api/public/files/${token}/file`, {
      headers: { Range: `bytes=${UPLOAD_PART_SIZE}-` },
    });
    expect(last.status).toBe(206);
    expect(new Uint8Array(await last.arrayBuffer())).toEqual(tail);
  }, 30_000);
});

describe('document access modes', () => {
  it('keeps an email-gated file private, then toggles both ways', async () => {
    const ctx = await setup();
    const { token, detail, bytes } = await uploadTiny(ctx, 'email');
    const file = (cookie?: string) =>
      ctx.app.request(`${ORIGIN}/api/public/files/${token}/file`, {
        headers: cookie ? { Cookie: cookie } : {},
      });
    const locked = await file();
    expect(locked.status).toBe(401);
    expect(await locked.text()).not.toContain('SECRET-BYTES');
    expect((await ctx.app.request(`${ORIGIN}/api/public/files/${token}`)).status).toBe(401);

    const requested = await call(ctx.app, 'POST', `/api/public/files/${token}/otp/request`, {
      json: { email: 'ada@client.com' },
    });
    expect(requested.status).toBe(202);
    const verified = await call(ctx.app, 'POST', `/api/public/files/${token}/otp/verify`, {
      json: { email: 'ada@client.com', code: await latestCode('ada@client.com') },
    });
    expect(verified.status).toBe(200);
    const cookie = cookieOf(verified);
    const opened = await file(cookie);
    expect(opened.status).toBe(200);
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(bytes);

    const madePublic = await call(ctx.app, 'PATCH', `/api/documents/${detail.id}`, {
      cookie: ctx.member.cookie,
      json: { access: 'public' },
    });
    expect(madePublic.status).toBe(200);
    expect(((await madePublic.json()) as { accessMode: string }).accessMode).toBe('public');
    const anon = await file();
    expect(anon.status).toBe(200);
    expect(new TextDecoder().decode(await anon.arrayBuffer())).toContain('SECRET-BYTES');

    const madePrivate = await call(ctx.app, 'PATCH', `/api/documents/${detail.id}`, {
      cookie: ctx.member.cookie,
      json: { access: 'email' },
    });
    expect(madePrivate.status).toBe(200);
    const refused = await file();
    expect(refused.status).toBe(401);
    expect(await refused.text()).not.toContain('SECRET-BYTES');
    const stillIn = await file(cookie);
    expect(stillIn.status).toBe(200);

    const revoked = await call(ctx.app, 'POST', `/api/documents/${detail.id}/revoke`, {
      cookie: ctx.member.cookie,
    });
    expect(revoked.status).toBe(200);
    expect((await file(cookie)).status).toBe(410);
    expect(
      (
        await call(ctx.app, 'PATCH', `/api/documents/${detail.id}`, {
          cookie: ctx.member.cookie,
          json: { access: 'public' },
        })
      ).status,
    ).toBe(409);
    expect(
      (await call(ctx.app, 'GET', `/api/documents/${detail.id}`, { cookie: ctx.other.cookie }))
        .status,
    ).toBe(404);
  });

  it('serves a fully public file with no email, including under Cloudflare Access', async () => {
    const ctx = await setup({
      config: testConfig({
        AUTH_PROVIDER: 'cloudflare-access',
        ACCESS_TEAM_DOMAIN: 'acme.cloudflareaccess.com',
        ACCESS_AUD_STAFF: 'a'.repeat(64),
        ACCESS_AUD_VIEWER: 'b'.repeat(64),
      }),
    });
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\nPUBLIC-OK');
    const { token } = await uploadTiny(ctx, 'public', pdfBytes);
    const metaRes = await ctx.app.request(`${ORIGIN}/api/public/files/${token}`);
    expect(metaRes.status).toBe(200);
    const meta = (await metaRes.json()) as {
      preview: boolean;
      previewKind: string;
      safety: { level: string; verified: boolean; mismatch: boolean };
    };
    expect(meta.preview).toBe(true);
    expect(meta.previewKind).toBe('pdf');
    expect(meta.safety).toMatchObject({ level: 'safe', verified: true, mismatch: false });

    const file = await ctx.app.request(`${ORIGIN}/api/public/files/${token}/file`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe('%PDF-1.7\nPUBLIC-OK');
    expect(file.headers.get('content-disposition')).toContain('attachment');
    const preview = await ctx.app.request(
      `${ORIGIN}/api/public/files/${token}/file?disposition=inline`,
    );
    expect(preview.headers.get('content-disposition')).toContain('inline');
    expect(
      (
        await call(ctx.app, 'POST', `/api/public/files/${token}/otp/request`, {
          json: { email: 'ada@client.com' },
        })
      ).status,
    ).toBe(404);
    const callback = await ctx.app.request(`${ORIGIN}/auth/s/d/${token}`);
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toContain('error=verify');
  });

  it('does not distinguish an unknown email link from an ended one', async () => {
    const time = { t: START };
    const ctx = await setup({ clock: { now: () => time.t } });
    const { token: emailToken } = await uploadTiny(ctx, 'email');
    const { token: publicToken } = await uploadTiny(
      ctx,
      'public',
      new TextEncoder().encode('PUBLIC-OK'),
    );
    time.t = START + 8 * 86_400_000;

    const unknown = await ctx.app.request(`${ORIGIN}/api/public/files/not-a-real-token`);
    const endedEmail = await ctx.app.request(`${ORIGIN}/api/public/files/${emailToken}`);
    expect(unknown.status).toBe(401);
    expect(endedEmail.status).toBe(401);
    const unknownBody = await unknown.json();
    expect(unknownBody).toEqual(await endedEmail.json());
    expect(unknownBody).toMatchObject({
      error: { code: 'unauthenticated', message: 'Verify your email to continue' },
    });

    const endedPublic = await ctx.app.request(`${ORIGIN}/api/public/files/${publicToken}`);
    expect(endedPublic.status).toBe(410);
    expect(await endedPublic.json()).toMatchObject({
      error: { code: 'gone', message: 'This document link has ended' },
    });
    const endedFile = await ctx.app.request(`${ORIGIN}/api/public/files/${publicToken}/file`);
    expect(endedFile.status).toBe(410);
    expect(await endedFile.text()).not.toContain('PUBLIC-OK');
  });

  it('acknowledges an OTP request for an unknown token without sending mail', async () => {
    const ctx = await setup();
    const { token } = await uploadTiny(ctx, 'email');

    const unknown = await call(ctx.app, 'POST', '/api/public/files/not-a-real-token/otp/request', {
      json: { email: 'ada@client.com' },
    });
    expect(unknown.status).toBe(202);
    const unknownBody = await unknown.json();
    expect(unknownBody).toEqual({ ok: true, message: VIEWER_CODE_REQUESTED });
    expect(await outbox()).toEqual([]);

    const real = await call(ctx.app, 'POST', `/api/public/files/${token}/otp/request`, {
      json: { email: 'ada@client.com' },
    });
    expect(real.status).toBe(202);
    expect(await real.json()).toEqual(unknownBody);
    expect((await outbox()).some((row) => row.to_email === 'ada@client.com')).toBe(true);
  });

  it('returns 416 for an unsatisfiable range and does not skip the email gate', async () => {
    const ctx = await setup();
    const { token: publicToken, bytes } = await uploadTiny(ctx, 'public');
    const unsatisfiable = await ctx.app.request(`${ORIGIN}/api/public/files/${publicToken}/file`, {
      headers: { Range: `bytes=${bytes.byteLength}-` },
    });
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('content-range')).toBe(`bytes */${bytes.byteLength}`);
    expect(await unsatisfiable.text()).toBe('');

    const { token: emailToken } = await uploadTiny(ctx, 'email');
    const gated = await ctx.app.request(`${ORIGIN}/api/public/files/${emailToken}/file`, {
      headers: { Range: 'bytes=0-1' },
    });
    expect(gated.status).toBe(401);
    expect(await gated.text()).not.toContain('SECRET-BYTES');
  });
});

describe('universal file types, safety verification, and staff file delivery', () => {
  it('uploads and downloads .dmg and .exe safely as attachment-only with executable safety metadata', async () => {
    const ctx = await setup();
    const dmgBytes = new Uint8Array([0x78, 0x01, 0x73, 0x0d, 0x62, 0x62, 0x60, 0x00]);
    const dmg = await uploadTiny(ctx, 'public', dmgBytes, {
      filename: 'Vision-2.0.dmg',
      contentType: 'application/x-apple-diskimage',
    });
    expect(dmg.detail.fileType).toMatchObject({
      extension: 'dmg',
      label: 'macOS Disk Image',
      category: 'installer',
    });
    expect(dmg.detail.safety).toMatchObject({
      level: 'executable',
      label: 'Executable file',
      verified: true,
      mismatch: false,
    });
    expect(dmg.detail.preview).toBe(false);
    expect(dmg.detail.previewKind).toBe('none');

    // Even with ?disposition=inline, .dmg is forced to attachment + nosniff
    const dmgRes = await ctx.app.request(
      `${ORIGIN}/api/public/files/${dmg.token}/file?disposition=inline`,
    );
    expect(dmgRes.status).toBe(200);
    expect(dmgRes.headers.get('content-disposition')).toContain('attachment');
    expect(dmgRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await dmgRes.arrayBuffer())).toEqual(dmgBytes);

    // Windows PE .exe
    const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
    const exe = await uploadTiny(ctx, 'public', exeBytes, {
      filename: 'Setup.exe',
      contentType: 'application/x-msdownload',
    });
    expect(exe.detail.contentType).toBe('application/octet-stream');
    expect(exe.detail.safety).toMatchObject({ level: 'executable', mismatch: false });
    const exeRes = await ctx.app.request(
      `${ORIGIN}/api/public/files/${exe.token}/file?disposition=inline`,
    );
    expect(exeRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(exeRes.headers.get('content-disposition')).toContain('attachment');
    expect(new Uint8Array(await exeRes.arrayBuffer())).toEqual(exeBytes);
  });

  it('serves uploaded HTML/SVG as octet-stream attachments and flags executables disguised as PDF', async () => {
    const ctx = await setup();

    const htmlBytes = new TextEncoder().encode('<!doctype html><script>alert(1)</script>');
    const html = await uploadTiny(ctx, 'public', htmlBytes, {
      filename: 'widget.html',
      contentType: 'text/html',
    });
    expect(html.detail.contentType).toBe('application/octet-stream');
    expect(html.detail.safety).toMatchObject({ level: 'caution', label: 'Web file' });
    const htmlRes = await ctx.app.request(
      `${ORIGIN}/api/public/files/${html.token}/file?disposition=inline`,
    );
    expect(htmlRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(htmlRes.headers.get('content-disposition')).toContain('attachment');
    expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');

    // Disguised Windows executable uploaded with .pdf extension
    const spoofedBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
    const spoofed = await uploadTiny(ctx, 'public', spoofedBytes, {
      filename: 'invoice.pdf',
      contentType: 'application/pdf',
    });
    expect(spoofed.detail.safety).toMatchObject({
      level: 'executable',
      label: 'File type mismatch',
      verified: true,
      mismatch: true,
    });
    expect(spoofed.detail.preview).toBe(false);
    expect(spoofed.detail.previewKind).toBe('none');

    // Public metadata & inline file delivery must downgrade spoofed PDF to octet-stream attachment
    const pubMeta = (await (
      await ctx.app.request(`${ORIGIN}/api/public/files/${spoofed.token}`)
    ).json()) as { preview: boolean; safety: { mismatch: boolean; level: string } };
    expect(pubMeta.preview).toBe(false);
    expect(pubMeta.safety).toMatchObject({ level: 'executable', mismatch: true });

    const spoofRes = await ctx.app.request(
      `${ORIGIN}/api/public/files/${spoofed.token}/file?disposition=inline`,
    );
    expect(spoofRes.status).toBe(200);
    expect(spoofRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(spoofRes.headers.get('content-disposition')).toContain('attachment');
  });

  it('verifies PNG inline preview and guards staff GET /api/documents/:id/file by ownership', async () => {
    const ctx = await setup();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const png = await uploadTiny(ctx, 'email', pngBytes, {
      filename: 'diagram.png',
      contentType: 'image/png',
    });
    expect(png.detail.safety).toMatchObject({
      level: 'safe',
      label: 'Verified format',
      verified: true,
      mismatch: false,
    });
    expect(png.detail.previewKind).toBe('image');

    const staffInline = await call(
      ctx.app,
      'GET',
      `/api/documents/${png.detail.id}/file?disposition=inline`,
      { cookie: ctx.member.cookie },
    );
    expect(staffInline.status).toBe(200);
    expect(staffInline.headers.get('content-type')).toBe('image/png');
    expect(staffInline.headers.get('content-disposition')).toContain('inline');
    expect(new Uint8Array(await staffInline.arrayBuffer())).toEqual(pngBytes);

    // Another non-admin member cannot download someone else's document
    const forbidden = await call(ctx.app, 'GET', `/api/documents/${png.detail.id}/file`, {
      cookie: ctx.other.cookie,
    });
    expect(forbidden.status).toBe(404);
  });
});

describe('multi-document bundles (one link, multiple files)', () => {
  async function uploadBundlePart(
    ctx: Awaited<ReturnType<typeof setup>>,
    opts: { filename: string; contentType: string; bytes: Uint8Array; cookie?: string },
  ) {
    const cookie = opts.cookie ?? ctx.member.cookie;
    const res = await call(ctx.app, 'POST', '/api/documents', {
      cookie,
      json: createBody({
        filename: opts.filename,
        contentType: opts.contentType,
        size: opts.bytes.byteLength,
        access: 'email',
      }),
    });
    expect(res.status).toBe(201);
    const { documentId } = (await res.json()) as { documentId: string };
    const put = await ctx.app.request(`${ORIGIN}/api/documents/${documentId}/parts/1`, {
      method: 'PUT',
      headers: {
        ...csrfHeaders,
        Cookie: cookie,
        'Content-Length': String(opts.bytes.byteLength),
      },
      body: opts.bytes,
    });
    expect(put.status).toBe(200);
    const complete = await call(ctx.app, 'POST', `/api/documents/${documentId}/complete`, {
      cookie,
      json: { skipShare: true },
    });
    expect(complete.status).toBe(200);
    const detail = (await complete.json()) as { id: string; share: null };
    expect(detail.share).toBeNull();
    return detail.id;
  }

  it('bundles multiple files onto one link, groups list rows, serves each file safely, and propagates access/revoke', async () => {
    const ctx = await setup();
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\nRelease notes');
    const dmgBytes = new Uint8Array([0x78, 0x01, 0x73, 0x0d, 0x62, 0x62, 0x60, 0x00]);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

    const pdfId = await uploadBundlePart(ctx, {
      filename: 'release-notes.pdf',
      contentType: 'application/pdf',
      bytes: pdfBytes,
    });
    const dmgId = await uploadBundlePart(ctx, {
      filename: 'Vision-2.0.dmg',
      contentType: 'application/x-apple-diskimage',
      bytes: dmgBytes,
    });
    const pngId = await uploadBundlePart(ctx, {
      filename: 'screenshot.png',
      contentType: 'image/png',
      bytes: pngBytes,
    });

    // Also upload an unrelated document to ensure cross-share file access is blocked (zero IDOR)
    const unrelated = await uploadTiny(ctx, 'public', new TextEncoder().encode('%PDF-1.7\nOTHER'));

    const bundledRes = await call(ctx.app, 'POST', '/api/documents/bundles', {
      cookie: ctx.member.cookie,
      json: {
        documentIds: [pdfId, dmgId, pngId],
        title: 'Release Kit v2.0',
        message: 'macOS build + notes + screenshot',
        access: 'email',
        expiry: { kind: 'days', days: 7 },
      },
    });
    expect(bundledRes.status).toBe(201);
    const bundled = (await bundledRes.json()) as {
      id: string;
      title: string;
      fileCount: number;
      totalSize: number;
      safety: { level: string; label: string };
      files: { id: string; filename: string; previewKind: string; safety: { level: string } }[];
      share: { id: string; url: string; accessMode: string };
    };
    expect(bundled.id).toBe(pdfId);
    expect(bundled.title).toBe('Release Kit v2.0');
    expect(bundled.fileCount).toBe(3);
    expect(bundled.totalSize).toBe(pdfBytes.byteLength + dmgBytes.byteLength + pngBytes.byteLength);
    expect(bundled.safety).toMatchObject({ level: 'executable', label: 'Includes executable' });
    expect(bundled.files.map((f) => f.filename)).toEqual([
      'release-notes.pdf',
      'Vision-2.0.dmg',
      'screenshot.png',
    ]);
    expect(bundled.files.map((f) => f.previewKind)).toEqual(['pdf', 'none', 'image']);
    const token = bundled.share.url.split('/files/')[1] ?? '';

    // List endpoint groups the 3 bundled files into ONE entry (not 3 duplicate rows)
    const listRes = await call(ctx.app, 'GET', '/api/documents', { cookie: ctx.member.cookie });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      items: { id: string; title: string; fileCount: number; totalSize: number }[];
    };
    const bundleRow = list.items.find((item) => item.id === pdfId);
    expect(bundleRow).toMatchObject({
      title: 'Release Kit v2.0',
      fileCount: 3,
      totalSize: bundled.totalSize,
    });
    expect(list.items.find((item) => item.id === dmgId)).toBeUndefined();
    expect(list.items.find((item) => item.id === pngId)).toBeUndefined();

    // Detail works from secondary file ID too and returns the full bundle
    const secondaryDetail = (await (
      await call(ctx.app, 'GET', `/api/documents/${dmgId}`, { cookie: ctx.member.cookie })
    ).json()) as { fileCount: number; files: { id: string }[] };
    expect(secondaryDetail.fileCount).toBe(3);
    expect(secondaryDetail.files.map((f) => f.id)).toEqual([pdfId, dmgId, pngId]);

    // Email-gated initially: every file in the bundle is blocked without verification
    expect((await ctx.app.request(`${ORIGIN}/api/public/files/${token}`)).status).toBe(401);
    expect(
      (await ctx.app.request(`${ORIGIN}/api/public/files/${token}/files/${dmgId}`)).status,
    ).toBe(401);

    // Flip share to public -> all 3 files become accessible under the same token
    expect(
      (
        await call(ctx.app, 'PATCH', `/api/documents/${pdfId}`, {
          cookie: ctx.member.cookie,
          json: { access: 'public' },
        })
      ).status,
    ).toBe(200);

    const pubRes = await ctx.app.request(`${ORIGIN}/api/public/files/${token}`);
    expect(pubRes.status).toBe(200);
    const pub = (await pubRes.json()) as {
      title: string;
      fileCount: number;
      totalSize: number;
      safety: { level: string; label: string };
      files: { id: string; filename: string; previewKind: string }[];
    };
    expect(pub.title).toBe('Release Kit v2.0');
    expect(pub.fileCount).toBe(3);
    expect(pub.totalSize).toBe(bundled.totalSize);
    expect(pub.safety).toMatchObject({ level: 'executable', label: 'Includes executable' });
    expect(pub.files.map((f) => f.id)).toEqual([pdfId, dmgId, pngId]);

    // Per-file delivery honors magic-byte inline safety for PDF/PNG and forces attachment on DMG
    const gotPdf = await ctx.app.request(
      `${ORIGIN}/api/public/files/${token}/files/${pdfId}?disposition=inline`,
    );
    expect(gotPdf.status).toBe(200);
    expect(gotPdf.headers.get('content-disposition')).toContain('inline');
    expect(new Uint8Array(await gotPdf.arrayBuffer())).toEqual(pdfBytes);

    const gotDmg = await ctx.app.request(
      `${ORIGIN}/api/public/files/${token}/files/${dmgId}?disposition=inline`,
    );
    expect(gotDmg.status).toBe(200);
    expect(gotDmg.headers.get('content-disposition')).toContain('attachment');
    expect(gotDmg.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await gotDmg.arrayBuffer())).toEqual(dmgBytes);

    const gotPng = await ctx.app.request(
      `${ORIGIN}/api/public/files/${token}/files/${pngId}?disposition=inline`,
    );
    expect(gotPng.status).toBe(200);
    expect(gotPng.headers.get('content-type')).toBe('image/png');
    expect(gotPng.headers.get('content-disposition')).toContain('inline');
    expect(new Uint8Array(await gotPng.arrayBuffer())).toEqual(pngBytes);

    // Zero IDOR: requesting another share's document ID through this token returns 404
    const crossShare = await ctx.app.request(
      `${ORIGIN}/api/public/files/${token}/files/${unrelated.detail.id}`,
    );
    expect(crossShare.status).toBe(404);

    // Revoking the link immediately revokes every file in the bundle
    expect(
      (
        await call(ctx.app, 'POST', `/api/documents/${pdfId}/revoke`, {
          cookie: ctx.member.cookie,
        })
      ).status,
    ).toBe(200);
    expect((await ctx.app.request(`${ORIGIN}/api/public/files/${token}`)).status).toBe(410);
    expect(
      (await ctx.app.request(`${ORIGIN}/api/public/files/${token}/files/${dmgId}`)).status,
    ).toBe(410);
    expect(
      (await ctx.app.request(`${ORIGIN}/api/public/files/${token}/files/${pngId}`)).status,
    ).toBe(410);
  });

  it('rejects invalid bundle requests (duplicates, unowned docs, already shared, incomplete)', async () => {
    const ctx = await setup();
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\nA');
    const readyId = await uploadBundlePart(ctx, {
      filename: 'a.pdf',
      contentType: 'application/pdf',
      bytes: pdfBytes,
    });
    const otherId = await uploadBundlePart(ctx, {
      filename: 'other.pdf',
      contentType: 'application/pdf',
      bytes: pdfBytes,
      cookie: ctx.other.cookie,
    });
    const alreadyShared = await uploadTiny(ctx, 'public', pdfBytes);
    const incomplete = await createDocument(ctx, createBody({ filename: 'wip.pdf' }));

    const postBundle = (documentIds: string[]) =>
      call(ctx.app, 'POST', '/api/documents/bundles', {
        cookie: ctx.member.cookie,
        json: { documentIds, access: 'public', expiry: { kind: 'days', days: 7 } },
      });

    expect((await postBundle([])).status).toBe(400);
    expect((await postBundle([readyId, readyId])).status).toBe(400);
    expect((await postBundle([readyId, otherId])).status).toBe(404);
    expect((await postBundle([readyId, alreadyShared.detail.id])).status).toBe(409);
    expect((await postBundle([readyId, incomplete.documentId])).status).toBe(409);
  });
});

describe('admin documents storage management and permanent deletion', () => {
  it('enforces admin-only access, reports workspace storage totals, deletes individual files or whole bundles from R2, and purges reclaimable space', async () => {
    const ctx = await setup();
    const admin = await signedIn(ctx.deps, 'admin');

    const pdfBytes = new TextEncoder().encode('%PDF-1.7\nActive deck content');
    const dmgBytes = new Uint8Array(64).fill(0x5a);
    const oldExeBytes = new Uint8Array(40).fill(0x4d);
    oldExeBytes[1] = 0x5a;

    // Member uploads a 2-file bundle (DMG + PDF)
    const startPart = async (
      filename: string,
      contentType: string,
      bytes: Uint8Array,
      cookie: string,
    ) => {
      const cRes = await call(ctx.app, 'POST', '/api/documents', {
        cookie,
        json: createBody({ filename, contentType, size: bytes.byteLength, access: 'public' }),
      });
      const { documentId } = (await cRes.json()) as { documentId: string };
      await ctx.app.request(`${ORIGIN}/api/documents/${documentId}/parts/1`, {
        method: 'PUT',
        headers: { ...csrfHeaders, Cookie: cookie, 'Content-Length': String(bytes.byteLength) },
        body: bytes,
      });
      await call(ctx.app, 'POST', `/api/documents/${documentId}/complete`, {
        cookie,
        json: { skipShare: true },
      });
      return documentId;
    };

    const dmgId = await startPart(
      'Vision.dmg',
      'application/x-apple-diskimage',
      dmgBytes,
      ctx.member.cookie,
    );
    const pdfId = await startPart('guide.pdf', 'application/pdf', pdfBytes, ctx.member.cookie);
    const bundleRes = await call(ctx.app, 'POST', '/api/documents/bundles', {
      cookie: ctx.member.cookie,
      json: {
        documentIds: [dmgId, pdfId],
        title: 'Desktop Release',
        access: 'public',
        expiry: { kind: 'days', days: 7 },
      },
    });
    expect(bundleRes.status).toBe(201);
    const bundle = (await bundleRes.json()) as { share: { url: string } };
    const bundleToken = bundle.share.url.split('/files/')[1] ?? '';

    // Other member uploads an exe and then revokes it -> becomes reclaimable
    const oldExe = await uploadTiny(ctx, 'public', oldExeBytes, {
      filename: 'OldSetup.exe',
      contentType: 'application/octet-stream',
    });
    expect(
      (
        await call(ctx.app, 'POST', `/api/documents/${oldExe.detail.id}/revoke`, {
          cookie: ctx.member.cookie,
        })
      ).status,
    ).toBe(200);

    // Non-admin member is forbidden (403) from admin list, delete, and purge
    expect(
      (await call(ctx.app, 'GET', '/api/admin/documents', { cookie: ctx.member.cookie })).status,
    ).toBe(403);
    expect(
      (
        await call(ctx.app, 'DELETE', `/api/admin/documents/${oldExe.detail.id}`, {
          cookie: ctx.member.cookie,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(ctx.app, 'POST', '/api/admin/documents/purge', {
          cookie: ctx.member.cookie,
          json: { mode: 'reclaimable' },
        })
      ).status,
    ).toBe(403);

    // Admin sees full workspace storage overview sorted largest-first
    const adminListRes = await call(ctx.app, 'GET', '/api/admin/documents', {
      cookie: admin.cookie,
    });
    expect(adminListRes.status).toBe(200);
    const adminList = (await adminListRes.json()) as {
      summary: {
        totalBytes: number;
        totalFiles: number;
        totalShares: number;
        activeCount: number;
        revokedCount: number;
        reclaimableCount: number;
        reclaimableBytes: number;
      };
      items: { id: string; title: string; totalSize: number; fileCount: number }[];
    };
    expect(adminList.summary).toMatchObject({
      totalBytes: dmgBytes.byteLength + pdfBytes.byteLength + oldExeBytes.byteLength,
      totalFiles: 3,
      totalShares: 2,
      activeCount: 1,
      revokedCount: 1,
      reclaimableCount: 1,
      reclaimableBytes: oldExeBytes.byteLength,
    });
    expect(adminList.items.map((item) => item.id)).toEqual([dmgId, oldExe.detail.id]);

    // Admin deletes ONLY the primary DMG from the 2-file bundle (?scope=file): R2 object freed, PDF stays live!
    const delOneRes = await call(ctx.app, 'DELETE', `/api/admin/documents/${dmgId}?scope=file`, {
      cookie: admin.cookie,
    });
    expect(delOneRes.status).toBe(200);
    expect(await delOneRes.json()).toMatchObject({
      deletedIds: [dmgId],
      deletedFiles: 1,
      freedBytes: dmgBytes.byteLength,
      shareDeleted: false,
    });
    expect((await env.BUCKET.list({ prefix: `documents/${dmgId}/` })).objects).toHaveLength(0);
    // Remaining PDF is still served on the same bundle token!
    const remainingPub = await ctx.app.request(`${ORIGIN}/api/public/files/${bundleToken}`);
    expect(remainingPub.status).toBe(200);
    const remainingJson = (await remainingPub.json()) as {
      fileCount: number;
      files: { id: string }[];
    };
    expect(remainingJson.fileCount).toBe(1);
    expect(remainingJson.files.map((f) => f.id)).toEqual([pdfId]);

    // Admin reclaims expired/revoked space: deletes revoked OldSetup.exe from R2, keeps active PDF untouched
    const purgeRes = await call(ctx.app, 'POST', '/api/admin/documents/purge', {
      cookie: admin.cookie,
      json: { mode: 'reclaimable' },
    });
    expect(purgeRes.status).toBe(200);
    expect(await purgeRes.json()).toMatchObject({
      deletedShares: 1,
      deletedFiles: 1,
      freedBytes: oldExeBytes.byteLength,
    });
    expect(
      (await env.BUCKET.list({ prefix: `documents/${oldExe.detail.id}/` })).objects,
    ).toHaveLength(0);
    expect((await ctx.app.request(`${ORIGIN}/api/public/files/${bundleToken}`)).status).toBe(200);

    // Admin permanently deletes the remaining bundle: R2 completely empty and public link dead (401/404)
    const delBundleRes = await call(ctx.app, 'DELETE', `/api/admin/documents/${pdfId}`, {
      cookie: admin.cookie,
    });
    expect(delBundleRes.status).toBe(200);
    expect(await delBundleRes.json()).toMatchObject({
      deletedIds: [pdfId],
      deletedFiles: 1,
      freedBytes: pdfBytes.byteLength,
      shareDeleted: true,
    });
    expect((await env.BUCKET.list({ prefix: 'documents/' })).objects).toHaveLength(0);

    // Verify audit trail recorded both delete and purge events
    const audits = await env.DB.prepare(
      `SELECT action FROM audit_log WHERE action IN ('document.delete', 'document.purge') ORDER BY rowid`,
    ).all<{ action: string }>();
    expect(audits.results.map((r) => r.action)).toEqual([
      'document.delete',
      'document.purge',
      'document.delete',
    ]);
  });

  it('rejects anonymous callers and invalid purge bodies', async () => {
    const ctx = await setup();
    const admin = await signedIn(ctx.deps, 'admin');
    const { detail } = await uploadTiny(ctx, 'public');

    expect((await call(ctx.app, 'GET', '/api/admin/documents')).status).toBe(401);
    expect((await call(ctx.app, 'DELETE', `/api/admin/documents/${detail.id}`)).status).toBe(401);
    expect(
      (await call(ctx.app, 'POST', '/api/admin/documents/purge', { json: { mode: 'reclaimable' } }))
        .status,
    ).toBe(401);

    expect(
      (
        await call(ctx.app, 'POST', '/api/admin/documents/purge', {
          cookie: admin.cookie,
          json: { mode: 'selected' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(ctx.app, 'POST', '/api/admin/documents/purge', {
          cookie: admin.cookie,
          json: { mode: 'selected', ids: [detail.id, detail.id] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(ctx.app, 'POST', '/api/admin/documents/purge', {
          cookie: admin.cookie,
          json: { mode: 'ids', ids: [detail.id] },
        })
      ).status,
    ).toBe(400);
  });

  it('filters and sorts the admin list, reclaims stale uploads, and expands selected purge to the whole bundle', async () => {
    const time = { t: START };
    const ctx = await setup({ clock: { now: () => time.t } });
    const admin = await signedIn(ctx.deps, 'admin');

    const pdfBytes = new TextEncoder().encode('%PDF-1.7\nFilter me');
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const pdf = await uploadTiny(ctx, 'public', pdfBytes, {
      filename: 'alpha-guide.pdf',
      contentType: 'application/pdf',
    });
    time.t += 1_000;
    const png = await uploadTiny(ctx, 'public', pngBytes, {
      filename: 'beta-shot.png',
      contentType: 'image/png',
    });
    time.t += 1_000;

    const skipShare = async (filename: string, contentType: string, bytes: Uint8Array) => {
      const created = await createDocument(
        ctx,
        createBody({ filename, contentType, size: bytes.byteLength, access: 'public' }),
      );
      expect(created.res.status).toBe(201);
      expect((await putPart(ctx, created.documentId, 1, bytes)).status).toBe(200);
      expect(
        (
          await call(ctx.app, 'POST', `/api/documents/${created.documentId}/complete`, {
            cookie: ctx.member.cookie,
            json: { skipShare: true },
          })
        ).status,
      ).toBe(200);
      return created.documentId;
    };
    const bundlePdf = await skipShare('bundle-a.pdf', 'application/pdf', pdfBytes);
    const bundlePng = await skipShare('bundle-b.png', 'image/png', pngBytes);
    const bundleRes = await call(ctx.app, 'POST', '/api/documents/bundles', {
      cookie: ctx.member.cookie,
      json: {
        documentIds: [bundlePdf, bundlePng],
        title: 'Release Pack',
        access: 'public',
        expiry: { kind: 'days', days: 7 },
      },
    });
    expect(bundleRes.status).toBe(201);
    const bundle = (await bundleRes.json()) as { share: { url: string } };
    const bundleToken = bundle.share.url.split('/files/')[1] ?? '';

    time.t += 1_000;
    const staleBytes = new TextEncoder().encode('%PDF-1.7\nstale');
    const stale = await createDocument(
      ctx,
      createBody({
        filename: 'stale-upload.pdf',
        contentType: 'application/pdf',
        size: staleBytes.byteLength,
        access: 'public',
      }),
    );
    expect(stale.res.status).toBe(201);
    expect((await putPart(ctx, stale.documentId, 1, staleBytes)).status).toBe(200);

    const newest = await call(ctx.app, 'GET', '/api/admin/documents?sort=newest', {
      cookie: admin.cookie,
    });
    expect(newest.status).toBe(200);
    const newestJson = (await newest.json()) as {
      items: { id: string; status: string; reclaimable: boolean; title: string }[];
    };
    expect(newestJson.items.map((item) => item.id)).toEqual([
      stale.documentId,
      bundlePdf,
      png.detail.id,
      pdf.detail.id,
    ]);

    const byName = await call(ctx.app, 'GET', '/api/admin/documents?q=alpha-guide', {
      cookie: admin.cookie,
    });
    expect(
      ((await byName.json()) as { items: { id: string }[] }).items.map((item) => item.id),
    ).toEqual([pdf.detail.id]);

    const activeOnly = await call(ctx.app, 'GET', '/api/admin/documents?status=active', {
      cookie: admin.cookie,
    });
    expect(
      ((await activeOnly.json()) as { items: { id: string }[] }).items.map((item) => item.id),
    ).toEqual([bundlePdf, pdf.detail.id, png.detail.id]);

    time.t = START + 61 * 60 * 1000;
    const staleList = await call(ctx.app, 'GET', '/api/admin/documents?status=reclaimable', {
      cookie: admin.cookie,
    });
    const staleJson = (await staleList.json()) as {
      summary: { reclaimableCount: number };
      items: { id: string; status: string; reclaimable: boolean }[];
    };
    expect(staleJson.summary.reclaimableCount).toBe(1);
    expect(staleJson.items).toEqual([
      expect.objectContaining({
        id: stale.documentId,
        status: 'uploading',
        reclaimable: true,
      }),
    ]);

    const stalePurge = await call(ctx.app, 'POST', '/api/admin/documents/purge', {
      cookie: admin.cookie,
      json: { mode: 'reclaimable' },
    });
    expect(stalePurge.status).toBe(200);
    expect(await stalePurge.json()).toMatchObject({
      deletedFiles: 1,
      deletedIds: [stale.documentId],
    });
    expect(
      (await env.BUCKET.list({ prefix: `documents/${stale.documentId}/` })).objects,
    ).toHaveLength(0);

    const selected = await call(ctx.app, 'POST', '/api/admin/documents/purge', {
      cookie: admin.cookie,
      json: { mode: 'selected', ids: [bundlePng] },
    });
    expect(selected.status).toBe(200);
    expect(await selected.json()).toMatchObject({
      deletedShares: 1,
      deletedFiles: 2,
      deletedIds: expect.arrayContaining([bundlePdf, bundlePng]),
    });
    expect((await env.BUCKET.list({ prefix: `documents/${bundlePdf}/` })).objects).toHaveLength(0);
    expect((await env.BUCKET.list({ prefix: `documents/${bundlePng}/` })).objects).toHaveLength(0);
    expect((await ctx.app.request(`${ORIGIN}/api/public/files/${bundleToken}`)).status).toBe(401);

    const leftover = await call(ctx.app, 'GET', '/api/admin/documents?status=active', {
      cookie: admin.cookie,
    });
    expect(
      ((await leftover.json()) as { items: { id: string }[] }).items.map((item) => item.id).sort(),
    ).toEqual([pdf.detail.id, png.detail.id].sort());
  });
});
