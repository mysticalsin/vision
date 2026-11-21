import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { TaxonomyTab } from '@/components/admin/settings/TaxonomyTab';
import { Toaster } from '@/components/ui/toast';
import { json, renderWithProviders, stubApi } from '../../../../test/helpers';

const term = {
  id: '01SERVICELINE000000000000',
  kind: 'service_line' as const,
  name: 'TEST Cloud',
  slug: 'test-cloud',
  position: 0,
  active: true,
};

describe('service line remove confirm', () => {
  it('asks before removing a service line, cancel keeps it and returns focus, confirm deletes it', async () => {
    const user = userEvent.setup();
    let removed = false;
    const calls: string[] = [];
    const fetchMock = stubApi({
      '/api/admin/taxonomy/service_line': () => json({ items: removed ? [] : [term] }),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${path}`);
      if (method === 'DELETE') {
        removed = true;
        return json({ id: term.id, deactivated: false });
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderWithProviders(
      <>
        <Toaster />
        <TaxonomyTab
          kind="service_line"
          noun="service line"
          plural="service lines"
          intro="The practice a video belongs to."
        />
      </>,
    );
    const trigger = await screen.findByRole('button', { name: 'Remove TEST Cloud' });
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Remove TEST Cloud?' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('TEST Cloud')).toBeInTheDocument();
    expect(calls.some((line) => line.startsWith('DELETE '))).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove TEST Cloud' }));

    await user.click(screen.getByRole('button', { name: 'Remove TEST Cloud' }));
    await user.click(screen.getByRole('button', { name: 'Remove service line' }));
    expect(await screen.findByText('TEST Cloud deleted')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove TEST Cloud' })).not.toBeInTheDocument();
    expect(
      calls.some((line) => line === 'DELETE /api/admin/taxonomy/service_line/' + term.id),
    ).toBe(true);
  });
});
