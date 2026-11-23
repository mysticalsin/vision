import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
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
});
