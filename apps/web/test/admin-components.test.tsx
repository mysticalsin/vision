import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DismissDialog, ConfirmCustomerDialog } from '@/components/admin/DetectionList';
import { PublishPanel } from '@/components/admin/PublishPanel';
import { AnalysisEditor, parseTime } from '@/components/admin/AnalysisEditor';
import type { AdminVideoDetail, Detection, ReviewData } from '@/lib/admin';
import { json, renderRoutes, renderWithProviders } from './helpers';

// jsdom has no ResizeObserver, which Radix's checkbox measures with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const video = {
  id: '01V',
  title: 'Invoice matching',
  status: 'needs_review',
  section: null,
  publishedVersionId: null,
} as unknown as AdminVideoDetail['video'];
const version = { id: '01R', number: 1, status: 'needs_review' } as ReviewData['version'];

const detection = (over: Partial<Detection> = {}): Detection => ({
  id: '01D',
  text: 'ACME Logistics',
  normalized: 'acme logistics',
  source: 'screen',
  startMs: 1000,
  confidence: 0.9,
  status: 'pending',
  matchedCustomerId: null,
  matchedCustomerName: null,
  resolutionNote: null,
  resolvedBy: null,
  resolvedAt: null,
  frameUrl: null,
  ...over,
});

function renderPanel(detections: Detection[]) {
  return renderRoutes(
    [
      {
        path: '/',
        element: <PublishPanel video={video} version={version} detections={detections} />,
      },
    ],
    ['/'],
  );
}

describe('PublishPanel', () => {
  it('blocks Anonymised while a detection is pending and lists why', () => {
    renderPanel([detection()]);
    expect(
      screen.getByRole('checkbox', { name: 'I confirm this video names no customer' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Publish to Anonymised' })).toBeDisabled();
    expect(
      screen.getByText(/1 customer-name detection is still pending review/),
    ).toBeInTheDocument();
  });

  it('defaults to Customers when a customer is confirmed, and refuses Anonymised then', async () => {
    const user = userEvent.setup();
    renderPanel([
      detection({ status: 'confirmed', matchedCustomerId: '01C', matchedCustomerName: 'ACME' }),
    ]);
    expect(screen.getByRole('button', { name: 'Publish to Customers' })).toBeEnabled();
    await user.click(screen.getByRole('radio', { name: /^Anonymised/ }));
    expect(
      screen.getByRole('checkbox', { name: 'I confirm this video names no customer' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Publish to Anonymised' })).toBeDisabled();
    expect(
      screen.getByText(/cannot be published while a customer is confirmed/),
    ).toBeInTheDocument();
  });

  it('needs at least one confirmed customer for Customers', async () => {
    const user = userEvent.setup();
    renderPanel([detection({ status: 'dismissed' })]);
    await user.click(screen.getByRole('radio', { name: /^Customers/ }));
    expect(screen.getByRole('button', { name: 'Publish to Customers' })).toBeDisabled();
    expect(screen.getByText(/at least one confirmed customer/)).toBeInTheDocument();
  });

  it('publishes Anonymised only after the explicit confirmation, sending it to the server', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => json({ video: { id: '01V' } }));
    vi.stubGlobal('fetch', fetchMock);
    renderPanel([detection({ status: 'dismissed' })]);
    const publish = screen.getByRole('button', { name: 'Publish to Anonymised' });
    expect(publish).toBeDisabled();
    await user.click(
      screen.getByRole('checkbox', { name: 'I confirm this video names no customer' }),
    );
    expect(publish).toBeEnabled();
    await user.click(publish);
    await waitFor(() => expect(screen.getByText('Published to Anonymised')).toBeInTheDocument());
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/admin/videos/01V/publish');
    expect(JSON.parse(String(init.body))).toEqual({
      versionId: '01R',
      section: 'anonymised',
      noCustomerConfirmed: true,
    });
    expect(screen.getByRole('link', { name: 'View the video' })).toHaveAttribute(
      'href',
      '/videos/01V',
    );
  });

  it("shows the server's reasons as written when it refuses", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          {
            error: {
              code: 'conflict',
              message: 'This version cannot be published yet',
              details: { reasons: ['First reason, verbatim', 'Second reason, verbatim'] },
            },
          },
          409,
        ),
      ),
    );
    renderPanel([detection({ status: 'dismissed' })]);
    await user.click(
      screen.getByRole('checkbox', { name: 'I confirm this video names no customer' }),
    );
    await user.click(screen.getByRole('button', { name: 'Publish to Anonymised' }));
    const alert = await screen.findByText('The server refused this publish');
    const box = alert.closest('[role=alert]') as HTMLElement;
    expect(within(box).getByText('First reason, verbatim')).toBeInTheDocument();
    expect(within(box).getByText('Second reason, verbatim')).toBeInTheDocument();
  });

  it('says a published version is locked instead of offering a publish', () => {
    renderRoutes(
      [
        {
          path: '/',
          element: (
            <PublishPanel
              video={{
                ...video,
                publishedVersionId: '01R',
                section: 'customers',
                status: 'published',
              }}
              version={version}
              detections={[]}
            />
          ),
        },
      ],
      ['/'],
    );
    expect(screen.getByText('Live in Customers')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Publish to/ })).toBeNull();
  });
});

describe('DismissDialog', () => {
  it('needs a reason before it can be sent', async () => {
    const user = userEvent.setup();
    renderWithProviders(<DismissDialog detection={detection()} onClose={() => {}} />);
    const submit = screen.getByRole('button', { name: 'Dismiss detection' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText('Reason'), 'Our own product name');
    expect(submit).toBeEnabled();
  });

  it('cannot ignore a name that matches a known customer, and says why', () => {
    renderWithProviders(
      <DismissDialog
        detection={detection({ matchedCustomerId: '01C', matchedCustomerName: 'ACME Corp' })}
        onClose={() => {}}
      />,
    );
    const box = screen.getByRole('checkbox', { name: 'Never flag this name again' });
    expect(box).toBeDisabled();
    expect(box).toHaveAccessibleDescription(/known customer ACME Corp/);
  });

  it('sends the never-flag choice for a name that is not a customer', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => json({ detection: {} }));
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(<DismissDialog detection={detection()} onClose={() => {}} />);
    await user.type(screen.getByLabelText('Reason'), 'A partner');
    await user.click(screen.getByRole('checkbox', { name: 'Never flag this name again' }));
    await user.click(screen.getByRole('button', { name: 'Dismiss detection' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/admin/detections/01D/resolve');
    expect(JSON.parse(String(init.body))).toEqual({
      action: 'dismiss',
      reason: 'A partner',
      ignoreForever: true,
    });
  });
});

describe('ConfirmCustomerDialog', () => {
  it('starts from a name the server can store when the detection text is longer', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/admin/customers')) return json({ items: [] });
      return json({ detection: {} });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(
      <ConfirmCustomerDialog detection={detection({ text: 'A'.repeat(150) })} onClose={() => {}} />,
    );
    expect(screen.getByLabelText('Customer name')).toHaveValue('A'.repeat(120));
    await user.click(screen.getByRole('button', { name: 'Confirm customer' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const posted = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/resolve')) as
      [string, RequestInit] | undefined;
    expect(posted).toBeTruthy();
    expect(JSON.parse(String(posted?.[1].body)).newCustomerName).toBe('A'.repeat(120));
  });
});

describe('AnalysisEditor chapter times', () => {
  it('saves a chapter that is not on a whole second at the same millisecond', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(
      <AnalysisEditor
        versionId="01R"
        analysis={{
          summary: 'The summary.',
          chapters: [{ startMs: 1500, title: 'Intro' }],
          transcript: [],
          languageDetected: 'en',
        }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Save summary and chapters' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).chapters).toEqual([{ startMs: 1500, title: 'Intro' }]);
  });
});

describe('parseTime', () => {
  it('reads m:ss, h:mm:ss and seconds, and refuses anything else', () => {
    expect(parseTime('1:15')).toBe(75_000);
    expect(parseTime('1:02:05')).toBe(3_725_000);
    expect(parseTime('90')).toBe(90_000);
    expect(parseTime('1:xx')).toBeNull();
    expect(parseTime('')).toBeNull();
  });
});

describe('AnalysisEditor for a live version', () => {
  it('is read-only and explains why', () => {
    renderWithProviders(
      <AnalysisEditor
        versionId="01R"
        locked
        analysis={{
          summary: 'The summary.',
          chapters: [{ startMs: 0, title: 'Intro' }],
          transcript: [],
          languageDetected: 'en',
        }}
      />,
    );
    expect(
      screen.getByText("Upload a new version to change a live video's summary."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save summary/ })).toBeNull();
    expect(screen.queryByLabelText('AI summary')).toBeNull();
    expect(screen.getByText('The summary.')).toBeInTheDocument();
  });
});
