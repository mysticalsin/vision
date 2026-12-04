import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ACTIONS, ACTION_SECTION, can, type Action } from '../authz.js';
import { hasSection, SEEDED_ROLES, SECTIONS, sectionLabel } from './roles.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

/**
 * Files that may still name the retired section ids: the old migration, its reversal,
 * the authz action name, and the access-policy action `knowledge.read` (not a section id).
 */
const RETIRED_ID_ALLOWED = new Set([
  'packages/db/migrations/0010_access.sql',
  'packages/db/migrations/0011_knowledge.sql',
  'packages/db/down/0011_knowledge.sql',
  'packages/core/src/authz.ts',
  'packages/core/src/authz.test.ts',
  'packages/core/src/access/roles.test.ts',
  'packages/core/src/access-policy.ts',
  'packages/core/src/access-policy.test.ts',
  'specs/011-access-policy/spec.md',
  'apps/api/test/knowledge-migration.test.ts',
  'apps/api/test/knowledge-section.test.ts',
]);

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.git' || name === '.cache')
      continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...sourceFiles(path));
    else if (/\.(ts|tsx|sql|md)$/.test(name)) found.push(path);
  }
  return found;
}

const byName = (name: string) => {
  const role = SEEDED_ROLES.find((item) => item.name === name);
  if (!role) throw new Error(`missing seeded role ${name}`);
  return role;
};

describe('seeded roles', () => {
  it('lists the sections fixed in code', () => {
    expect([...SECTIONS]).toEqual([
      'videos',
      'shares',
      'bid',
      'bid.qualify',
      'bid.solution',
      'bid.pricing',
      'bid.pricing.approve',
      'bid.drafting',
      'bid.reviews',
      'bid.approve',
      'winloss',
      'knowledge',
      'access.admin',
      'platform.admin',
    ]);
  });

  it('gives each seeded role its sections', () => {
    expect(SEEDED_ROLES.map((role) => ({ name: role.name, sections: [...role.sections] }))).toEqual(
      [
        { name: 'Admin', sections: [...SECTIONS] },
        { name: 'Manager', sections: ['videos', 'shares'] },
        {
          name: 'Bid manager',
          sections: [
            'bid',
            'bid.qualify',
            'bid.solution',
            'bid.pricing',
            'bid.drafting',
            'bid.reviews',
            'knowledge',
            'winloss',
          ],
        },
        {
          name: 'Bid contributor',
          sections: ['bid', 'bid.solution', 'bid.drafting', 'knowledge'],
        },
        {
          name: 'Pricing approver',
          sections: ['bid', 'bid.pricing', 'bid.pricing.approve'],
        },
        { name: 'Reviewer', sections: ['bid', 'bid.reviews'] },
        {
          name: 'Director',
          sections: ['bid', 'bid.qualify', 'bid.approve', 'knowledge', 'winloss'],
        },
      ],
    );
  });

  it('keeps Manager on exactly the access a member has today', () => {
    const sections = byName('Manager').sections;
    for (const action of ACTIONS) {
      expect(can({ sections }, action), action).toBe(can('member', action));
    }
  });

  it('lets Admin perform every known action', () => {
    const sections = byName('Admin').sections;
    for (const action of ACTIONS) expect(can({ sections }, action), action).toBe(true);
  });

  it('denies an unknown action and an unknown section', () => {
    expect(can({ sections: ['videos'] }, 'not.an.action' as Action)).toBe(false);
    expect(can({ sections: ['not-a-section'] }, 'video.read_published')).toBe(false);
  });

  it('lists Knowledge once and does not keep the retired section ids', () => {
    expect(SECTIONS.filter((section) => section.startsWith('knowledge'))).toEqual(['knowledge']);
    const held = SEEDED_ROLES.flatMap((role) => role.sections);
    expect(held).not.toContain('knowledge.read');
    expect(held).not.toContain('knowledge.admin');
    expect(Object.values(ACTION_SECTION)).not.toContain('knowledge.read');
    expect(Object.values(ACTION_SECTION)).not.toContain('knowledge.admin');
    expect(SECTIONS.map(sectionLabel).filter((label) => label.startsWith('Knowledge'))).toEqual([
      'Knowledge',
    ]);
    const hits = sourceFiles(repoRoot)
      .map((path) => relative(repoRoot, path))
      .filter((path) => !RETIRED_ID_ALLOWED.has(path))
      .filter((path) => /knowledge\.(read|admin)/.test(readFileSync(join(repoRoot, path), 'utf8')));
    expect(hits).toEqual([]);
  });

  it('names every section in words, never as a raw key', () => {
    for (const section of SECTIONS) {
      const label = sectionLabel(section);
      expect(label, section).not.toBe(section);
      expect(label, section).not.toMatch(/\./);
    }
    expect(sectionLabel('bid')).toBe('Bid Pipeline');
    expect(sectionLabel('knowledge')).toBe('Knowledge');
  });
});

describe('hasSection', () => {
  it('denies a name that is not a section even when the list contains it', () => {
    // `includes` would allow this. hasSection does not: there is no alias and no wildcard.
    expect(['not-a-section'].includes('not-a-section')).toBe(true);
    expect(hasSection(['not-a-section'], 'not-a-section')).toBe(false);
    expect(hasSection(['videos*'], 'videos')).toBe(false);
    expect(hasSection(['videos'], 'videos')).toBe(true);
    expect(hasSection(null, 'videos')).toBe(false);
    expect(hasSection(undefined, 'videos')).toBe(false);
  });
});
