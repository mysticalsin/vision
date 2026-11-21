import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, devOutbox } from '@vision/db';
import { onError } from '../src/middleware/errors.js';
import { devRoutes } from '../src/routes/dev.js';
import type { AppEnv } from '../src/types.js';
import { ORIGIN, testApp, testConfig, testDeps } from './helpers.js';

const db = createDb(env.DB);
const LOOPBACK = 'http://127.0.0.1';

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM dev_outbox').run();
});

async function seed(n: number) {
  for (let i = 0; i < n; i++) {
    await devOutbox.create(db, {
      toEmail: `user${i}@mantu.com`,
      subject: `Subject ${i}`,
      html: `<p>html ${i}</p>`,
      text: `text ${i}`,
      createdAt: 1_700_000_000_000 + i,
    });
  }
}

/** Production config: the outbox must stay closed even on a loopback URL. */
function productionConfig() {
  return testConfig({
    ENVIRONMENT: 'production',
    APP_ORIGIN: ORIGIN,
    MAILER: 'disabled',
    AI_PROVIDER: 'workers-ai',
    MEDIA_PROVIDER: 'container',
  });
}

describe('GET /api/dev/outbox', () => {
  it.each(['development', 'e2e'])(
    'lists the latest 50 messages (newest first, no html) on loopback in %s',
    async (environment) => {
      await seed(55);
      const app = testApp({ config: testConfig({ ENVIRONMENT: environment }) });
      const res = await app.request(`${LOOPBACK}/api/dev/outbox`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>[];
      expect(body).toHaveLength(50);
      expect(body[0]).toEqual({
        to: 'user54@mantu.com',
        subject: 'Subject 54',
        text: 'text 54',
        createdAt: 1_700_000_000_054,
      });
      expect(body.at(-1)).toMatchObject({ to: 'user5@mantu.com' });
      expect(JSON.stringify(body)).not.toContain('html');
    },
  );

  it.each([
    'http://127.0.0.1',
    'http://localhost',
    'http://[::1]',
    'http://127.1',
    'https://localhost:8788',
    'https://127.0.0.1:8789',
    'http://[::ffff:7f00:1]',
  ])('answers a loopback host (%s)', async (origin) => {
    await seed(1);
    const res = await testApp().request(`${origin}/api/dev/outbox`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      {
        to: 'user0@mantu.com',
        subject: 'Subject 0',
        text: 'text 0',
        createdAt: 1_700_000_000_000,
      },
    ]);
  });

  it.each(['development', 'e2e'])(
    'hides message bodies from a non-loopback host in %s',
    async (environment) => {
      await seed(1);
      const app = testApp({ config: testConfig({ ENVIRONMENT: environment }) });
      const res = await app.request(`${ORIGIN}/api/dev/outbox`);
      expect(res.status).toBe(404);
      const body = await res.text();
      expect(body).not.toContain('text 0');
      expect(body).not.toContain('user0@mantu.com');
      expect(JSON.parse(body)).toEqual({ error: { code: 'not_found', message: 'Not found' } });
    },
  );

  it.each([
    'http://127.0.0.1.evil.example',
    'http://localhost.evil',
    'http://0.0.0.0',
    'http://127.0.0.2',
    'http://[::2]',
    'http://[::ffff:0:7f00:1]',
    'http://localtest.me',
  ])('does not treat %s as loopback', async (origin) => {
    await seed(1);
    const res = await testApp().request(`${origin}/api/dev/outbox`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('text 0');
  });

  it('filters by recipient and since before the limit applies', async () => {
    await seed(55);
    const app = testApp();
    const one = await app.request(`${LOOPBACK}/api/dev/outbox?to=user0@mantu.com`);
    expect(((await one.json()) as { to: string }[]).map((m) => m.to)).toEqual(['user0@mantu.com']);
    const since = await app.request(`${LOOPBACK}/api/dev/outbox?since=1700000000053`);
    expect(((await since.json()) as { to: string }[]).map((m) => m.to)).toEqual([
      'user54@mantu.com',
      'user53@mantu.com',
    ]);
    const none = await app.request(
      `${LOOPBACK}/api/dev/outbox?to=user0@mantu.com&since=1700000000001`,
    );
    expect(await none.json()).toEqual([]);
  });

  it('rejects a since that is not epoch milliseconds', async () => {
    const res = await testApp().request(`${LOOPBACK}/api/dev/outbox?since=yesterday`);
    expect(res.status).toBe(400);
  });

  it('returns an empty list for an empty outbox', async () => {
    const res = await testApp().request(`${LOOPBACK}/api/dev/outbox`);
    expect(await res.json()).toEqual([]);
  });

  it('is not registered in production: 404 on a public host and on loopback', async () => {
    await seed(1);
    const app = testApp({ config: productionConfig() });
    for (const url of [`${ORIGIN}/api/dev/outbox`, `${LOOPBACK}/api/dev/outbox`]) {
      const res = await app.request(url);
      expect(res.status).toBe(404);
      const body = await res.text();
      expect(body).not.toContain('text 0');
      expect(JSON.parse(body)).toEqual({ error: { code: 'not_found', message: 'Not found' } });
    }
  });

  it('returns 404 in production even if the route is mounted on loopback', async () => {
    await seed(1);
    const app = new Hono<AppEnv>();
    app.onError(onError);
    app.route('/', devRoutes(testDeps({ config: productionConfig() })));
    const res = await app.request(`${LOOPBACK}/api/dev/outbox`);
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).not.toContain('text 0');
    expect(JSON.parse(body)).toEqual({ error: { code: 'not_found', message: 'Not found' } });
  });
});
