import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { json, renderRoutes } from '../../test/helpers';
import DocumentsPage from './documents';

describe('documents list', () => {
  it('does not tell an empty library that only office files can be shared', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ items: [] })),
    );
    renderRoutes([{ path: '/documents', element: <DocumentsPage /> }], ['/documents']);
    expect(await screen.findByText('Upload a file up to 3 GB and share the link.')).toBeVisible();
    expect(screen.queryByText(/PowerPoint|office document/i)).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
