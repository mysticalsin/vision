import {
  AppError,
  BASE64URL_256BIT,
  RequestOtpBody,
  VerifyOtpBody,
  displayNameFromEmail,
  emailDomain,
  enforceOtpRequestLimits,
  enforceOtpVerifyLimit,
  hashAdminLinkToken,
  issueOtp,
  staffCodeEmail,
  verifyOtp,
  type OtpDeps,
} from '@vision/core';
import {
  adminLinks,
  allowedDomains,
  access,
  isUniqueViolation,
  recordAudit,
  users,
} from '@vision/db';
import { Hono, type Context } from 'hono';
import { accessEmail, safeNext } from '../access.js';
import { ensureScope } from '../access-scope.js';
import { afterResponse } from '../after-response.js';
import type { AppDeps } from '../deps.js';
import { currentUser, requireUser } from '../middleware/auth.js';
import { endSession, startSession } from '../middleware/session.js';
import type { AppEnv } from '../types.js';
import { parseJson } from '../validate.js';

type User = users.User;

/** The one error every failed verification returns: wrong, reused, expired, locked or never issued. */
const invalidCode = () => new AppError('validation', 'Invalid or expired code');

const LINK_EXPIRED_URL = '/sign-in?link=expired';

function otpDeps(deps: AppDeps): OtpDeps {
  return { otpStore: deps.otpStore, clock: deps.clock, pepper: deps.config.secrets.otpPepper };
}

const isBootstrapAdmin = (deps: AppDeps, email: string) =>
  email === deps.config.secrets.bootstrapAdminEmail;

/** Sign-in is open to the allowed domains (admin-managed) and to the bootstrap admin, always. */
async function isAllowedAddress(deps: AppDeps, email: string): Promise<boolean> {
  return (
    isBootstrapAdmin(deps, email) || (await allowedDomains.isAllowed(deps.db, emailDomain(email)))
  );
}

/** Whether a code should be issued for `email`: allowed address and not a disabled account. */
async function maySignIn(deps: AppDeps, email: string): Promise<boolean> {
  if (!(await isAllowedAddress(deps, email))) return false;
  const user = await users.findByEmail(deps.db, email);
  return !user || user.disabledAt === null;
}

async function sendStaffCode(deps: AppDeps, email: string): Promise<void> {
  if (!(await maySignIn(deps, email))) return;
  const { code } = await issueOtp(otpDeps(deps), { purpose: 'staff', email });
  await deps.mailer.send({
    to: email,
    ...staffCodeEmail({ appOrigin: deps.config.appOrigin, code }),
  });
}

async function findOrCreateUser(deps: AppDeps, email: string): Promise<User> {
  const existing = await users.findByEmail(deps.db, email);
  if (existing) return existing;
  try {
    return await users.create(deps.db, {
      email,
      name: displayNameFromEmail(email),
      role: isBootstrapAdmin(deps, email) ? 'admin' : 'member',
      createdAt: deps.clock.now(),
    });
  } catch (err) {
    // A concurrent first sign-in created the user between our read and insert.
    const raced = isUniqueViolation(err) ? await users.findByEmail(deps.db, email) : null;
    if (!raced) throw err;
    return raced;
  }
}

/**
 * Records a completed staff sign-in. Ids only (the user is both actor and target, the method says how): no address,
 * so the row survives an erase untouched. Written BEFORE the session exists: if the audit write fails, the request
 * fails and no session or cookie has been created, so there is never a sign-in nobody can account for.
 */
async function recordSignIn(
  c: Context<AppEnv>,
  deps: AppDeps,
  user: User,
  method: 'otp' | 'access' | 'link',
): Promise<void> {
  await recordAudit(deps.db, {
    actorType: 'user',
    actorId: user.id,
    action: 'staff.signin',
    targetType: 'user',
    targetId: user.id,
    metadata: { method },
    ipPrefix: c.var.ipPrefix,
    at: deps.clock.now(),
  });
}

/** Staff sign-in: email OTP, admin sign-in link, sign-out and `GET /api/me`. */
export function authRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // Responses here set cookies or describe the signed-in user: never cache them.
  const noStore = async (c: Context<AppEnv>, next: () => Promise<void>) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  };
  app.use('/api/auth/*', noStore);
  app.use('/api/me', noStore);

  // With Cloudflare Access the code is Cloudflare's: Vision never issues one, so these endpoints must not
  // answer as if it did (the mailer may be disabled and nothing would arrive).
  if (deps.config.auth.provider === 'cloudflare-access') {
    app.post('/api/auth/otp/:step{request|verify}', () => {
      throw new AppError('not_found', 'Not found');
    });
  }

  app.post('/api/auth/otp/request', async (c) => {
    const { email } = await parseJson(c, RequestOtpBody);
    // Rate limits come first and count every address, so they cannot be used to probe accounts.
    await enforceOtpRequestLimits(deps.rateLimiter, {
      email,
      ip: c.req.header('CF-Connecting-IP'),
    });
    await afterResponse(c, 'sign-in code delivery', () => sendStaffCode(deps, email));
    return c.json({ ok: true }, 202);
  });

  app.post('/api/auth/otp/verify', async (c) => {
    const { email, code } = await parseJson(c, VerifyOtpBody);
    // Counts every attempt, whatever the address: bounds the guesses one network can make.
    await enforceOtpVerifyLimit(deps.rateLimiter, {
      scope: 'staff',
      ip: c.req.header('CF-Connecting-IP'),
    });
    const result = await verifyOtp(otpDeps(deps), { purpose: 'staff', email, code });
    // 'invalid' | 'expired' | 'locked' are one external error: they would reveal whether a code was issued.
    if (result !== 'ok' || !(await isAllowedAddress(deps, email))) throw invalidCode();

    const user = await findOrCreateUser(deps, email);
    if (user.disabledAt !== null) throw invalidCode();

    await users.markSignedIn(deps.db, user.id, deps.clock.now());
    await recordSignIn(c, deps, user, 'otp');
    await startSession(c, deps, user.id);
    const sections = await access.sectionsForUser(deps.db, user.id);
    return c.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, sections },
    });
  });

  // Single-use link minted by an operator (scripts/admin-signin-link.ts). A GET must not spend it:
  // mail scanners and link prefetchers request the URL. GET only sends the browser to the confirm
  // page. POST spends the link. The CSRF gate (X-Vision-Request and a same-origin Origin) already
  // covers this path, the same rule as every other state-changing /api request.
  app.get('/api/auth/link/:token', (c) => {
    const token = c.req.param('token');
    if (!BASE64URL_256BIT.test(token)) return c.redirect(LINK_EXPIRED_URL, 302);
    return c.redirect(`/sign-in/link/${token}`, 302);
  });

  app.post('/api/auth/link/:token', async (c) => {
    const token = c.req.param('token');
    const email = BASE64URL_256BIT.test(token)
      ? await adminLinks.consume(deps.db, await hashAdminLinkToken(token), deps.clock.now())
      : null;
    // On a fresh deploy nobody has verified a code yet, so the bootstrap admin is created here; any other
    // address needs an existing active admin.
    const user =
      email === null
        ? null
        : isBootstrapAdmin(deps, email)
          ? await findOrCreateUser(deps, email)
          : await users.findByEmail(deps.db, email);
    if (!user || user.role !== 'admin' || user.disabledAt !== null) throw invalidCode();
    await users.markSignedIn(deps.db, user.id, deps.clock.now());
    await recordSignIn(c, deps, user, 'link');
    await startSession(c, deps, user.id);
    const sections = await access.sectionsForUser(deps.db, user.id);
    return c.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, sections },
    });
  });

  // Which sign-in the page should offer. Nothing secret: the Access team and audiences stay server-side.
  app.get('/api/auth/config', (c) => c.json({ authProvider: deps.config.auth.provider }));

  // Cloudflare Access One-time PIN: Access has already emailed the code and checked it; this route checks the
  // signed assertion and then applies exactly the rules of the OTP verify route above. Browser navigation, so
  // every refusal is a redirect.
  if (deps.config.auth.provider === 'cloudflare-access') {
    const { audStaff } = deps.config.auth;
    app.get('/auth/staff', async (c) => {
      c.header('Cache-Control', 'no-store');
      const refused = () => c.redirect('/sign-in?error=not_allowed', 302);
      try {
        await enforceOtpVerifyLimit(deps.rateLimiter, {
          scope: 'staff',
          ip: c.req.header('CF-Connecting-IP'),
        });
      } catch (err) {
        if (err instanceof AppError) return refused();
        throw err;
      }
      const email = await accessEmail(c, deps, audStaff);
      if (email === null || !(await isAllowedAddress(deps, email))) return refused();

      const user = await findOrCreateUser(deps, email);
      if (user.disabledAt !== null) return refused();

      await users.markSignedIn(deps.db, user.id, deps.clock.now());
      await recordSignIn(c, deps, user, 'access');
      await startSession(c, deps, user.id);
      return c.redirect(safeNext(c.req.query('next')), 302);
    });
  }

  app.post('/api/auth/signout', async (c) => {
    await endSession(c, deps);
    return c.json({ ok: true });
  });

  app.get('/api/me', requireUser, (c) => c.json({ user: c.var.user }));

  app.get('/api/me/scope', requireUser, async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(await ensureScope(deps, currentUser(c).id));
  });

  return app;
}
