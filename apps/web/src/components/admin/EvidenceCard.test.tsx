import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
import type { Detection } from '@/lib/admin';
import { EvidenceCard } from './EvidenceCard';

function detection(source: Detection['source'], frameUrl: string | null): Detection {
  return {
    id: 'd1',
    text: 'Northwind',
    normalized: 'northwind',
    source,
    startMs: 1000,
    confidence: 0.9,
    status: 'pending',
    matchedCustomerId: null,
    matchedCustomerName: null,
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    frameUrl,
  };
}

function renderCard(source: Detection['source'], frameUrl: string | null) {
  renderWithProviders(
    <EvidenceCard
      detection={detection(source, frameUrl)}
      onSeek={vi.fn()}
      onConfirm={vi.fn()}
      onDismiss={vi.fn()}
      locked={false}
    />,
  );
}

describe('evidence card', () => {
  it('does not say a screen hit with no frame was heard in speech', () => {
    renderCard('screen', null);
    expect(screen.queryByText(/heard in speech/i)).not.toBeInTheDocument();
    expect(screen.getByText(/on screen/i)).toBeInTheDocument();
  });

  it('says a speech hit with no frame was heard', () => {
    renderCard('speech', null);
    expect(screen.getByText(/heard in speech/i)).toBeInTheDocument();
  });
});
