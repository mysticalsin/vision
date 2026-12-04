import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = join(dirname(fileURLToPath(import.meta.url)), '../src');

describe('access screens', () => {
  it('shows page not found for Access inside the shell, not a thrown loader', () => {
    const router = readFileSync(join(src, 'router.tsx'), 'utf8');
    const access = router.slice(router.indexOf("path: 'access'"));
    expect(access.slice(0, 500)).not.toContain('assertSection');
  });

  it('sends bid-only people to Bid Pipeline and does not load the library with no role', () => {
    const home = readFileSync(join(src, 'routes/home.tsx'), 'utf8');
    expect(home).toContain('/bids');
    expect(home).toMatch(/no access yet/i);
    expect(home).toContain('enabled:');
  });

  it('says No role when a person has none, and stacks users on a narrow screen', () => {
    const users = readFileSync(join(src, 'routes/admin/users.tsx'), 'utf8');
    const roles = readFileSync(join(src, 'lib/roles.ts'), 'utf8');
    expect(users).toContain('assignedRoleLabel');
    expect(roles).toContain('No role');
    expect(users).not.toContain("u.role === 'admin' ? 'Admin' : 'Manager'");
    expect(users).toContain('lg:hidden');
  });

  it('hides Win and loss until a /winloss route exists', () => {
    const router = readFileSync(join(src, 'router.tsx'), 'utf8');
    const access = readFileSync(join(src, 'routes/admin/access.tsx'), 'utf8');
    const routed = /path:\s*['"]winloss['"]/.test(router);
    if (routed) {
      expect(access).toContain('winloss');
    } else {
      expect(access).toContain("section !== 'winloss'");
      expect(access).not.toMatch(/SECTIONS\.map/);
    }
  });

  it('gives Roles empty, loading, error, offline and forbidden states, and confirms a delete', () => {
    const access = readFileSync(join(src, 'routes/admin/access.tsx'), 'utf8');
    expect(access).not.toContain('window.prompt');
    expect(access).toContain('ConfirmDialog');
    for (const state of [
      'Loading roles',
      'No roles',
      'offline',
      'could not be loaded',
      'do not have access',
    ]) {
      expect(access.toLowerCase()).toContain(state.toLowerCase());
    }
  });
});
