import { AppError } from '@vision/core';
import { devOutbox } from '@vision/db';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';

const OUTBOX_LIMIT = 50;

/**
 * Hosts that are loopback after WHATWG URL parsing. `127.1` and the other IPv4 spellings of
 * 127.0.0.1 collapse to `127.0.0.1`; IPv4-mapped loopback collapses to `::ffff:7f00:1`.
 */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '::ffff:7f00:1',
]);

/** True when the request URL itself names a loopback host. A public host, tunnel, or lookalike does not. */
function isLoopbackUrl(url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return false;
  }
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * Development and e2e only (createApp does not register these routes in production).
 * The handler refuses again unless the environment is development or e2e AND the request URL is
 * loopback, so a deployed or tunneled worker cannot hand out sign-in codes. The dev outbox is where
 * MAILER=dev-outbox "sends" those codes, so the local harness can read them.
 */
export function devRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // `?to=<address>` and `?since=<epoch ms>` narrow the list before the limit applies, so a test can find its own
  // newest message however busy the outbox is.
  app.get('/api/dev/outbox', async (c) => {
    if (
      (deps.config.environment !== 'development' && deps.config.environment !== 'e2e') ||
      !isLoopbackUrl(c.req.url)
    ) {
      throw new AppError('not_found', 'Not found');
    }
    const to = c.req.query('to');
    const sinceText = c.req.query('since');
    const since = sinceText === undefined ? undefined : Number(sinceText);
    if (since !== undefined && !Number.isSafeInteger(since)) {
      throw new AppError('validation', 'since must be epoch milliseconds');
    }
    const messages = await devOutbox.listLatest(deps.db, OUTBOX_LIMIT, {
      ...(to !== undefined ? { to } : {}),
      ...(since !== undefined ? { since } : {}),
    });
    return c.json(
      messages.map((m) => ({
        to: m.toEmail,
        subject: m.subject,
        text: m.text,
        createdAt: m.createdAt,
      })),
    );
  });

  return app;
}
