import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PROBLEM_TEMPLATES } from '@vision/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRange, type BriefView } from '@/lib/brief';
import { json, renderWithProviders } from '../../../test/helpers';
import { BriefPanel } from '../viewer/BriefPanel';
import { BriefForm } from './BriefForm';

// Synthetic brief: invented figures, no client.
const template = PROBLEM_TEMPLATES[0];
const brief = (o: Partial<BriefView> = {}): BriefView => ({
  templateId: template.id,
  templateVersion: template.version,
  template: {
    title: template.title,
    version: template.version,
    summary: template.summary,
    prompts: [...template.prompts],
    inputs: [...template.inputs],
    validated: false,
  },
  label: 'UNVALIDATED',
  status: 'with_buyer',
  revision: 4,
  assumptions: { people: { low: 2, high: 4, by: 'seller' } },
  problem: 'Reports are rebuilt by hand.',
  impact: null,
  nextStep: null,
  estimate: [],
  proof: [],
  illustrations: 0,
  updatedAt: 1_700_000_000_000,
  updatedBy: { role: 'seller' },
  releasedAt: null,
  text: 'Champion brief: Synthetic\nReleased 2023-11-14',
  ...o,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseRange', () => {
  it('reads both ends, one end as an exact figure, and empty as unknown', () => {
    expect(parseRange({ low: '2', high: '4' }, 10)).toEqual({ low: 2, high: 4 });
    expect(parseRange({ low: '1,500', high: '' }, 5000)).toEqual({ low: 1500, high: 1500 });
    expect(parseRange({ low: ' ', high: '' }, 10)).toBeNull();
  });

  it('refuses reversed, negative, non-numeric and out-of-bound figures', () => {
    expect(parseRange({ low: '5', high: '2' }, 10)).toEqual({ error: 'The low end is above the high end' });
    expect(parseRange({ low: '-1', high: '2' }, 10)).toEqual({ error: 'Use a number of zero or more' });
    expect(parseRange({ low: 'lots', high: '' }, 10)).toEqual({ error: 'Use a number of zero or more' });
    expect(parseRange({ low: '1', high: '200' }, 168)).toEqual({ error: 'At most 168' });
  });
});

describe('BriefForm', () => {
  it('shows unknown figures as unknown, recomputes as you type, and saves only known ranges', async () => {
    const saved: unknown[] = [];
    const user = userEvent.setup();
    renderWithProviders(
      <BriefForm brief={brief()} tone="portal" saving={false} saveLabel="Save brief" onSave={(c) => saved.push(c)} />,
    );
    const figures = screen.getByLabelText('Estimate');
    expect(figures).toHaveTextContent('Unknown: needs Hours each of them spends on it per week; Working weeks per year');
    expect(screen.getByText('Estimate (UNVALIDATED: ranges from the assumptions, not measurements)')).toBeInTheDocument();
    expect(figures).not.toHaveTextContent(/\b0 hours\b/);

    const hours = screen.getByRole('group', { name: 'Hours each of them spends on it per week' });
    await user.type(within(hours).getByLabelText('From'), '5');
    await user.type(within(hours).getByLabelText('To'), '10');
    const weeks = screen.getByRole('group', { name: 'Working weeks per year' });
    await user.type(within(weeks).getByLabelText('From'), '46');
    expect(figures).toHaveTextContent('460 to 1,840 hours');

    await user.click(screen.getByRole('button', { name: 'Save brief' }));
    expect(saved).toEqual([
      {
        assumptions: {
          people: { low: 2, high: 4 },
          hoursPerWeek: { low: 5, high: 10 },
          weeksPerYear: { low: 46, high: 46 },
        },
        problem: 'Reports are rebuilt by hand.',
        impact: null,
        nextStep: null,
      },
    ]);
  });

  it('blocks saving while a range is invalid and says why', async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <BriefForm brief={brief()} tone="room" saving={false} saveLabel="Save changes" onSave={onSave} />,
    );
    const share = screen.getByRole('group', { name: 'Share of that time the change could remove' });
    await user.type(within(share).getByLabelText('To'), '120');
    expect(within(share).getByText('At most 100')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });
});

describe('BriefPanel', () => {
  it('shows nothing when the sender has not shared a brief', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ error: { code: 'not_found', message: 'No brief' } }, 404)),
    );
    const { container } = renderWithProviders(<BriefPanel token="synthetic" />);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows a released brief read-only, with its label', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ brief: brief({ status: 'released', releasedAt: 1_700_000_000_000 }) })),
    );
    renderWithProviders(<BriefPanel token="synthetic" />);
    const region = await screen.findByRole('region', { name: 'Champion brief' });
    expect(region).toHaveTextContent('UNVALIDATED');
    expect(region).toHaveTextContent('It no longer changes.');
    expect(within(region).queryByRole('button')).toBeNull();
    expect(within(region).queryByRole('textbox')).toBeNull();
  });

  it('saves a buyer edit against the revision it started from', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          bodies.push(JSON.parse(String(init.body)));
          return json({ brief: brief({ revision: 5, impact: 'Decisions wait.', updatedBy: { role: 'buyer' } }) });
        }
        return json({ brief: brief() });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<BriefPanel token="synthetic" />);
    const region = await screen.findByRole('region', { name: 'Champion brief' });
    await user.type(within(region).getByLabelText('Impact'), 'Decisions wait.');
    await user.click(within(region).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ revision: 4, impact: 'Decisions wait.' });
    expect(await within(region).findByText('Saved. The sender sees your changes.')).toBeInTheDocument();
  });
});
