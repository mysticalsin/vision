import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderWithProviders } from '../../test/helpers';
import { RoomMetric, type RoomMetricData } from '@/components/share/RoomMetric';

const asOf = Date.UTC(2026, 10, 12, 3, 0, 0);

function metric(overrides: Partial<RoomMetricData> = {}): RoomMetricData {
  return {
    asOf,
    days30: { opens: 0, saves: 0 },
    days90: { opens: 4, saves: 0 },
    neverOpened: 2,
    ...overrides,
  };
}

describe('problem room metric', () => {
  it('states an empty window as no calculator opens', () => {
    renderWithProviders(<RoomMetric metric={metric()} />);
    expect(screen.getByText('no calculator opens in this window')).toBeInTheDocument();
    expect(screen.queryByText('no rooms in this window')).not.toBeInTheDocument();
  });

  it('shows no number on error, and no rate when nothing opened', () => {
    renderWithProviders(<RoomMetric metric={{ error: true }} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it('keeps 30 days and 90 days apart and shows the as-of time', () => {
    renderWithProviders(<RoomMetric metric={metric()} />);
    expect(screen.getByText('no calculator opens in this window')).toBeInTheDocument();
    expect(screen.getByText('0')).toBeInTheDocument();
    expect(screen.getByText(/of 4 calculator open/)).toBeInTheDocument();
    expect(screen.getByText(/Rooms whose calculator never opened/)).toBeInTheDocument();
    expect(screen.getAllByText(/2026/).length).toBeGreaterThan(0);
    const analytics = readFileSync('src/routes/admin/analytics.tsx', 'utf8');
    expect(analytics).not.toContain('no calculator opens in this window');
  });

  it('shows a local date range, the day count, and saves of rooms', () => {
    renderWithProviders(<RoomMetric metric={metric()} />);
    expect(screen.getByText(/save of/)).toBeInTheDocument();
    expect(screen.getByText('30 days')).toBeInTheDocument();
    expect(screen.queryByText(/Opens/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}T/)).not.toBeInTheDocument();
    const start = new Date(asOf - 90 * 24 * 60 * 60 * 1000).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
    expect(
      screen.getByText(new RegExp(start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))),
    ).toBeInTheDocument();
  });
});
