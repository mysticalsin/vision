import {
  abortForErase,
  AppError,
  assertCan,
  enforcePrivacyEraseLimit,
  enforcePrivacyExportLimit,
  PrivacyEraseBody,
  PrivacyExportBody,
  UPLOAD_TENANT_ID,
} from '@vision/core';
import { privacy, recordAudit, uploadAborts, users } from '@vision/db';
import { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { parseJson } from '../validate.js';

/** Data-subject requests (GDPR articles 15 and 17) for external people, i.e. viewers. Admin only. */
export function adminPrivacyRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, storage } = deps;

  // POST with the address in the body: it never appears in a request URL, an access log or browser history.
  app.post('/api/admin/privacy/export', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'privacy.manage');
    await enforcePrivacyExportLimit(deps.rateLimiter, user.id);
    const { email } = await parseJson(c, PrivacyExportBody);
    const data = await privacy.exportFor(db, email);
    // The audit row names the request by the same keyed hash as an erase job, never the address.
    const emailSha256 = await privacy.eraseJobKey(
      deps.config.secrets.otpPepper,
      email,
      UPLOAD_TENANT_ID,
    );
    await recordAudit(
      db,
      auditFor(deps, c, {
        action: 'privacy.export',
        targetType: 'privacy',
        targetId: 'export',
        metadata: { emailSha256 },
        at: clock.now(),
      }),
    );
    c.header('Cache-Control', 'no-store');
    c.header('Content-Disposition', 'attachment; filename="vision-export.json"');
    return c.json({ email, ...data });
  });

  app.post('/api/admin/privacy/erase', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'privacy.manage');
    await enforcePrivacyEraseLimit(deps.rateLimiter, user.id);
    const { email } = await parseJson(c, PrivacyEraseBody);
    if (await users.findByFoldedEmail(db, email)) {
      throw new AppError('conflict', 'Staff accounts are managed in Users');
    }
    // Abort while the key is still here. Erase then deletes the row. A failed abort is not
    // remembered, because the key is the subject's filename.
    const pending = await uploadAborts.listForSubject(db, email);
    await abortForErase(
      {
        storage,
        log: (event, data) => console.warn(event, JSON.stringify(data)),
      },
      pending,
    );
    const emailSha256 = await privacy.eraseJobKey(
      deps.config.secrets.otpPepper,
      email,
      UPLOAD_TENANT_ID,
    );
    const viewers = await privacy.erase(
      db,
      email,
      auditFor(deps, c, {
        action: 'privacy.erase',
        targetType: 'privacy',
        targetId: 'erase',
        metadata: { emailSha256 },
        at: clock.now(),
      }),
      {
        tenantId: UPLOAD_TENANT_ID,
        actorId: currentUser(c).id,
        pepper: deps.config.secrets.otpPepper,
        objects: deps.storage,
        search: deps.search,
      },
    );
    return c.json({ erased: true, viewers });
  });

  return app;
}
