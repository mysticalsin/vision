import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

const BID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const owner = { ...MEMBER, sections: ['bid', 'platform.admin'] as const };

const filled = {
  id: 'buyer',
  label: 'Buyer',
  status: 'filled' as 'filled' | 'empty',
  value: 'TEST Harbour',
  reason: null,
  ownerSection: 'bid.qualify',
  rule: 'document',
  citation: { type: 'rfp' as const, start: 0, end: 19, span: 'Buyer: TEST Harbour' },
};

function draft(extra: {
  fields: (typeof filled)[];
  assets: { id: string; kind: 'image' | 'video'; name: string; mediaType: string }[];
  review: { at: number } | null;
}) {
  return {
    bid: {
      id: BID,
      title: 'TEST Harbour bid',
      company: 'mantu' as const,
      templateId: 'proposal-v1',
      templateVersion: 1,
      updatedAt: 1,
    },
    fields: extra.fields,
    coverage: {
      filled: extra.fields.filter((field) => field.status === 'filled').length,
      total: extra.fields.length,
    },
    sources: { rfp: 'Buyer: TEST Harbour', context: '' },
    assets: extra.assets,
    review: extra.review,
  };
}

describe('bid answers', () => {
  it('asks for the open fields and a picture before writing', async () => {
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () =>
        json(
          draft({
            fields: [{ ...filled, id: 'price', label: 'Pricing', status: 'empty', value: '' }],
            assets: [],
            review: null,
          }),
        ),
    });
    renderRoutes(createRoutes, [`/bids/${BID}`]);
    expect(await screen.findByText(/Open fields are left out/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Mark it reviewed' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Landing page' })).toHaveAttribute(
      'href',
      `/bids/${BID}/page`,
    );
    expect(screen.getByRole('link', { name: 'PowerPoint' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/pptx`,
    );
    expect(screen.getByRole('link', { name: 'Word document' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/docx`,
    );
  });

  it('offers the three answers once the bid is reviewed', async () => {
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () =>
        json(
          draft({
            fields: [filled],
            assets: [
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB2',
                kind: 'image',
                name: 'harbour.png',
                mediaType: 'image/png',
              },
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB3',
                kind: 'video',
                name: 'harbour.mp4',
                mediaType: 'video/mp4',
              },
            ],
            review: { at: 1 },
          }),
        ),
    });
    renderRoutes(createRoutes, [`/bids/${BID}`]);
    expect(await screen.findByRole('link', { name: 'Ready to send' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Landing page' })).toHaveAttribute(
      'href',
      `/bids/${BID}/page`,
    );
    expect(screen.getByRole('link', { name: 'PowerPoint' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/pptx`,
    );
    expect(screen.getByRole('link', { name: 'Word document' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/docx`,
    );
  });

  it('offers the plain text beside the Word file', async () => {
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () =>
        json(
          draft({
            fields: [filled],
            assets: [
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB2',
                kind: 'image',
                name: 'harbour.png',
                mediaType: 'image/png',
              },
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB3',
                kind: 'video',
                name: 'harbour.mp4',
                mediaType: 'video/mp4',
              },
            ],
            review: { at: 1 },
          }),
        ),
    });
    renderRoutes(createRoutes, [`/bids/${BID}/document`]);
    expect(await screen.findByRole('link', { name: 'Download the plain text' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/txt`,
    );
    expect(screen.getByRole('link', { name: 'Download the Word proposal' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/docx`,
    );
  });

  it('shows the Word proposal in the same order as the file', async () => {
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () =>
        json(
          draft({
            fields: [{ ...filled, id: 'price', label: 'Pricing', value: 'EUR 500 a day' }, filled],
            assets: [
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB2',
                kind: 'image',
                name: 'harbour.png',
                mediaType: 'image/png',
              },
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB3',
                kind: 'video',
                name: 'harbour.mp4',
                mediaType: 'video/mp4',
              },
            ],
            review: { at: 1 },
          }),
        ),
    });
    renderRoutes(createRoutes, [`/bids/${BID}/document`]);
    await screen.findByRole('link', { name: 'Download the Word proposal' });
    const labels = screen.getAllByRole('heading').map((heading) => heading.textContent);
    const buyer = labels.indexOf('Buyer');
    const pricing = labels.indexOf('Pricing');
    expect(buyer).toBeGreaterThanOrEqual(0);
    expect(pricing).toBeGreaterThan(buyer);
  });

  it('shows the passage the words were taken from when the answer is reviewed', async () => {
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () =>
        json(
          draft({
            fields: [filled],
            assets: [
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB2',
                kind: 'image',
                name: 'harbour.png',
                mediaType: 'image/png',
              },
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB3',
                kind: 'video',
                name: 'harbour.mp4',
                mediaType: 'video/mp4',
              },
            ],
            review: null,
          }),
        ),
    });
    renderRoutes(createRoutes, [`/bids/${BID}/review`]);
    const sources = await screen.findByRole('region', { name: 'Sources' });
    expect(within(sources).getByRole('heading', { name: 'Buyer' })).toBeVisible();
    expect(within(sources).getByText('Buyer: TEST Harbour')).toBeVisible();
  });

  it('keeps that passage off the landing page', async () => {
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () =>
        json(
          draft({
            fields: [filled],
            assets: [
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB2',
                kind: 'image',
                name: 'harbour.png',
                mediaType: 'image/png',
              },
              {
                id: '01ARZ3NDEKTSV4RRFFQ69G5FB3',
                kind: 'video',
                name: 'harbour.mp4',
                mediaType: 'video/mp4',
              },
            ],
            review: { at: 1 },
          }),
        ),
    });
    renderRoutes(createRoutes, [`/bids/${BID}/page`]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'TEST Harbour bid' }),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Sources' })).not.toBeInTheDocument();
    expect(screen.queryByText('Buyer: TEST Harbour')).not.toBeInTheDocument();
  });

  it('renders the bid page with the same landing and the chosen video', async () => {
    const videoId = '01ARZ3NDEKTSV4RRFFQ69G5FB3';
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () =>
        json(
          draft({
            fields: [filled],
            assets: [
              {
                id: videoId,
                kind: 'video',
                name: 'harbour.mp4',
                mediaType: 'video/mp4',
              },
            ],
            review: null,
          }),
        ),
    });
    renderRoutes(createRoutes, [`/bids/${BID}/page`]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'TEST Harbour bid' }),
    ).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Buyer' })).toBeVisible();
    expect(screen.getByText('TEST Harbour')).toBeVisible();
    expect(document.querySelector('video')).toHaveAttribute(
      'src',
      `/api/bids/${BID}/assets/${videoId}`,
    );
    expect(screen.queryByTestId('proposal-page')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
    const story = document.querySelector('.story-page');
    expect(story).toHaveAttribute('data-customer', 'mantu');
    expect(story?.querySelector('.story-mark-img')).toHaveAttribute(
      'src',
      '/brand/symbol-white.png',
    );
    expect(screen.getByRole('link', { name: 'PowerPoint' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/pptx`,
    );
    expect(screen.getByRole('link', { name: 'Word proposal' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/docx`,
    );
    expect(screen.getByRole('link', { name: 'Plain text' })).toHaveAttribute(
      'href',
      `/api/bids/${BID}/answers/txt`,
    );
  });

  it('uses the Mantu film when the proposal has no video of its own', async () => {
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () =>
        json(
          draft({
            fields: [filled],
            assets: [],
            review: null,
          }),
        ),
    });
    renderRoutes(createRoutes, [`/bids/${BID}/page`]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'TEST Harbour bid' }),
    ).toBeVisible();
    expect(document.querySelector('video')).toHaveAttribute('src', '/landings/mantu.mp4');
    expect(document.querySelector('.story-page')).toHaveAttribute('data-customer', 'mantu');
    expect(screen.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Sources' })).not.toBeInTheDocument();
    expect(screen.queryByText('Buyer: TEST Harbour')).not.toBeInTheDocument();
  });
});
