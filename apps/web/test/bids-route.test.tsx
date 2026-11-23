import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

describe('bid list', () => {
  it('shows an empty pipeline and one New bid action', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid'] }),
      '/api/bids': () => json({ bids: [] }),
    });
    renderRoutes(createRoutes, ['/bids']);
    expect(await screen.findByRole('heading', { name: 'Bid Pipeline' })).toBeInTheDocument();
    expect(await screen.findByText('No bids')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'New bid' })).toHaveLength(1);
  });

  it('does not say Proposal Studio, name a host, or say demo or beta', () => {
    for (const file of ['src/routes/bids.tsx', 'src/routes/bid-new.tsx', 'src/routes/bid.tsx']) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text).not.toMatch(/Proposal Studio/);
      expect(text).not.toMatch(/Cloudflare/);
      expect(text).not.toMatch(/\bdemo\b/i);
      expect(text).not.toMatch(/\bbeta\b/i);
    }
  });
});
