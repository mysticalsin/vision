import {
  SESSION_ABSOLUTE_MS,
  createSession,
  resolveSession,
  revokeSession,
  type Role,
  type SessionDeps,
} from '@vision/core';
import { access } from '@vision/db';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { ensureScope } from '../access-scope.js';
import type { AppDeps } from '../deps.js';
import type { AppEnv, StaffUser } from '../types.js';

export const SESSION_COOKIE = '__Host-vision_session';

// `__Host-` requires Secure, Path=/ and no Domain; Hono enforces that when serialising.
const COOKIE_FLAGS = { httpOnly: true, secure: true, sameSite: 'Lax', path: '/' } as const;

function sessionDeps(deps: AppDeps): SessionDeps {
  return {
    store: deps.sessionStore,
    clock: deps.clock,
    pepper: deps.config.secrets.sessionPepper,
  };
}

/** The signed-in person, including the sections and role names the interface shows. */
export async function presentStaff(
  deps: AppDeps,
  user: { id: string; email: string; name: string | null; role: Role },
): Promise<StaffUser> {
  const [sections, grouped] = await Promise.all([
    access.sectionsForUser(deps.db, user.id),
    access.rolesForUsers(deps.db, [user.id]),
  ]);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    sections,
    roles: grouped.get(user.id) ?? [],
  };
}

/** Resolves the staff session cookie, if any, and exposes the user as `c.var.user`. */
export function loadSession(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const cookie = getCookie(c, SESSION_COOKIE);
    if (cookie) {
      const principal = await resolveSession(sessionDeps(deps), cookie);
      if (principal) c.set('user', await presentStaff(deps, principal.user));
    }
    await next();
  };
}

/**
 * Signs `userId` in: any session the request presented is deleted first (rotation, so a planted or
 * stale id never survives sign-in), then a fresh one is created and set as the cookie.
 */
export async function startSession(
  c: Context<AppEnv>,
  deps: AppDeps,
  userId: string,
): Promise<void> {
  const presented = getCookie(c, SESSION_COOKIE);
  if (presented) await revokeSession(sessionDeps(deps), presented);
  const { cookieValue } = await createSession(sessionDeps(deps), userId, {
    ipPrefix: c.var.ipPrefix,
    userAgent: c.req.header('User-Agent') ?? null,
  });
  setCookie(c, SESSION_COOKIE, cookieValue, {
    ...COOKIE_FLAGS,
    maxAge: SESSION_ABSOLUTE_MS / 1000,
  });
  try {
    await ensureScope(deps, userId);
  } catch {
    // Sign-in still completes. An expired scope is denied when it is read.
  }
}

/** Signs out: deletes the presented session row and expires the cookie. Safe without a session. */
export async function endSession(c: Context<AppEnv>, deps: AppDeps): Promise<void> {
  const presented = getCookie(c, SESSION_COOKIE);
  if (presented) await revokeSession(sessionDeps(deps), presented);
  setCookie(c, SESSION_COOKIE, '', { ...COOKIE_FLAGS, maxAge: 0 });
}
