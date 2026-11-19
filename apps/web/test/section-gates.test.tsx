import { SEEDED_ROLES } from '@vision/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { renderRoutes, signedInAs, stubApi } from './helpers';

const VIDEO = '01ARYZ6S41TSV4RRFFQ69G5FAV';

/** Pages that belong to a section. Without that section they are not found. */
const GATED = [
  '/customers',
  `/customers/${VIDEO}`,
  '/anonymised',
  '/search',
  `/videos/${VIDEO}`,
  '/screenings',
  '/screenings/new',
  `/screenings/${VIDEO}`,
] as const;

const KNOWLEDGE = ['/knowledge', `/knowledge/${VIDEO}`] as const;

const BID_ROLES = SEEDED_ROLES.filter((role) => !role.sections.includes('videos'));

function signIn(sections: readonly string[]) {
  stubApi(
    signedInAs({
      id: '01A',
      email: 'mia@mantu.com',
      name: 'Mia',
      role: sections.includes('platform.admin') ? 'admin' : 'member',
      sections,
    }),
  );
}

async function open(sections: readonly string[], path: string) {
  signIn(sections);
  const view = renderRoutes(createRoutes, [path]);
  return view;
}

describe('section gates', () => {
  it('covers every bid-only role', () => {
    expect(BID_ROLES.map((role) => role.name)).toEqual([
      'Bid manager',
      'Bid contributor',
      'Pricing approver',
      'Reviewer',
      'Director',
    ]);
  });

  it.each(BID_ROLES.map((role) => [role.name, role.sections] as const))(
    '%s gets Page not found on library and screening pages, and Bid Pipeline on /bids',
    async (_name, sections) => {
      for (const path of GATED) {
        const view = await open(sections, path);
        expect(
          await screen.findByRole('heading', { name: 'Page not found' }),
          path,
        ).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Customers' })).not.toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'New screening' })).not.toBeInTheDocument();
        view.unmount();
      }
      const bids = await open(sections, '/bids');
      expect(await screen.findByRole('heading', { name: 'Bid Pipeline' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
      bids.unmount();
    },
  );

  it('lets a manager open the library and screenings', async () => {
    const manager = SEEDED_ROLES.find((role) => role.name === 'Manager');
    expect(manager).toBeTruthy();
    const library = await open(manager?.sections ?? [], '/customers');
    expect(await screen.findByRole('heading', { name: 'Customers' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
    library.unmount();
    const screenings = await open(manager?.sections ?? [], '/screenings');
    expect(await screen.findByRole('heading', { name: 'My screenings' })).toBeInTheDocument();
    screenings.unmount();
  });

  it('lets an admin open the library', async () => {
    const admin = SEEDED_ROLES.find((role) => role.name === 'Admin');
    const view = await open(admin?.sections ?? [], '/search');
    expect(await screen.findByRole('heading', { name: 'Search' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
    view.unmount();
  });

  it('opens Knowledge only for the section, and hides it from the other roles', async () => {
    for (const role of SEEDED_ROLES) {
      for (const path of KNOWLEDGE) {
        const view = await open(role.sections, path);
        if (role.sections.includes('knowledge')) {
          expect(
            await screen.findByRole('heading', { name: 'Knowledge' }),
            path,
          ).toBeInTheDocument();
          expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
        } else {
          expect(
            await screen.findByRole('heading', { name: 'Page not found' }),
            path,
          ).toBeInTheDocument();
          expect(screen.queryByLabelText('Search')).not.toBeInTheDocument();
        }
        view.unmount();
      }
    }
  });

  it('splits videos and shares, so one section does not open the other', async () => {
    const videos = await open(['videos'], '/screenings');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    videos.unmount();
    const shares = await open(['shares'], '/customers');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    shares.unmount();
    const own = await open(['shares'], '/screenings');
    expect(await screen.findByRole('heading', { name: 'My screenings' })).toBeInTheDocument();
    own.unmount();
  });
});
