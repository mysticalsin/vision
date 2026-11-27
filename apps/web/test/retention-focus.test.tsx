import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RetentionTab } from '@/components/admin/settings/RetentionTab';
import { createQueryClient } from '@/lib/query';
import { ThemeProvider } from '@/lib/theme';
import { json } from './helpers';

describe('retention focus', () => {
  it('keeps the months field focused when the saved value arrives', async () => {
    let months = 6;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ retentionMonths: months, aiProvider: 'none', rightsGate: 'off' })),
    );
    const client = createQueryClient();
    render(
      <ThemeProvider>
        <QueryClientProvider client={client}>
          <RetentionTab />
        </QueryClientProvider>
      </ThemeProvider>,
    );

    const input = await screen.findByLabelText('Months to keep');
    input.focus();
    expect(input).toHaveFocus();

    months = 12;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['admin', 'settings'] });
    });

    const saved = await screen.findByDisplayValue('12');
    expect(saved).toHaveFocus();
  });

  it('keeps the months field focused when save is clicked', async () => {
    let months = 6;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as { retentionMonths: number };
          months = body.retentionMonths;
        }
        return json({ retentionMonths: months, aiProvider: 'none', rightsGate: 'off' });
      }),
    );
    const client = createQueryClient();
    render(
      <ThemeProvider>
        <QueryClientProvider client={client}>
          <RetentionTab />
        </QueryClientProvider>
      </ThemeProvider>,
    );

    const input = await screen.findByLabelText('Months to keep');
    const user = userEvent.setup();
    await user.click(input);
    await user.clear(input);
    await user.type(input, '12');
    expect(input).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Save retention' }));

    const saved = await screen.findByDisplayValue('12');
    expect(saved).toHaveFocus();
    expect(saved).toBe(input);
  });

  it('keeps a digit typed while the save is still in flight', async () => {
    let months = 6;
    let release: () => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          months = (JSON.parse(String(init.body)) as { retentionMonths: number }).retentionMonths;
        }
        return json({ retentionMonths: months, aiProvider: 'none', rightsGate: 'off' });
      }),
    );
    const client = createQueryClient();
    render(
      <ThemeProvider>
        <QueryClientProvider client={client}>
          <RetentionTab />
        </QueryClientProvider>
      </ThemeProvider>,
    );

    const input = await screen.findByLabelText('Months to keep');
    const user = userEvent.setup();
    await user.click(input);
    await user.clear(input);
    await user.type(input, '1');
    await user.click(screen.getByRole('button', { name: 'Save retention' }));
    await user.type(input, '8');
    expect((input as HTMLInputElement).value).toBe('18');
    expect(input).toHaveFocus();

    await act(async () => {
      release();
      await Promise.resolve();
    });

    expect(await screen.findByDisplayValue('18')).toHaveFocus();
    expect((input as HTMLInputElement).value).toBe('18');
  });
});
