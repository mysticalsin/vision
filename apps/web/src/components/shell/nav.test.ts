import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SECTIONS } from '@vision/core';
import { navFor } from './nav';

const webSrc = join(dirname(fileURLToPath(import.meta.url)), '../..');

describe('navFor', () => {
  it('hides the bid pipeline, admin screens and Access from a manager', () => {
    const nav = navFor(['videos', 'shares']);
    expect(nav.primary.map((item) => item.label)).toEqual([
      'Library',
      'Customers',
      'Anonymised',
      'Search',
      'My screenings',
      'Documents',
    ]);
    expect(nav.admin).toEqual([]);
  });

  it('shows the bid pipeline only when bid is granted, and nothing else for a reviewer', () => {
    const nav = navFor(['bid', 'bid.reviews']);
    expect(
      nav.primary.map((item) => item.label).filter((label) => label !== 'Company facts'),
    ).toEqual(['Bid Pipeline', 'Landing page studio']);
    expect(nav.admin).toEqual([]);
  });

  it('shows Company facts beside Bid Pipeline when bid is granted', () => {
    expect(navFor(['bid', 'bid.reviews']).primary.map((item) => item.label)).toEqual([
      'Bid Pipeline',
      'Landing page studio',
      'Company facts',
    ]);
    expect(navFor(['bid']).primary.map((item) => item.label)).toContain('Company facts');
  });

  it("puts today's admin screens under platform.admin and Access under access.admin", () => {
    const platform = navFor(['platform.admin', 'videos']);
    expect(platform.admin.map((item) => item.label)).toContain('Upload');
    expect(platform.admin.map((item) => item.label)).not.toContain('Access');

    const access = navFor(['access.admin']);
    expect(access.admin.map((item) => item.label)).toEqual(['Access']);
    expect(access.primary).toEqual([]);

    const admin = navFor([...SECTIONS]);
    expect(admin.primary.map((item) => item.label)).toContain('Bid Pipeline');
    expect(admin.admin.map((item) => item.label)).toEqual([
      'Dashboard',
      'Upload',
      'Review queue',
      'Videos',
      'All screenings',
      'Documents & storage',
      'Analytics',
      'Users',
      'Settings',
      'Audit log',
      'Privacy',
      'Access',
    ]);
  });

  it('shows Knowledge on its own, and only for the knowledge section', () => {
    const only = navFor(['knowledge']);
    expect(only.primary.map((item) => item.to)).toEqual(['/knowledge']);
    expect(only.primary.map((item) => item.label)).toEqual(['Knowledge']);
    expect(only.admin).toEqual([]);

    expect(navFor(['platform.admin']).admin.map((item) => item.label)).not.toContain('Knowledge');
    expect(navFor(['platform.admin']).primary.map((item) => item.label)).not.toContain('Knowledge');
    expect(
      navFor(['bid'])
        .primary.map((item) => item.label)
        .filter((label) => label !== 'Company facts'),
    ).toEqual(['Bid Pipeline', 'Landing page studio']);
    expect(navFor([...SECTIONS]).primary.map((item) => item.label)).toContain('Knowledge');
    expect(navFor([...SECTIONS]).admin.map((item) => item.label)).not.toContain('Knowledge');
  });

  it('uses the Bid Pipeline label on the page and on each section in the role editor', () => {
    expect(navFor(['bid']).primary[0]?.label).toBe('Bid Pipeline');
    const page = readFileSync(join(webSrc, 'routes/bids.tsx'), 'utf8');
    const editor = readFileSync(join(webSrc, 'routes/admin/access.tsx'), 'utf8');
    expect(page).toContain('title="Bid Pipeline"');
    expect(editor).toContain('sectionLabel');
    expect(editor).not.toContain('>Bid pipeline<');
    expect(editor).not.toContain('>Bid<');
  });
});
