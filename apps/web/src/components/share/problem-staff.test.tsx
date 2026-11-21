import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
import { ProblemStaff } from './ProblemStaff';

describe('problem staff controls', () => {
  it('explains an empty approve instead of doing nothing', async () => {
    const user = userEvent.setup();
    const approve = vi.fn();
    renderWithProviders(
      <ProblemStaff videos={[]} onApprove={approve} onBind={vi.fn()} onRelease={vi.fn()} />,
    );
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(approve).not.toHaveBeenCalled();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/name/i);
    expect(alert).toHaveTextContent(/statement/i);
  });

  it('approves, binds, and releases without a client boolean', async () => {
    const user = userEvent.setup();
    const approve = vi.fn();
    const bind = vi.fn();
    const release = vi.fn();
    renderWithProviders(
      <ProblemStaff
        videos={[{ videoId: 'v1', title: 'Synthetic story' }]}
        briefs={[
          {
            viewerId: 'vw',
            email: 'buyer@example.test',
            status: 'draft',
            body: 'Synthetic brief the buyer started',
          },
        ]}
        onApprove={approve}
        onBind={bind}
        onRelease={release}
      />,
    );
    await user.type(screen.getByLabelText('Name'), 'Invoice delay');
    await user.type(screen.getByLabelText('Statement'), 'Invoices wait on a missing match.');
    await user.type(screen.getByLabelText('Assumption'), 'Days');
    await user.type(screen.getByLabelText('Unit'), 'days');
    await user.clear(screen.getByLabelText('Minimum'));
    await user.type(screen.getByLabelText('Minimum'), '0');
    await user.clear(screen.getByLabelText('Maximum'));
    await user.type(screen.getByLabelText('Maximum'), '90');
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(approve).toHaveBeenCalledWith({
      name: 'Invoice delay',
      statement: 'Invoices wait on a missing match.',
      assumptions: [{ id: 'days', name: 'Days', unit: 'days', min: 0, max: 90 }],
    });
    expect(JSON.stringify(approve.mock.calls)).not.toContain('synthetic');

    await user.click(screen.getByRole('button', { name: 'Bind' }));
    expect(bind).toHaveBeenCalledWith('v1');
    expect(screen.queryByRole('button', { name: 'Mark synthetic' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Release' }));
    expect(release).toHaveBeenCalledWith('vw');
  });

  it('shows a draft and does not offer release when there is no draft', async () => {
    const user = userEvent.setup();
    const release = vi.fn();
    const props = {
      videos: [{ videoId: 'v1', title: 'Synthetic story' }],
      onApprove: vi.fn(),
      onBind: vi.fn(),
      onRelease: release,
    };
    renderWithProviders(<ProblemStaff {...props} briefs={[]} />);
    expect(screen.queryByRole('button', { name: 'Release' })).not.toBeInTheDocument();
    renderWithProviders(
      <ProblemStaff
        {...props}
        briefs={[
          {
            viewerId: 'vw',
            email: 'buyer@example.test',
            status: 'draft',
            body: 'Synthetic brief the buyer started',
          },
        ]}
      />,
    );
    expect(screen.getByText('Synthetic brief the buyer started')).toBeInTheDocument();
    expect(screen.getByText('draft').closest('p')?.textContent).toBe('draft');
    await user.click(screen.getByRole('button', { name: 'Release' }));
    expect(release).toHaveBeenCalledWith('vw');
  });
});
