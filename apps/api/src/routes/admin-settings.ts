import {
  assertCan,
  PutRoomSettingsBody,
  PutSettingsBody,
  resolveRetentionMonths,
  resolveRightsGate,
  ROOM_SETTING_KEYS,
} from '@vision/core';
import { settingsRepo } from '@vision/db';
import { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { parseJson } from '../validate.js';

const RETENTION_KEY = 'retentionMonths';

/** Platform settings: retention (editable) and the AI provider (read-only, from configuration). */
export function adminSettingsRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config } = deps;

  async function view() {
    const stored = await settingsRepo.get(db, RETENTION_KEY);
    // A stored value outside the allowed range (edited by hand) falls back to the default rather than being served.
    const retentionMonths = resolveRetentionMonths(stored);
    const rightsGate = await settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate);
    return {
      retentionMonths,
      rightsGate: resolveRightsGate(rightsGate),
      aiProvider: config.aiProvider,
    };
  }

  app.get('/api/admin/settings', async (c) => {
    assertCan(currentUser(c), 'settings.write');
    return c.json(await view());
  });

  app.put('/api/admin/settings', async (c) => {
    assertCan(currentUser(c), 'settings.write');
    const body = await parseJson(c, PutSettingsBody);
    const before = await view();
    await settingsRepo.put(
      db,
      RETENTION_KEY,
      body.retentionMonths,
      auditFor(deps, c, {
        action: 'settings.update',
        targetType: 'settings',
        targetId: RETENTION_KEY,
        metadata: { from: before.retentionMonths, to: body.retentionMonths },
        at: clock.now(),
      }),
    );
    return c.json(await view());
  });

  /** The screening room policy: the rights gate for new links. Watch analytics always wait for the viewer's choice. */
  app.put('/api/admin/settings/rooms', async (c) => {
    assertCan(currentUser(c), 'settings.write');
    const body = await parseJson(c, PutRoomSettingsBody);
    const before = await view();
    const at = clock.now();
    for (const key of ['rightsGate'] as const) {
      const stored = await settingsRepo.get(db, ROOM_SETTING_KEYS[key]);
      // A stored value that only resolves to its value (other case, or unknown and failing closed) is rewritten.
      const canonical = stored === undefined || stored === before[key];
      if (before[key] === body[key] && canonical) continue;
      await settingsRepo.put(
        db,
        ROOM_SETTING_KEYS[key],
        body[key],
        auditFor(deps, c, {
          action: 'settings.rooms_update',
          targetType: 'settings',
          targetId: ROOM_SETTING_KEYS[key],
          metadata: {
            from: before[key],
            to: body[key],
            // `from` is the resolved value, so a hand-edited one would vanish; keep what was stored.
            ...(canonical ? {} : { stored }),
          },
          at,
        }),
      );
    }
    return c.json(await view());
  });

  return app;
}
