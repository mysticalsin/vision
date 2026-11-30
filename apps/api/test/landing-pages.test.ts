import { env } from 'cloudflare:test';
import { parseDocument } from '@vision/cf';
import { devOutbox, settingsRepo } from '@vision/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testConfig, testDeps } from './helpers.js';
import { askLandingModel, readLandingAsset, readLandingMark } from '../src/routes/landing-pages.js';

const deps = testDeps();
const app = testApp(deps);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const NOW = 1_700_000_000_000;

function codeFrom(text: string): string {
  const line = text.split('\n').find((item) => /^\d{6}$/.test(item.trim()));
  if (!line) throw new Error('missing code');
  return line.trim();
}

describe('landing page studio', () => {
  it('says when a recipient is not an email address', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: { recipientEmails: ['not-an-email'], expiresAt },
    });
    expect(created.status).toBe(400);
    expect(await created.json()).toMatchObject({ error: { message: 'Enter an email address' } });
    const empty = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: { recipientEmails: [], expiresAt },
    });
    expect(await empty.json()).toMatchObject({ error: { message: 'Add at least one recipient' } });
  });

  it('does not store an asset path on an anonymized share', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        film: '/landings/extra.mp4',
        anonymized: true,
      },
    });
    expect(created.status).toBe(400);
    expect(await created.json()).toMatchObject({
      error: { message: 'An anonymized page cannot use a Vision asset path.' },
    });
    const plain = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        film: '/landings/extra.mp4',
        anonymized: false,
      },
    });
    expect(plain.status).toBe(201);
  });

  it('does not store a film that names the customer on an anonymized share', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        film: 'https://cdn.example/amaris.mp4',
        anonymized: true,
      },
    });
    expect(created.status).toBe(400);
    expect(await created.json()).toMatchObject({
      error: { message: 'An anonymized page cannot use a film that names the customer.' },
    });
    const encoded = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        film: 'https://cdn.example/%61maris.mp4',
        anonymized: true,
      },
    });
    expect(encoded.status).toBe(400);
    const plain = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        film: 'https://cdn.example/amaris.mp4',
        anonymized: false,
      },
    });
    expect(plain.status).toBe(201);
    const kept = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        film: 'https://cdn.example/reel.mp4',
        anonymized: true,
      },
    });
    expect(kept.status).toBe(201);
    const montu = await call(app, 'POST', '/api/landing-pages/mantu/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        film: 'https://cdn.example/mantu-reel.mp4',
        anonymized: true,
      },
    });
    expect(montu.status).toBe(400);
  });

  it('does not name the customer before an anonymized share is opened', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: { recipientEmails: ['ada@example.com'], expiresAt, anonymized: true },
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { url: string };
    const token = body.url.split('/d/')[1] ?? '';
    const live = await call(app, 'GET', `/api/public/d/${token}`);
    expect(live.status).toBe(200);
    const preview = await live.json();
    expect(JSON.stringify(preview).toLowerCase()).not.toContain('amaris');
    expect(preview).toMatchObject({ page: '' });
    const named = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: { recipientEmails: ['ada@example.com'], expiresAt, anonymized: false },
    });
    const namedBody = (await named.json()) as { url: string };
    const namedToken = namedBody.url.split('/d/')[1] ?? '';
    const namedLive = await call(app, 'GET', `/api/public/d/${namedToken}`);
    expect(await namedLive.json()).toMatchObject({ page: 'amaris' });
  });

  it('does not name the customer on an anonymized download', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        downloadAllowed: true,
        anonymized: true,
      },
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { url: string };
    const token = body.url.split('/d/')[1] ?? '';
    const asked = await call(app, 'POST', `/api/public/d/${token}/otp/request`, {
      json: { email: 'ada@example.com' },
    });
    expect(asked.status).toBe(202);
    const messages = await devOutbox.listLatest(deps.db, 5, { to: 'ada@example.com' });
    const code = codeFrom(messages[0]?.text ?? '');
    const verified = await call(app, 'POST', `/api/public/d/${token}/otp/verify`, {
      json: { email: 'ada@example.com', code },
    });
    expect(verified.status).toBe(200);
    const cookie = (verified.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const file = await call(app, 'GET', `/api/public/d/${token}/txt`, { cookie });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toBe('attachment; filename="landing.txt"');
    expect((await file.text()).toLowerCase()).not.toContain('amaris');
    const named = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['bea@example.com'],
        expiresAt,
        downloadAllowed: true,
        anonymized: false,
      },
    });
    const namedBody = (await named.json()) as { url: string };
    const namedToken = namedBody.url.split('/d/')[1] ?? '';
    const namedAsked = await call(app, 'POST', `/api/public/d/${namedToken}/otp/request`, {
      json: { email: 'bea@example.com' },
    });
    expect(namedAsked.status).toBe(202);
    const namedMessages = await devOutbox.listLatest(deps.db, 5, { to: 'bea@example.com' });
    const namedCode = codeFrom(namedMessages[0]?.text ?? '');
    const namedVerified = await call(app, 'POST', `/api/public/d/${namedToken}/otp/verify`, {
      json: { email: 'bea@example.com', code: namedCode },
    });
    expect(namedVerified.status).toBe(200);
    const namedCookie = (namedVerified.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const namedFile = await call(app, 'GET', `/api/public/d/${namedToken}/txt`, {
      cookie: namedCookie,
    });
    expect(namedFile.headers.get('content-disposition')).toBe(
      'attachment; filename="amaris-landing.txt"',
    );
  });

  it('does not name the customer in an opened anonymized document', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: { recipientEmails: ['ada@example.com'], expiresAt, anonymized: true },
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { url: string };
    const token = body.url.split('/d/')[1] ?? '';
    const asked = await call(app, 'POST', `/api/public/d/${token}/otp/request`, {
      json: { email: 'ada@example.com' },
    });
    expect(asked.status).toBe(202);
    const messages = await devOutbox.listLatest(deps.db, 5, { to: 'ada@example.com' });
    const code = codeFrom(messages[0]?.text ?? '');
    const verified = await call(app, 'POST', `/api/public/d/${token}/otp/verify`, {
      json: { email: 'ada@example.com', code },
    });
    const cookie = (verified.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const view = await call(app, 'GET', `/api/public/d/${token}/view`, { cookie });
    expect(view.status).toBe(200);
    const opened = (await view.json()) as { page: { slug: string; anonymized: boolean } };
    expect(JSON.stringify(opened).toLowerCase()).not.toContain('amaris');
    expect(opened.page.anonymized).toBe(true);
    expect(opened.page.slug).toBe('');
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM landing_doc_sessions'),
      env.DB.prepare('DELETE FROM landing_doc_codes'),
      env.DB.prepare('DELETE FROM landing_doc_opens'),
      env.DB.prepare('DELETE FROM landing_doc_recipients'),
      env.DB.prepare('DELETE FROM landing_doc_shares'),
      env.DB.prepare('DELETE FROM dev_outbox'),
    ]);
  });

  it('shares one link, records a view only after the code, and keeps the proposal signed in', async () => {
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;

    expect(
      (
        await call(app, 'POST', '/api/landing-pages/amaris/shares', {
          json: { recipientEmails: ['ada@example.com'], expiresAt },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call(app, 'POST', '/api/landing-pages/amaris/shares', {
          cookie: member.cookie,
          json: { recipientEmails: ['ada@example.com'], expiresAt },
        })
      ).status,
    ).toBe(404);
    expect((await call(app, 'GET', '/api/landing-pages/amaris/docx')).status).toBe(401);
    expect((await call(app, 'GET', '/api/landing-pages/amaris/txt')).status).toBe(401);

    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['Ada@Example.com'],
        expiresAt,
        downloadAllowed: false,
        watermarkEnabled: false,
        anonymized: false,
      },
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { id: string; url: string };
    const token = body.url.split('/d/')[1] ?? '';
    expect(token).not.toBe('');

    const live = await call(app, 'GET', `/api/public/d/${token}`);
    expect(live.status).toBe(200);
    expect(await live.json()).toMatchObject({
      title: 'The film stays in the room.',
      page: 'amaris',
      passwordRequired: false,
    });

    const unknown = await call(app, 'GET', '/api/public/d/not-a-token');
    expect(unknown.status).toBe(404);
    await call(app, 'POST', `/api/landing-pages/shares/${body.id}/revoke`, {
      cookie: admin.cookie,
    });
    const revoked = await call(app, 'GET', `/api/public/d/${token}`);
    expect(revoked.status).toBe(404);
    expect(await revoked.json()).toEqual(await unknown.json());

    const again = await call(app, 'POST', '/api/landing-pages/mantu/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['ada@example.com'],
        expiresAt,
        downloadAllowed: false,
        film: 'https://cdn.example/chosen.mp4',
      },
    });
    const second = (await again.json()) as { url: string };
    const montu = second.url.split('/d/')[1] ?? '';
    const asked = await call(app, 'POST', `/api/public/d/${montu}/otp/request`, {
      json: { email: 'ada@example.com' },
    });
    expect(asked.status).toBe(202);
    const messages = await devOutbox.listLatest(deps.db, 5, { to: 'ada@example.com' });
    const code = codeFrom(messages[0]?.text ?? '');
    const verified = await call(app, 'POST', `/api/public/d/${montu}/otp/verify`, {
      json: { email: 'ada@example.com', code },
    });
    expect(verified.status).toBe(200);
    const setCookie = verified.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('Path=/api/public/d');
    expect(setCookie).not.toMatch(/Path=\/;/);
    const cookie = setCookie.split(';')[0] ?? '';
    const view = await call(app, 'GET', `/api/public/d/${montu}/view`, { cookie });
    expect(view.status).toBe(200);
    const viewed = (await view.json()) as {
      page: { name: string; anonymized: boolean };
      download: boolean;
    };
    expect(viewed.page.name).toBe('Mantu');
    expect(viewed.page.anonymized).toBe(false);
    expect(viewed.download).toBe(false);
    const blocked = await call(app, 'GET', `/api/public/d/${montu}/docx`, { cookie });
    expect(blocked.status).toBe(403);
    const blockedText = await call(app, 'GET', `/api/public/d/${montu}/txt`, { cookie });
    expect(blockedText.status).toBe(403);

    const plain = await call(app, 'GET', `/api/public/d/${montu}/view`);
    expect(plain.status).toBe(401);
    const file = await call(app, 'GET', '/api/landing-pages/amaris/docx', { cookie: admin.cookie });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe(DOCX);
    expect(await parseDocument(new Uint8Array(await file.arrayBuffer()), DOCX)).toContain(
      'The film stays in the room.',
    );
    const text = await call(app, 'GET', '/api/landing-pages/amaris/txt', { cookie: admin.cookie });
    expect(text.status).toBe(200);
    expect(text.headers.get('content-type')).toContain('text/plain');
    const words = await text.text();
    expect(words).toContain('The film stays in the room.');
    expect(words).not.toContain('<');
    const listed = await call(app, 'GET', '/api/landing-pages/mantu/shares', {
      cookie: admin.cookie,
    });
    const shares = (await listed.json()) as {
      shares: { id: string; opens: number; film: string | null }[];
    };
    expect(shares.shares[0]?.opens).toBe(1);
    expect(shares.shares[0]?.film).toBe('https://cdn.example/chosen.mp4');
    expect(shares.shares[0]).not.toHaveProperty('passwordHash');
    expect((shares.shares[0] as { password?: boolean }).password).toBe(false);
    const locked = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: {
        recipientEmails: ['bea@example.com'],
        expiresAt,
        password: 'correct horse',
        downloadAllowed: false,
      },
    });
    expect(locked.status).toBe(201);
    const lockedList = await call(app, 'GET', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
    });
    const lockedShares = (await lockedList.json()) as {
      shares: { password?: boolean }[];
    };
    expect(lockedShares.shares[0]).not.toHaveProperty('passwordHash');
    expect(lockedShares.shares[0]?.password).toBe(true);
    expect(JSON.stringify(lockedShares)).not.toContain('correct horse');
    const reveal = await call(
      app,
      'GET',
      `/api/landing-pages/shares/${shares.shares[0]?.id}/link`,
      {
        cookie: admin.cookie,
      },
    );
    expect(reveal.status).toBe(200);
    expect(((await reveal.json()) as { url: string }).url).toContain(`/d/${montu}`);
  });

  it('does not return the link after the share is revoked', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: { recipientEmails: ['ada@example.com'], expiresAt },
    });
    expect(created.status).toBe(201);
    const listed = await call(app, 'GET', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
    });
    const id = ((await listed.json()) as { shares: { id: string }[] }).shares[0]?.id ?? '';
    const live = await call(app, 'GET', `/api/landing-pages/shares/${id}/link`, {
      cookie: admin.cookie,
    });
    expect(live.status).toBe(200);
    const revoked = await call(app, 'POST', `/api/landing-pages/shares/${id}/revoke`, {
      cookie: admin.cookie,
    });
    expect(revoked.status).toBe(200);
    const dead = await call(app, 'GET', `/api/landing-pages/shares/${id}/link`, {
      cookie: admin.cookie,
    });
    expect(dead.status).toBe(404);
  });

  it('places the supplied Mantu mark in the named document', async () => {
    const mark = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x4d, 0x41, 0x52, 0x4b,
    ]);
    const markedDeps = testDeps({ landingMark: async () => mark });
    const marked = testApp(markedDeps);
    const admin = await signedIn(markedDeps, 'admin');
    const mantu = await call(marked, 'GET', '/api/landing-pages/mantu/pptx', {
      cookie: admin.cookie,
    });
    expect(mantu.status).toBe(200);
    expect(containsBytes(new Uint8Array(await mantu.arrayBuffer()), mark)).toBe(true);
    const amaris = await call(marked, 'GET', '/api/landing-pages/amaris/pptx', {
      cookie: admin.cookie,
    });
    expect(amaris.status).toBe(200);
    expect(containsBytes(new Uint8Array(await amaris.arrayBuffer()), mark)).toBe(false);
    const word = await call(marked, 'GET', '/api/landing-pages/mantu/docx', {
      cookie: admin.cookie,
    });
    expect(word.status).toBe(200);
    expect(containsBytes(new Uint8Array(await word.arrayBuffer()), mark)).toBe(true);
  });

  it('reads the supplied mark from the site assets', async () => {
    const mark = Uint8Array.from([1, 2, 3, 4]);
    let asked = '';
    const bytes = await readLandingMark(async (url) => {
      asked = url;
      return new Response(mark);
    });
    expect(asked).toBe('https://vision.local/brand/symbol-white.png');
    expect(bytes).toEqual(mark);
    const missing = await readLandingMark(async () => new Response(null, { status: 404 }));
    expect(missing).toBeNull();
    const outside = await readLandingAsset(async () => {
      throw new Error('an outside address must not be fetched');
    }, 'https://cdn.example/reel.mp4');
    expect(outside).toBeNull();
    let filmUrl = '';
    const filmBytes = await readLandingAsset(async (url) => {
      filmUrl = url;
      return new Response(Uint8Array.from([9]));
    }, '/landings/mantu.mp4');
    expect(filmUrl).toBe('https://vision.local/landings/mantu.mp4');
    expect(filmBytes).toEqual(Uint8Array.from([9]));
    let stillUrl = '';
    const stillBytes = await readLandingAsset(async (url) => {
      stillUrl = url;
      return new Response(Uint8Array.from([8]));
    }, '/landings/mantu.jpg');
    expect(stillUrl).toBe('https://vision.local/landings/mantu.jpg');
    expect(stillBytes).toEqual(Uint8Array.from([8]));
  });

  it('puts the page film in the named document', async () => {
    const film = Uint8Array.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x6f, 0x6e, 0x74,
    ]);
    const asked: string[] = [];
    const filmedDeps = testDeps({
      landingAsset: async (path) => {
        asked.push(path);
        return path === '/landings/mantu.mp4' ? film : null;
      },
    });
    const filmed = testApp(filmedDeps);
    const admin = await signedIn(filmedDeps, 'admin');
    const deck = await call(filmed, 'GET', '/api/landing-pages/mantu/pptx', {
      cookie: admin.cookie,
    });
    expect(deck.status).toBe(200);
    expect(containsBytes(new Uint8Array(await deck.arrayBuffer()), film)).toBe(true);
    expect(asked).toEqual(['/landings/mantu.mp4', '/landings/mantu.jpg']);
    const hidden = await call(filmed, 'GET', '/api/landing-pages/mantu/pptx?anon=1', {
      cookie: admin.cookie,
    });
    expect(hidden.status).toBe(200);
    expect(containsBytes(new Uint8Array(await hidden.arrayBuffer()), film)).toBe(false);
  });

  it('returns the landing side files to staff', async () => {
    const admin = await signedIn(deps, 'admin');
    expect((await call(app, 'GET', '/api/landing-pages/mantu/pack')).status).toBe(401);
    const mantu = await call(app, 'GET', '/api/landing-pages/mantu/pack', { cookie: admin.cookie });
    expect(mantu.status).toBe(200);
    const body = (await mantu.json()) as {
      artifacts: {
        'design-tokens': { accent: string };
        'qa-report': { passed: boolean };
        'recon-report': { customer: string };
      };
    };
    const packed = JSON.stringify(body);
    expect(packed).not.toContain('Art Director');
    expect(packed).not.toContain('Visual Critic');
    expect(packed).not.toContain('UX Architect');
    expect(packed).not.toContain('Frontend Builder');
    expect(body.artifacts['design-tokens'].accent).toBe('#6600AE');
    expect(body.artifacts['qa-report'].passed).toBe(true);
    expect(body.artifacts['recon-report'].customer).toBe('Mantu');
    const amaris = await call(app, 'GET', '/api/landing-pages/amaris/pack', {
      cookie: admin.cookie,
    });
    expect(amaris.status).toBe(200);
    const painted = (await amaris.json()) as { artifacts: { 'design-tokens': { accent: string } } };
    expect(painted.artifacts['design-tokens'].accent).toBe('#1C2567');
  });

  it('tells staff when someone outside the recipient list opened the document', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/mantu/shares', {
      cookie: admin.cookie,
      json: { recipientEmails: ['ada@example.com'], expiresAt },
    });
    expect(created.status).toBe(201);
    const token = ((await created.json()) as { url: string }).url.split('/d/')[1] ?? '';
    const before = await call(app, 'GET', '/api/landing-pages/mantu/shares', {
      cookie: admin.cookie,
    });
    const quiet = (await before.json()) as { shares: { forwarded?: number; opens: number }[] };
    expect(quiet.shares[0]?.opens).toBe(0);
    expect(quiet.shares[0]?.forwarded).toBe(0);
    const asked = await call(app, 'POST', `/api/public/d/${token}/otp/request`, {
      json: { email: 'bea@example.com' },
    });
    expect(asked.status).toBe(202);
    const messages = await devOutbox.listLatest(deps.db, 5, { to: 'bea@example.com' });
    const code = codeFrom(messages[0]?.text ?? '');
    const verified = await call(app, 'POST', `/api/public/d/${token}/otp/verify`, {
      json: { email: 'bea@example.com', code },
    });
    expect(verified.status).toBe(200);
    const cookie = (verified.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect((await call(app, 'GET', `/api/public/d/${token}/view`, { cookie })).status).toBe(200);
    const listed = await call(app, 'GET', '/api/landing-pages/mantu/shares', {
      cookie: admin.cookie,
    });
    const body = (await listed.json()) as { shares: { forwarded?: number; opens: number }[] };
    expect(body.shares[0]?.opens).toBe(1);
    expect(body.shares[0]?.forwarded).toBe(1);
  });

  it('names the address that opened the document', async () => {
    const admin = await signedIn(deps, 'admin');
    const expiresAt = NOW + 7 * 24 * 60 * 60 * 1000;
    const created = await call(app, 'POST', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
      json: { recipientEmails: ['ada@example.com'], expiresAt },
    });
    expect(created.status).toBe(201);
    const token = ((await created.json()) as { url: string }).url.split('/d/')[1] ?? '';
    const asked = await call(app, 'POST', `/api/public/d/${token}/otp/request`, {
      json: { email: 'bea@example.com' },
    });
    expect(asked.status).toBe(202);
    const messages = await devOutbox.listLatest(deps.db, 5, { to: 'bea@example.com' });
    const code = codeFrom(messages[0]?.text ?? '');
    const verified = await call(app, 'POST', `/api/public/d/${token}/otp/verify`, {
      json: { email: 'bea@example.com', code },
    });
    expect(verified.status).toBe(200);
    const cookie = (verified.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect((await call(app, 'GET', `/api/public/d/${token}/view`, { cookie })).status).toBe(200);
    const listed = await call(app, 'GET', '/api/landing-pages/amaris/shares', {
      cookie: admin.cookie,
    });
    const body = (await listed.json()) as {
      shares: { opened?: { email: string }[] }[];
    };
    expect(body.shares[0]?.opened?.map((open) => open.email)).toEqual(['bea@example.com']);
  });

  it('keeps an Anthropic key on the server and leaves an empty key unused', async () => {
    const config = testConfig();
    config.secrets = { ...config.secrets, mcpCredentialKey: 'k'.repeat(32) };
    const keyed = testDeps({ config });
    const keyedApp = testApp(keyed);
    const admin = await signedIn(keyed, 'admin');
    const secret = 'test-anthropic-key-value';
    expect((await call(keyedApp, 'GET', '/api/landing-pages/model-key')).status).toBe(401);
    const empty = await call(keyedApp, 'GET', '/api/landing-pages/model-key', {
      cookie: admin.cookie,
    });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ saved: false });
    const cleared = await call(keyedApp, 'PUT', '/api/landing-pages/model-key', {
      cookie: admin.cookie,
      json: { key: '   ' },
    });
    expect(await cleared.json()).toEqual({ saved: false });
    const saved = await call(keyedApp, 'PUT', '/api/landing-pages/model-key', {
      cookie: admin.cookie,
      json: { key: secret },
    });
    expect(saved.status).toBe(200);
    const savedBody = JSON.stringify(await saved.json());
    expect(savedBody).toBe('{"saved":true}');
    expect(savedBody).not.toContain(secret);
    const stored = JSON.stringify(await settingsRepo.get(keyed.db, 'landing-model-anthropic'));
    expect(stored).not.toContain(secret);
    const again = await call(keyedApp, 'GET', '/api/landing-pages/model-key', {
      cookie: admin.cookie,
    });
    expect(JSON.stringify(await again.json())).toBe('{"saved":true}');
    const pack = await call(keyedApp, 'GET', '/api/landing-pages/mantu/pack', {
      cookie: admin.cookie,
    });
    const packed = JSON.stringify(await pack.json());
    expect(pack.status).toBe(200);
    expect(packed).toContain('"passed":true');
    expect(packed).not.toContain(secret);
    expect(packed).not.toContain('Art Director');
    const gone = await call(keyedApp, 'PUT', '/api/landing-pages/model-key', {
      cookie: admin.cookie,
      json: { key: '' },
    });
    expect(await gone.json()).toEqual({ saved: false });
    const header = new Headers();
    const vote = await askLandingModel(
      secret,
      { name: 'Mantu', slug: 'mantu' },
      async (_url, init) => {
        new Headers(init?.headers).forEach((value, name) => header.set(name, value));
        return new Response(JSON.stringify({ content: [{ text: 'yes' }] }), { status: 200 });
      },
    );
    expect(vote).toBe(true);
    expect(header.get('x-api-key')).toBe(secret);
    const refused = await askLandingModel(secret, { name: 'Mantu', slug: 'mantu' }, async () => {
      return new Response(JSON.stringify({ content: [{ text: 'no' }] }), { status: 200 });
    });
    expect(refused).toBe(false);
    const quiet = await askLandingModel(secret, { name: 'Mantu', slug: 'mantu' }, async () => {
      return new Response(JSON.stringify({ content: [{ text: `no ${secret}` }] }), { status: 200 });
    });
    expect(quiet).toBeNull();
  });
});

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    let same = true;
    for (let index = 0; index < needle.length; index += 1) {
      if (haystack[start + index] !== needle[index]) {
        same = false;
        break;
      }
    }
    if (same) return true;
  }
  return false;
}
