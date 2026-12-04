import { eq } from 'drizzle-orm';
import { foldIdentity, newId, normalizeEmail, ROLE_IDS, type Role } from '@vision/core';
import type { Db } from '../client.js';
import { userRoles, users } from '../schema.js';

export type User = typeof users.$inferSelect;

export interface NewUser {
  email: string;
  name?: string | null;
  role: Role;
  createdAt: number;
}

export async function create(db: Db, input: NewUser): Promise<User> {
  const row: typeof users.$inferInsert = {
    id: newId(input.createdAt),
    email: normalizeEmail(input.email),
    name: input.name ?? null,
    role: input.role,
    createdAt: input.createdAt,
  };
  await db.batch([
    db.insert(users).values(row),
    db.insert(userRoles).values({
      userId: row.id,
      roleId: input.role === 'admin' ? ROLE_IDS.admin : ROLE_IDS.manager,
      grantedBy: null,
      grantedAt: input.createdAt,
    }),
  ]);
  return findByIdOrThrow(db, row.id);
}

/** A staff user whose address folds to the same identity. Compared in JavaScript. */
export async function findByFoldedEmail(db: Db, email: string): Promise<User | null> {
  const folded = foldIdentity(email);
  const rows = await db.select().from(users);
  return rows.find((row) => foldIdentity(row.email) === folded) ?? null;
}

export async function findByEmail(db: Db, email: string): Promise<User | null> {
  const [row] = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizeEmail(email)))
    .limit(1);
  return row ?? null;
}

export async function findById(db: Db, id: string): Promise<User | null> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row ?? null;
}

async function findByIdOrThrow(db: Db, id: string): Promise<User> {
  const row = await findById(db, id);
  if (!row) throw new Error(`users: row ${id} missing after insert`);
  return row;
}

export async function markSignedIn(db: Db, id: string, at: number): Promise<void> {
  await db.update(users).set({ lastLoginAt: at }).where(eq(users.id, id));
}
