/**
 * Work-email domains documented in this repository for Mantu Group sign-in.
 * Exact match only: `sub.mantu.com` is not `mantu.com`.
 *
 * The live allowlist is the `allowed_domains` table (Settings → Sign-in domains).
 * These rows are seeded and are not a second gate. The repository records
 * `amaris.com` and `mantu.com` only. Add another legal-entity domain in Settings.
 */
export const MANTU_GROUP_SIGN_IN_DOMAINS = ['amaris.com', 'mantu.com'] as const;

export type MantuGroupSignInDomain = (typeof MANTU_GROUP_SIGN_IN_DOMAINS)[number];

/** True when `domain` is one of the documented group domains, after a trim and lower-case. */
export function isGroupSignInDomain(domain: string): boolean {
  const normalized = domain.trim().toLowerCase();
  return (MANTU_GROUP_SIGN_IN_DOMAINS as readonly string[]).includes(normalized);
}
