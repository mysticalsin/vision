import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MailerDisabledError } from '@vision/core';
import { createDb } from '@vision/db';
import {
  CloudflareEmailMailer,
  DevOutboxMailer,
  DisabledMailer,
  createMailer,
  mailerDepsForEnv,
  type EmailSendBinding,
} from '../src/index.js';

const db = createDb(env.DB);
const clock = { now: () => 1_700_000_000_000 };
const msg = { to: 'pat@client.com', subject: 'Hello', html: '<p>Hi</p>', text: 'Hi' };

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM dev_outbox').run();
});

describe('DevOutboxMailer', () => {
  it('stores the message in dev_outbox', async () => {
    await new DevOutboxMailer(db, clock).send(msg);
    const rows = await env.DB.prepare('SELECT * FROM dev_outbox').all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({
      to_email: 'pat@client.com',
      subject: 'Hello',
      html: '<p>Hi</p>',
      text: 'Hi',
      created_at: 1_700_000_000_000,
    });
    expect(rows.results[0]?.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('keeps every message', async () => {
    const mailer = new DevOutboxMailer(db, clock);
    await mailer.send(msg);
    await mailer.send({ ...msg, to: 'ana@client.com' });
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM dev_outbox').first<{
      n: number;
    }>();
    expect(count?.n).toBe(2);
  });
});

describe('DisabledMailer', () => {
  it('rejects with MailerDisabledError so callers can detect it', async () => {
    const err = await new DisabledMailer().send().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MailerDisabledError);
    expect(err).toMatchObject({
      name: 'MailerDisabledError',
      message: 'Email delivery is not configured',
    });
  });
});

describe('CloudflareEmailMailer', () => {
  function fakeBinding(impl?: EmailSendBinding['send']) {
    const send = vi.fn(impl ?? (() => Promise.resolve({ messageId: 'm1' })));
    return { binding: { send } satisfies EmailSendBinding, send };
  }

  it('sends through the binding with the configured sender', async () => {
    const { binding, send } = fakeBinding();
    await new CloudflareEmailMailer(binding, {
      email: 'no-reply@vision.example.com',
      name: 'Vision',
    }).send(msg);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      to: 'pat@client.com',
      from: { email: 'no-reply@vision.example.com', name: 'Vision' },
      subject: 'Hello',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
  });

  it('lets binding errors (E_* codes) reach the caller', async () => {
    const failure = Object.assign(new Error('Domain not onboarded'), {
      code: 'E_SENDER_NOT_VERIFIED',
    });
    const { binding } = fakeBinding(() => Promise.reject(failure));
    const err = await new CloudflareEmailMailer(binding, { email: 'a@b.com' })
      .send(msg)
      .catch((e: unknown) => e);
    expect(err).toBe(failure);
  });
});

describe('createMailer', () => {
  it('builds each kind', () => {
    const { binding } = { binding: { send: () => Promise.resolve({ messageId: 'x' }) } };
    const base = { db, clock };
    expect(createMailer('dev-outbox', base)).toBeInstanceOf(DevOutboxMailer);
    expect(createMailer('disabled', base)).toBeInstanceOf(DisabledMailer);
    expect(
      createMailer('cloudflare', { ...base, email: { binding, from: { email: 'a@b.com' } } }),
    ).toBeInstanceOf(CloudflareEmailMailer);
  });

  it('explains what is missing for cloudflare without a binding', () => {
    expect(() => createMailer('cloudflare', { db, clock })).toThrow(/custom-domain-and-email\.md/);
  });

  it('passes the binding through mailerDepsForEnv when present', () => {
    const binding = { send: () => Promise.resolve({ messageId: 'x' }) };
    const deps = mailerDepsForEnv(
      'cloudflare',
      { db, clock },
      { EMAIL: binding, EMAIL_FROM: 'no-reply@vision.example.com' },
    );
    const mailer = createMailer('cloudflare', deps);
    expect(mailer).toBeInstanceOf(CloudflareEmailMailer);
  });

  it('reports a configuration error when cloudflare lacks the binding or sender', () => {
    const binding = { send: () => Promise.resolve({ messageId: 'x' }) };
    expect(() => mailerDepsForEnv('cloudflare', { db, clock }, {})).toThrow(
      /Invalid configuration:.*EMAIL/,
    );
    expect(() => mailerDepsForEnv('cloudflare', { db, clock }, { EMAIL: binding })).toThrow(
      /EMAIL_FROM/,
    );
    expect(() => mailerDepsForEnv('cloudflare', { db, clock }, { EMAIL_FROM: 'a@b.com' })).toThrow(
      /EMAIL \(send_email binding\)/,
    );
    expect(mailerDepsForEnv('dev-outbox', { db, clock }, {})).toEqual({ db, clock });
  });

  it('dev-outbox factory output really writes to the outbox', async () => {
    await createMailer('dev-outbox', { db, clock }).send(msg);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM dev_outbox').first<{
      n: number;
    }>();
    expect(count?.n).toBe(1);
  });
});
