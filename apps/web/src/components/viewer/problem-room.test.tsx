import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
import { ProblemRoom, type ProblemRoomPayload } from './ProblemRoom';

const open: ProblemRoomPayload = {
  available: true,
  statement: 'Invoices wait on a missing match.',
  caveats: 'Figures are illustrative',
  assumptions: [{ id: 'days', name: 'Days', unit: 'days', min: 0, max: 90, value: null }],
};

describe('problem room', () => {
  it('renders nothing when the problem is not available', () => {
    const view = renderWithProviders(<ProblemRoom room={{ available: false }} />);
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByText(open.statement)).not.toBeInTheDocument();
  });

  it('shows the problem and the caveats and no extra tagline', () => {
    renderWithProviders(<ProblemRoom room={open} />);
    expect(screen.getByText(open.statement)).toBeInTheDocument();
    expect(screen.getByText('Figures are illustrative')).toBeInTheDocument();
    expect(screen.queryByText(/your problem, proven/i)).not.toBeInTheDocument();
  });

  it('renders an unsaved assumption as unknown and no result', () => {
    renderWithProviders(<ProblemRoom room={open} />);
    expect(screen.getByText(/unknown/i)).toBeInTheDocument();
    expect(screen.queryByText(/return/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\b666\b/)).not.toBeInTheDocument();
  });

  it('shows the owner draft and not another buyer payload', () => {
    renderWithProviders(
      <ProblemRoom
        room={{
          ...open,
          brief: { status: 'draft', body: 'synthetic brief the buyer can share internally' },
        }}
      />,
    );
    expect(screen.getByText('synthetic brief the buyer can share internally')).toBeInTheDocument();
    renderWithProviders(<ProblemRoom room={open} />);
    expect(screen.getAllByText('synthetic brief the buyer can share internally')).toHaveLength(1);
  });

  it('shows the plain words a refused save returned', () => {
    renderWithProviders(
      <ProblemRoom
        room={open}
        onSaveAssumption={() => undefined}
        saveError="You said no, so this was not saved."
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('You said no, so this was not saved.');
  });

  it('starts a draft when there is no brief and keeps the status separate', () => {
    renderWithProviders(<ProblemRoom room={open} onSaveBrief={() => undefined} />);
    expect(screen.getByRole('textbox', { name: 'Champion brief' })).toBeInTheDocument();
    renderWithProviders(
      <ProblemRoom
        room={{
          ...open,
          brief: { status: 'released', body: 'Synthetic brief edited in the browser walk' },
        }}
      />,
    );
    expect(screen.getByText('released').closest('p')?.textContent).toBe('released');
    expect(
      screen.getByText('Synthetic brief edited in the browser walk').closest('p')?.textContent,
    ).toBe('Synthetic brief edited in the browser walk');
  });
});
