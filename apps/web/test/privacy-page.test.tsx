import { SECTIONS } from '@vision/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createRoutes } from '@/router';
import { ADMIN, json, renderRoutes } from './helpers';

describe('privacy page', () => {
  it('sends 1024 sharp S as typed and still refuses 1025 characters', async () => {
    const bodies: { path: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        if (typeof init?.body === 'string') bodies.push({ path, body: JSON.parse(init.body) });
        if (path === '/api/me') return json({ user: { ...ADMIN, sections: [...SECTIONS] } });
        if (path === '/api/notifications') return json({ items: [], nextCursor: null });
        if (path === '/api/admin/privacy/erase') return json({ erased: true, viewers: 1 });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );

    const user = userEvent.setup();
    renderRoutes(createRoutes, ['/admin/privacy']);
    const sharp = 'ß'.repeat(1024);
    const field = await screen.findByLabelText('Email address');
    await user.click(field);
    await user.paste(sharp);

    expect(
      screen.queryByText('Enter the identity. It can be at most 1024 characters.'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export data' })).toBeEnabled();
    const openErase = screen.getByRole('button', { name: 'Erase data' });
    expect(openErase).toBeEnabled();
    await user.click(openErase);

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName(`Erase data for ${'ss'.repeat(1024)}?`);
    const confirm = screen.getByLabelText('Type the address again to confirm');
    await user.click(confirm);
    await user.paste(sharp);
    const submit = within(dialog).getByRole('button', { name: 'Erase data' });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    await waitFor(() =>
      expect(bodies).toContainEqual({
        path: '/api/admin/privacy/erase',
        body: { email: sharp, confirm: sharp },
      }),
    );
    expect(await screen.findByText(/1 viewer record was anonymised/)).toBeVisible();

    const again = screen.getByLabelText('Email address');
    await user.click(again);
    await user.paste('a'.repeat(1025));
    again.blur();
    expect(
      await screen.findByText('Enter the identity. It can be at most 1024 characters.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Export data' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Erase data' })).toBeDisabled();
  });
});
