import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_DOCUMENT_BYTES, UPLOAD_PART_SIZE, type DirectUploadSigner } from '@vision/core';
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
  bytes = new TextEncoder().encode('SECRET-BYTES'),
) {
  const created = await createDocument(
    ctx,
    createBody({ access, size: bytes.byteLength, filename: 'brief.pdf' }),
  );
  expect(created.res.status).toBe(201);
  expect((await putPart(ctx, created.documentId, 1, bytes)).status).toBe(200);
  const done = await call(ctx.app, 'POST', `/api/documents/${created.documentId}/complete`, {
    cookie: ctx.member.cookie,
  });
  expect(done.status).toBe(200);
  const detail = (await done.json()) as {
    id: string;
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

  it('rejects a file over 3 GiB and accepts an executable the old list refused', async () => {
    const ctx = await setup();
    expect(
      (await createDocument(ctx, createBody({ size: MAX_DOCUMENT_BYTES + 1 }))).res.status,
    ).toBe(400);
    expect(
      (
        await createDocument(
          ctx,
          createBody({ filename: 'run.exe', contentType: 'application/octet-stream' }),
        )
      ).res.status,
    ).toBe(201);
    expect(
      (await createDocument(ctx, createBody({ filename: 'brief.pdf', contentType: 'text/html' })))
        .res.status,
    ).toBe(201);
  });
});

describe('any file type', () => {
  it('stores a disk image, an executable, and HTML, and downloads them as attachments', async () => {
    const ctx = await setup();
    const samples = [
      {
        filename: 'Vision.dmg',
        contentType: 'application/octet-stream',
        bytes: Uint8Array.of(0x78, 0x01, 0x73, 0x0d),
      },
      {
        filename: 'setup.exe',
        contentType: 'application/x-msdownload',
        bytes: Uint8Array.of(0x4d, 0x5a, 0x90, 0x00),
      },
      {
        filename: 'page.html',
        contentType: 'text/html',
        bytes: new TextEncoder().encode('<script>alert(1)</script>'),
      },
    ];
    for (const sample of samples) {
      const created = await createDocument(
        ctx,
        createBody({
          filename: sample.filename,
          size: sample.bytes.byteLength,
          contentType: sample.contentType,
          access: 'public',
        }),
      );
      expect(created.res.status, sample.filename).toBe(201);
      expect((await putPart(ctx, created.documentId, 1, sample.bytes)).status).toBe(200);
      const done = await call(ctx.app, 'POST', `/api/documents/${created.documentId}/complete`, {
        cookie: ctx.member.cookie,
      });
      expect(done.status, sample.filename).toBe(200);
      const detail = (await done.json()) as {
        contentType: string;
        preview: boolean;
        share: { url: string; accessMode: string };
      };
      expect(detail.share.accessMode).toBe('public');
      expect(detail.contentType).toBe('application/octet-stream');
      expect(detail.preview).toBe(false);
      const token = detail.share.url.split('/files/')[1] ?? '';
      const file = await ctx.app.request(
        `${ORIGIN}/api/public/files/${token}/file?disposition=inline`,
      );
      expect(file.status, sample.filename).toBe(200);
      expect(file.headers.get('content-type')).toBe('application/octet-stream');
      expect(file.headers.get('content-disposition')).toContain('attachment');
      expect(file.headers.get('content-disposition')).not.toContain('inline');
      expect(file.headers.get('x-content-type-options')).toBe('nosniff');
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(sample.bytes);
    }
  });

  it('keeps a PDF on its extension type when the browser declares HTML', async () => {
    const ctx = await setup();
    const bytes = new TextEncoder().encode('%PDF-1.4');
    const created = await createDocument(
      ctx,
      createBody({
        filename: 'brief.pdf',
        size: bytes.byteLength,
        contentType: 'text/html',
        access: 'public',
      }),
    );
    expect(created.res.status).toBe(201);
    expect((await putPart(ctx, created.documentId, 1, bytes)).status).toBe(200);
    const done = await call(ctx.app, 'POST', `/api/documents/${created.documentId}/complete`, {
      cookie: ctx.member.cookie,
    });
    expect(done.status).toBe(200);
    const detail = (await done.json()) as { contentType: string; share: { url: string } };
    expect(detail.contentType).toBe('application/pdf');
    const token = detail.share.url.split('/files/')[1] ?? '';
    const file = await ctx.app.request(
      `${ORIGIN}/api/public/files/${token}/file?disposition=inline`,
    );
    expect(file.headers.get('content-type')).toContain('application/pdf');
    expect(file.headers.get('content-disposition')).toContain('inline');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
  });

  it('does not serve an email-gated executable without a session', async () => {
    const ctx = await setup();
    const bytes = Uint8Array.of(0x4d, 0x5a);
    const created = await createDocument(
      ctx,
      createBody({
        filename: 'run.exe',
        size: bytes.byteLength,
        contentType: 'application/octet-stream',
        access: 'email',
      }),
    );
    expect(created.res.status).toBe(201);
    expect((await putPart(ctx, created.documentId, 1, bytes)).status).toBe(200);
    const done = await call(ctx.app, 'POST', `/api/documents/${created.documentId}/complete`, {
      cookie: ctx.member.cookie,
    });
    expect(done.status).toBe(200);
    const detail = (await done.json()) as { share: { url: string; accessMode: string } };
    expect(detail.share.accessMode).toBe('email');
    const token = detail.share.url.split('/files/')[1] ?? '';
    const locked = await ctx.app.request(`${ORIGIN}/api/public/files/${token}/file`);
    expect(locked.status).toBe(401);
    const body = new Uint8Array(await locked.arrayBuffer());
    expect(body).not.toEqual(bytes);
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
    expect(new TextDecoder().decode(await anon.arrayBuffer())).toBe('SECRET-BYTES');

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
    const { token } = await uploadTiny(ctx, 'public', new TextEncoder().encode('PUBLIC-OK'));
    expect((await ctx.app.request(`${ORIGIN}/api/public/files/${token}`)).status).toBe(200);
    const file = await ctx.app.request(`${ORIGIN}/api/public/files/${token}/file`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe('PUBLIC-OK');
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
});
