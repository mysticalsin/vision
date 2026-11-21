import {
  assertCan,
  BUYER_ROOM_PURGE_NOTICE,
  ConsentListQuery,
  CONSENT_POLICY_VERSION,
  noticeCookies,
  refusalErasesStoredEvents,
  resolveRetentionMonths,
  retentionPurgeMode,
  retentionSkipReason,
  SCOPE_DECISION_RETENTION_DAYS,
} from '@vision/core';
import { latestRetentionRun, rooms, settingsRepo } from '@vision/db';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { cursorOf, parseCursor, parseQuery } from '../validate.js';

const RETENTION_KEY = 'retentionMonths';

/** Read side of Privacy and security. It does not delete watch rows and it does not purge buyer data. */
export function adminPrivacySecurityRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/api/admin/privacy-security', async (c) => {
    assertCan(currentUser(c), 'settings.write');
    const stored = await settingsRepo.get(deps.db, RETENTION_KEY);
    const months = resolveRetentionMonths(stored);
    const usingDefault = !(
      typeof stored === 'number' &&
      Number.isInteger(stored) &&
      stored === months
    );
    return c.json({
      cookies: {
        banner: false,
        trackingCookies: false,
        trackingWaitsForAllow: true,
        necessary: noticeCookies(deps.config.auth.provider).map((cookie) => ({ ...cookie })),
      },
      consentRule: {
        policyVersion: CONSENT_POLICY_VERSION,
        recordsBeforeChoice: false,
        refusalStopsFutureEvents: true,
        refusalErasesStoredEvents: refusalErasesStoredEvents(),
        adminCanDisable: false,
      },
      videoAccess: {
        editedOn: 'screening',
        emptyLockMeans: 'anyone with the link',
        lockMeans: 'exact domains, plus invited addresses',
      },
      email: { normalises: true, maxCharacters: 254 },
      retention: {
        months,
        usingDefault,
        appliesTo: ['view events', 'audit log'],
        fixed: [
          { data: 'sign-in codes', period: '24 hours' },
          { data: 'read notifications', period: '90 days' },
          { data: 'buyer questions', period: BUYER_ROOM_PURGE_NOTICE },
          { data: 'calculator entries', period: BUYER_ROOM_PURGE_NOTICE },
          { data: 'champion-brief text', period: BUYER_ROOM_PURGE_NOTICE },
          { data: 'scope decisions', period: `${SCOPE_DECISION_RETENTION_DAYS} days` },
        ],
        purgeMode: retentionPurgeMode(deps.retentionPurge),
        purgeUnrecognised: retentionSkipReason(deps.retentionPurge) === 'unrecognised_mode',
        lastRun: await latestRetentionRun(deps.db),
      },
    });
  });

  app.get('/api/admin/privacy-security/consents', async (c) => {
    assertCan(currentUser(c), 'settings.write');
    const query = parseQuery(c, ConsentListQuery);
    const cursor = parseCursor(query.cursor);
    const page = await rooms.listConsentReceipts(
      deps.db,
      cursor === undefined ? { limit: query.limit } : { limit: query.limit, cursor },
    );
    return c.json({ items: page.items, nextCursor: cursorOf(page.nextCursor) });
  });

  return app;
}
