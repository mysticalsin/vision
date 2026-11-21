import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { ADMIN, json, MEMBER, renderRoutes, signedInAs, stubApi } from './helpers';

const TOKEN = 'synthetic-token-never-shown-0123456789';

const connection = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  name: 'Example wiki',
  description: 'Synthetic wiki for tests',
  serverType: 'outline',
  serverUrl: 'https://wiki.example.com/mcp',
  authMethod: 'token',
  status: 'not_connected',
  permission: 'read_only',
  clientFacingAllowed: false,
  dataSources: ['case_studies'],
  allowedUses: ['meeting_prep'],
  responsible: { id: ADMIN.id, name: 'Ada' },
  credential: { set: true, setAt: 1_700_000_000_000 },
  lastSuccessAt: null,
  lastRequestAt: null,
  lastErrorClass: null,
  tools: [],
  updatedAt: 1_700_000_000_000,
};

function adminApi(extra: Record<string, () => Response | Promise<Response>> = {}) {
  return stubApi({
    ...signedInAs(ADMIN),
    '/api/admin/connections/allowlist': () => json({ items: [] }),
    '/api/admin/users': () =>
      json({
        items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
        nextCursor: null,
      }),
    ...extra,
  });
}

const AT = 1_700_000_000_000;
const zoned = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
}).format(new Date(AT));

const tested = {
  ...connection,
  serverType: 'http' as const,
  status: 'connected' as const,
  dataSources: ['sales_knowledge'],
  allowedUses: ['meeting_prep'],
  tools: ['search_pages'],
  lastSuccessAt: AT,
  lastRequestAt: AT,
};

describe('MCP connections page', () => {
  it('opens under Settings, with the old address, and not as its own menu item', async () => {
    adminApi({ '/api/admin/connections': () => json({ items: [] }) });
    const page = renderRoutes(createRoutes, ['/admin/settings?tab=integrations']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'MCP Connections' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'MCP Connections' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Privacy and security' })).not.toBeInTheDocument();

    page.unmount();
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'MCP Connections' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });

  it('shows Loading while the connection list is still in flight', async () => {
    adminApi({ '/api/admin/connections': () => new Promise(() => undefined) });
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    expect(await screen.findByRole('heading', { name: 'MCP Connections' })).toBeInTheDocument();
    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(screen.queryByText('No connections')).not.toBeInTheDocument();
  });

  it('shows an empty list, an error with retry, and Never when a time has not happened', async () => {
    adminApi({ '/api/admin/connections': () => json({ items: [] }) });
    const empty = renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    expect(await screen.findByRole('heading', { name: 'MCP Connections' })).toBeInTheDocument();
    expect(await screen.findByText('No connections')).toBeInTheDocument();
    expect(screen.queryByText('Example wiki')).not.toBeInTheDocument();
    empty.unmount();

    adminApi({
      '/api/admin/connections': () => json({ error: { code: 'unavailable', message: 'no' } }, 500),
    });
    const failed = renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    expect(await screen.findByText('The list could not be loaded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    failed.unmount();

    adminApi({ '/api/admin/connections': () => json({ items: [connection] }) });
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    expect(await screen.findByText('Example wiki')).toBeInTheDocument();
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.getByText('Last success: Never')).toBeInTheDocument();
    expect(screen.getByText('Last request: Never')).toBeInTheDocument();
    expect(screen.getByText('Client-facing: not available')).toBeInTheDocument();
  });

  it('answers a member with not-found and does not request connection data', async () => {
    const fetchMock = stubApi(signedInAs(MEMBER));
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    expect(await screen.findByRole('heading', { name: 'This section exists' })).toBeInTheDocument();
    const paths = fetchMock.mock.calls.map(([input]) => String(input));
    expect(paths.filter((path) => path.startsWith('/api/admin'))).toEqual([]);
  });

  it('does not show the token after save', async () => {
    const user = userEvent.setup();
    adminApi({
      '/api/admin/connections': () => json({ items: [] }),
    });
    const fetchMock = stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/connections/allowlist': () =>
        json({ items: [{ origin: 'https://wiki.example.com', createdAt: 1 }] }),
      '/api/admin/users': () =>
        json({
          items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
          nextCursor: null,
        }),
      '/api/admin/connections': () => json({ items: [] }),
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      if (path === '/api/admin/connections' && init?.method === 'POST') {
        return json({ ...connection, credential: { set: true, setAt: 1 } }, 201);
      }
      if (path === '/api/me') return json({ user: ADMIN });
      if (path === '/api/notifications') return json({ items: [], nextCursor: null });
      if (path === '/api/admin/connections/allowlist') {
        return json({ items: [{ origin: 'https://wiki.example.com', createdAt: 1 }] });
      }
      if (path === '/api/admin/users') {
        return json({
          items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
          nextCursor: null,
        });
      }
      if (path === '/api/admin/connections') return json({ items: [connection] });
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    expect(await screen.findByRole('heading', { name: 'MCP Connections' })).toBeInTheDocument();
    await user.type(await screen.findByLabelText('Token'), TOKEN);
    await user.click(screen.getByRole('button', { name: 'Add connection' }));
    await waitFor(() => expect(screen.queryByDisplayValue(TOKEN)).not.toBeInTheDocument());
    expect(screen.queryByText(TOKEN)).not.toBeInTheDocument();
  });

  it('shows the server type, the last tools, the allowed uses, and times with a timezone', async () => {
    adminApi({ '/api/admin/connections': () => json({ items: [tested] }) });
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    expect(await screen.findByText('Example wiki')).toBeInTheDocument();
    expect(screen.getByText(/Server type: HTTP/)).toBeInTheDocument();
    expect(screen.getByText(/Tools: search_pages/)).toBeInTheDocument();
    expect(screen.getByText(/Allowed uses: Meeting prep/)).toBeInTheDocument();
    expect(screen.getByText(`Last success: ${zoned}`)).toBeInTheDocument();
    expect(screen.getByText(`Last request: ${zoned}`)).toBeInTheDocument();
  });

  it('renders the test result the server returned, including Connected securely', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/connections/allowlist': () => json({ items: [] }),
      '/api/admin/users': () =>
        json({
          items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
          nextCursor: null,
        }),
      '/api/admin/connections': () => json({ items: [tested] }),
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      if (path.endsWith('/test') && init?.method === 'POST') {
        return json({
          connection: tested,
          result: {
            elapsedMs: 42,
            outcome: 'success',
            call: 'tools/list',
            dataSources: ['sales_knowledge'],
            toolCount: 1,
            toolNames: ['search_pages'],
            permissionIssue: false,
            authIssue: false,
            errorClass: null,
            attribution: {
              connectionName: 'Example wiki',
              sourceLabel: 'HTTP',
              title: null,
              sourceDate: null,
              sourceUrl: null,
              retrievedThrough: 'Example wiki',
              retrievedAt: AT,
              missing: ['title', 'sourceDate', 'sourceUrl'],
            },
          },
        });
      }
      if (path === '/api/me') return json({ user: ADMIN });
      if (path === '/api/notifications') return json({ items: [], nextCursor: null });
      if (path === '/api/admin/connections/allowlist') return json({ items: [] });
      if (path === '/api/admin/users') {
        return json({
          items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
          nextCursor: null,
        });
      }
      if (path === '/api/admin/connections') return json({ items: [tested] });
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    await user.click(await screen.findByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Connected securely')).toBeInTheDocument();
    expect(screen.getByText('Call: tools/list')).toBeInTheDocument();
    expect(screen.getAllByText(/Data sources: Sales knowledge/).length).toBeGreaterThan(0);
    expect(screen.getByText('Authentication: ok')).toBeInTheDocument();
    expect(screen.getByText('Permission: ok')).toBeInTheDocument();
    expect(screen.getByText('Retrieved through Example wiki')).toBeInTheDocument();
    expect(screen.getByText('Source label: HTTP')).toBeInTheDocument();
    expect(screen.getByText('Connection: Example wiki')).toBeInTheDocument();
  });

  it('edits a connection through the existing route and can delete it', async () => {
    const user = userEvent.setup();
    const calls: { method: string; path: string; body: unknown }[] = [];
    const fetchMock = stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/connections/allowlist': () => json({ items: [] }),
      '/api/admin/users': () =>
        json({
          items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
          nextCursor: null,
        }),
      '/api/admin/connections': () => json({ items: [tested] }),
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ method, path, body });
      if (path === `/api/admin/connections/${tested.id}` && method === 'PATCH') {
        return json({ ...tested, name: body.name });
      }
      if (path === `/api/admin/connections/${tested.id}` && method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      if (path === '/api/me') return json({ user: ADMIN });
      if (path === '/api/notifications') return json({ items: [], nextCursor: null });
      if (path === '/api/admin/connections/allowlist') return json({ items: [] });
      if (path === '/api/admin/users') {
        return json({
          items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
          nextCursor: null,
        });
      }
      if (path === '/api/admin/connections') return json({ items: [tested] });
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const name = screen.getByLabelText('Connection name');
    await user.clear(name);
    await user.type(name, 'Renamed wiki');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'PATCH',
          path: `/api/admin/connections/${tested.id}`,
          body: expect.objectContaining({ name: 'Renamed wiki' }),
        }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Delete connection' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'DELETE',
          path: `/api/admin/connections/${tested.id}`,
        }),
      ),
    );
  });

  it('asks for confirmation before deleting a connection', async () => {
    const user = userEvent.setup();
    const calls: { method: string; path: string }[] = [];
    const fetchMock = stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/connections/allowlist': () => json({ items: [] }),
      '/api/admin/users': () =>
        json({
          items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
          nextCursor: null,
        }),
      '/api/admin/connections': () => json({ items: [tested] }),
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      const method = init?.method ?? 'GET';
      calls.push({ method, path });
      if (path === `/api/admin/connections/${tested.id}` && method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      if (path === '/api/me') return json({ user: ADMIN });
      if (path === '/api/notifications') return json({ items: [], nextCursor: null });
      if (path === '/api/admin/connections/allowlist') return json({ items: [] });
      if (path === '/api/admin/users') {
        return json({
          items: [{ ...ADMIN, disabledAt: null, createdAt: 1, lastLoginAt: null }],
          nextCursor: null,
        });
      }
      if (path === '/api/admin/connections') return json({ items: [tested] });
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderRoutes(createRoutes, ['/admin/integrations/mcp']);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
    expect(screen.getByRole('dialog', { name: 'Delete this connection?' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete connection' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'DELETE',
        path: `/api/admin/connections/${tested.id}`,
      }),
    );
  });
});
