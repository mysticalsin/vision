import { describe, expect, it } from 'vitest';
import {
  composePage,
  meetingSource,
  newsSource,
  storySource,
  type ComposedPage,
} from './landing.js';
import {
  LANDING_SHARE_MAX_MS,
  LANDING_SHARE_MIN_MS,
  hashLandingPassword,
  landingDocCookieAssignment,
  landingOfficeDocument,
  landingOfficeText,
  reconLandingDocument,
  landingPasswordPolicy,
  bidLandingDocuments,
  publicLandingDocuments,
  studioLandingDocuments,
  landingRecipientProblem,
  landingRecipients,
  landingShareExpiryAllowed,
  landingShareLive,
  landingFilmChoices,
  landingStudioChoice,
  landingStudioSearch,
  verifyLandingPassword,
} from './landing-share.js';

const NOW = 1_700_000_000_000;

describe('landing document share', () => {
  it('offers more than one film and the page plays the one staff pick', () => {
    const films = landingFilmChoices('mantu');
    expect(films.map((film) => film.src)).toEqual(['/landings/mantu.mp4', '/landings/amaris.mp4']);
    expect(landingFilmChoices('amaris')).toHaveLength(2);
    expect(landingFilmChoices('other')).toEqual([]);
    const picked = films[1];
    expect(picked).toBeDefined();
    const page = composePage({
      customer: 'mantu',
      story: storySource(null),
      videos: [
        {
          kind: 'asset',
          id: picked?.src ?? '',
          title: picked?.label ?? '',
          src: picked?.src ?? '',
        },
      ],
    });
    expect(page?.videos.map((video) => video.src)).toContain('/landings/amaris.mp4');
    expect(page?.videos.map((video) => video.src)).toContain('/landings/mantu.mp4');
  });

  it('offers Word, PowerPoint, and plain text only when download is on', () => {
    expect(publicLandingDocuments('tok/en', false)).toEqual([]);
    expect(publicLandingDocuments('tok/en', true)).toEqual([
      { label: 'PowerPoint', href: '/api/public/d/tok%2Fen/pptx' },
      { label: 'Word proposal', href: '/api/public/d/tok%2Fen/docx' },
      { label: 'Plain text', href: '/api/public/d/tok%2Fen/txt' },
    ]);
    expect(studioLandingDocuments('mantu', '?film=1').map((item) => item.href)).toEqual([
      '/api/landing-pages/mantu/pptx?film=1',
      '/api/landing-pages/mantu/docx?film=1',
      '/api/landing-pages/mantu/txt?film=1',
    ]);
    expect(bidLandingDocuments('01ARZ3NDEKTSV4RRFFQ69G5FAV')).toEqual([
      { label: 'PowerPoint', href: '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/answers/pptx' },
      { label: 'Word proposal', href: '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/answers/docx' },
      { label: 'Plain text', href: '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/answers/txt' },
    ]);
  });

  it('keeps an expiry inside five minutes and 366 days', () => {
    expect(landingShareExpiryAllowed(NOW + LANDING_SHARE_MIN_MS, NOW)).toBe(true);
    expect(landingShareExpiryAllowed(NOW + LANDING_SHARE_MIN_MS - 1, NOW)).toBe(false);
    expect(landingShareExpiryAllowed(NOW + LANDING_SHARE_MAX_MS, NOW)).toBe(true);
    expect(landingShareExpiryAllowed(NOW + LANDING_SHARE_MAX_MS + 1, NOW)).toBe(false);
  });

  it('treats a missing, revoked, and expired link as not live', () => {
    expect(landingShareLive(null, NOW)).toBe(false);
    expect(landingShareLive({ revokedAt: NOW, expiresAt: NOW + 60_000 }, NOW)).toBe(false);
    expect(landingShareLive({ revokedAt: null, expiresAt: NOW }, NOW)).toBe(false);
    expect(landingShareLive({ revokedAt: null, expiresAt: NOW + 1 }, NOW)).toBe(true);
  });

  it('accepts a password of 8 to 200 characters and checks it', async () => {
    expect(landingPasswordPolicy('short')).toBe('short');
    expect(landingPasswordPolicy('a'.repeat(201))).toBe('long');
    expect(landingPasswordPolicy('correct horse')).toBe('ok');
    expect(landingPasswordPolicy('        ')).toBe('short');
    expect(landingPasswordPolicy('  short  ')).toBe('short');
    expect(landingPasswordPolicy('  correct horse  ')).toBe('ok');
    const stored = await hashLandingPassword('correct horse');
    expect(await verifyLandingPassword('correct horse', stored)).toBe(true);
    expect(await verifyLandingPassword('wrong horse', stored)).toBe(false);
  });

  it('keeps distinct recipient addresses', () => {
    expect(landingRecipients(['Ada@Example.com', 'ada@example.com', 'bea@example.com'])).toEqual([
      'ada@example.com',
      'bea@example.com',
    ]);
    expect(landingRecipients([])).toBeNull();
    expect(landingRecipients(['not-an-email'])).toBeNull();
    expect(landingRecipientProblem([])).toBe('empty');
    expect(landingRecipientProblem(['not-an-email'])).toBe('invalid');
    expect(landingRecipientProblem(['ada@example.com', 'not-an-email'])).toBe('invalid');
    expect(
      landingRecipientProblem(Array.from({ length: 51 }, (_, index) => `a${index}@example.com`)),
    ).toBe('long');
    expect(landingRecipientProblem(['Ada@Example.com'])).toBeNull();
  });

  it('accepts an https film or a Vision asset path and drops anything else', () => {
    expect(landingStudioChoice('https://cdn.example/chosen.mp4', null).video).toMatchObject({
      kind: 'url',
      url: 'https://cdn.example/chosen.mp4',
    });
    expect(landingStudioChoice('/landings/amaris.mp4', '1').video).toMatchObject({
      kind: 'asset',
      src: '/landings/amaris.mp4',
    });
    expect(landingStudioChoice('javascript:alert(1)', null).rejected).toBe(true);
    expect(landingStudioChoice('', '1').anonymized).toBe(true);
  });

  it('leaves a Vision asset path out of an anonymized studio link', () => {
    expect(landingStudioSearch('/landings/extra.mp4', true)).toBe('?anon=1');
    expect(landingStudioSearch('/landings/extra.mp4', false)).toBe('?film=%2Flandings%2Fextra.mp4');
    expect(landingStudioSearch('https://cdn.example/chosen.mp4', true)).toBe(
      '?film=https%3A%2F%2Fcdn.example%2Fchosen.mp4&anon=1',
    );
  });

  it('leaves a film that names the customer out of an anonymized studio link', () => {
    const amaris = { name: 'Amaris', slug: 'amaris' };
    const mantu = { name: 'Mantu', slug: 'mantu' };
    expect(landingStudioSearch('https://cdn.example/amaris.mp4', true, amaris)).toBe('?anon=1');
    expect(landingStudioSearch('https://cdn.example/reel.mp4', true, amaris)).toBe(
      '?film=https%3A%2F%2Fcdn.example%2Freel.mp4&anon=1',
    );
    expect(landingStudioSearch('https://cdn.example/amaris.mp4', false, amaris)).toBe(
      '?film=https%3A%2F%2Fcdn.example%2Famaris.mp4',
    );
    expect(landingStudioSearch('https://cdn.example/montu.mp4', true, mantu)).toBe('?anon=1');
    expect(landingStudioSearch('https://cdn.example/mantu-reel.mp4', true, mantu)).toBe('?anon=1');
    expect(landingStudioSearch('https://cdn.example/%61maris.mp4', true, amaris)).toBe('?anon=1');
  });

  it('writes the local sample into the Vision document and leaves meeting and news out', () => {
    const page = composePage({
      customer: 'amaris',
      story: storySource(null),
      meeting: meetingSource(null),
      news: newsSource(null),
    });
    expect(page).not.toBeNull();
    if (!page) return;
    const document = landingOfficeDocument(page, null);
    expect(document.title).toBe('The film stays in the room.');
    expect(document.companyLabel).toBe('Amaris');
    expect(document.sections.some((section) => section.label === 'Work')).toBe(true);
    expect(document.sections.some((section) => section.value.includes('Customer films'))).toBe(
      false,
    );
    expect(
      document.sections.find((section) => section.label === 'Customer films stay in the room')
        ?.value,
    ).toContain('account team');
    expect(document.sections.find((section) => section.id === 'anonymized')?.value).toBe('No');
    expect(document.sections.some((section) => section.label === 'Meeting')).toBe(false);
    expect(document.sections.some((section) => section.label === 'Watermark')).toBe(false);
    expect(landingOfficeDocument(page, 'ada@example.com').sections.at(-1)).toEqual({
      id: 'watermark',
      label: 'Watermark',
      value: 'ada@example.com',
    });
    const text = landingOfficeText(document);
    expect(text).toContain('The film stays in the room.');
    expect(text).toContain('Amaris');
    expect(text).toContain('mailing finished explainers');
    expect(text).toContain('/landings/amaris.jpg');
    expect(text).toContain(
      'These stories are a local sample. Spotlight Rev is not connected, so nothing was pulled from it.',
    );
    expect(text).not.toContain('<');
  });

  it('fails when the document drops the opening, the work, the story, or the film', () => {
    const page = composePage({ customer: 'mantu', story: storySource(null) });
    expect(page).not.toBeNull();
    if (!page) return;
    const document = landingOfficeDocument(page, null);
    expect(reconLandingDocument(page, document).passed).toBe(true);
    const lied = reconLandingDocument(page, {
      ...document,
      title: 'Other title',
      sections: [{ id: 'work-1', label: 'Work', value: 'A different engagement.' }],
    });
    expect(lied.passed).toBe(false);
    expect(lied.findings).toEqual([
      'The document title does not match the landing.',
      'The document opening does not match the landing.',
      'The document work does not match the landing.',
      'The document story does not match the landing.',
      'The document film does not match the landing.',
    ]);
    const filmOnly = reconLandingDocument(page, {
      ...document,
      sections: document.sections.map((section) =>
        section.label === 'Film'
          ? { ...section, value: 'Other film\n/landings/amaris.mp4' }
          : section,
      ),
    });
    expect(filmOnly.findings).toEqual(['The document film does not match the landing.']);
    const oneLine = document.sections.filter(
      (section) => section.id !== 'work-2' && section.id !== 'work-3',
    );
    const shortWork = reconLandingDocument(page, { ...document, sections: oneLine });
    expect(shortWork.findings).toEqual(['The document work does not match the landing.']);
  });

  it('leaves a link out of the document when the page would not show it', () => {
    const page: ComposedPage = {
      origin: 'bid',
      slug: 'amaris',
      name: 'Amaris',
      headline: 'Note',
      lede: '',
      anonymized: false,
      videos: [],
      sections: [
        {
          id: 'news-1',
          kind: 'news',
          heading: 'Harbour note',
          body: 'Today',
          url: 'javascript:alert(1)',
        },
        {
          id: 'news-2',
          kind: 'news',
          heading: 'Room note',
          body: 'Yesterday',
          url: 'https://example.com/room',
        },
      ],
    };
    const text = landingOfficeText(landingOfficeDocument(page, null));
    expect(text).toContain('Harbour note');
    expect(text).toContain('Today');
    expect(text).not.toContain('javascript:');
    expect(text).toContain('https://example.com/room');
  });

  it('leaves a film out of the document when the page would not play it', () => {
    const library = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    const page: ComposedPage = {
      origin: 'bid',
      slug: 'amaris',
      name: 'Amaris',
      headline: 'Note',
      lede: '',
      anonymized: false,
      sections: [],
      videos: [
        {
          id: 'bad',
          kind: 'url',
          title: 'Bad film',
          src: 'javascript:alert(1)',
          anonymized: false,
        },
        {
          id: library,
          kind: 'library',
          title: 'Library film',
          src: library,
          anonymized: true,
        },
        {
          id: 'good',
          kind: 'sample',
          title: 'Good film',
          src: '/landings/amaris.mp4',
          poster: '/landings/amaris.jpg',
          anonymized: false,
        },
        {
          id: 'script-still',
          kind: 'sample',
          title: 'Script still',
          src: '/landings/mantu.mp4',
          poster: 'javascript:alert(1)',
          anonymized: false,
        },
      ],
    };
    const text = landingOfficeText(landingOfficeDocument(page, null));
    expect(text).not.toContain('javascript:');
    expect(text).not.toContain('Bad film');
    expect(text).toContain(library);
    expect(text).toContain('/landings/amaris.mp4');
    expect(text).toContain('/landings/amaris.jpg');
    expect(text).toContain('/landings/mantu.mp4');
    expect(text).toContain('Good film');
    expect(text).toContain('Script still');
  });

  it('keeps a film title on one line in the document', () => {
    const page: ComposedPage = {
      origin: 'bid',
      slug: 'amaris',
      name: 'Amaris',
      headline: 'Note',
      lede: '',
      anonymized: false,
      sections: [],
      videos: [
        {
          id: 'split',
          kind: 'sample',
          title: 'Good\nfilm\u0000',
          src: '/landings/amaris.mp4',
          anonymized: false,
        },
        {
          id: 'empty',
          kind: 'sample',
          title: '\u0000',
          src: '/landings/mantu.mp4',
          anonymized: false,
        },
      ],
    };
    const text = landingOfficeText(landingOfficeDocument(page, null));
    expect(text).toContain('Good film');
    expect(text).not.toContain('Good\nfilm');
    expect(text).not.toContain('\u0000');
    expect(text).toContain('/landings/amaris.mp4');
    expect(text).not.toContain('/landings/mantu.mp4');
  });

  it('keeps a section on one line in the document', () => {
    const page: ComposedPage = {
      origin: 'bid',
      slug: 'amaris',
      name: 'Amaris',
      headline: 'Note',
      lede: '',
      anonymized: false,
      sections: [
        {
          id: 'news-1',
          kind: 'news',
          heading: 'Harbour\nnote\u0000',
          body: 'To\nday\u0000',
          url: 'https://example.com/room',
        },
      ],
      videos: [],
    };
    const text = landingOfficeText(landingOfficeDocument(page, 'ada\nexample.com'));
    expect(text).toContain('Harbour note');
    expect(text).not.toContain('Harbour\nnote');
    expect(text).toContain('To day');
    expect(text).not.toContain('To\nday');
    expect(text).not.toContain('\u0000');
    expect(text).toContain('https://example.com/room');
    expect(text).toContain('ada example.com');
    expect(text).not.toContain('ada\nexample.com');
  });

  it('keeps the document title and company on one line each', () => {
    const page: ComposedPage = {
      origin: 'bid',
      slug: 'amaris',
      name: 'Ama\nris\u0000',
      headline: 'The\nfilm\u0000',
      lede: 'Open\ning\u0000',
      anonymized: false,
      sections: [],
      videos: [],
    };
    const text = landingOfficeText(landingOfficeDocument(page, null));
    expect(text.startsWith('The film\nAma ris\n')).toBe(true);
    expect(text).not.toContain('The\nfilm');
    expect(text).not.toContain('Ama\nris');
    expect(text).not.toContain('\u0000');
    expect(text).not.toContain('local sample');
    expect(text).toContain('Opening');
    expect(text).toContain('Open ing');
    expect(text).not.toContain('Open\ning');
  });

  it('wears the page brand on a named document and leaves it off when anonymized', () => {
    const mantu = composePage({ customer: 'mantu', story: storySource(null) });
    const amaris = composePage({ customer: 'amaris', story: storySource(null) });
    const hidden = composePage({
      customer: 'mantu',
      story: storySource(null),
      anonymized: true,
    });
    expect(mantu).not.toBeNull();
    expect(amaris).not.toBeNull();
    expect(hidden).not.toBeNull();
    if (!mantu || !amaris || !hidden) return;
    expect(landingOfficeDocument(mantu, null).theme).toEqual({
      background: '#17121A',
      highlight: '#F8F060',
      ink: '#FFFFFF',
    });
    expect(landingOfficeDocument(amaris, null).theme).toEqual({
      background: '#0E0E10',
      highlight: '#FFDD77',
      ink: '#FFFFFF',
    });
    expect(landingOfficeDocument(hidden, null).theme).toBeUndefined();
    expect(JSON.stringify(landingOfficeDocument(mantu, null))).not.toContain('Art Director');
    expect(landingOfficeDocument(mantu, null).images).toEqual([
      { id: 'mantu-mark', kind: 'image', name: '/brand/symbol-white.png' },
    ]);
    expect(landingOfficeDocument(amaris, null).images).toEqual([]);
    expect(landingOfficeDocument(hidden, null).images).toEqual([]);
  });

  it('puts the page film in the named document and leaves an outside address out', () => {
    const mantu = composePage({ customer: 'mantu', story: storySource(null) });
    const hidden = composePage({
      customer: 'mantu',
      story: storySource(null),
      anonymized: true,
    });
    expect(mantu).not.toBeNull();
    expect(hidden).not.toBeNull();
    if (!mantu || !hidden) return;
    expect(landingOfficeDocument(mantu, null).videos).toEqual([
      { id: 'sample:mantu', kind: 'video', name: '/landings/mantu.mp4' },
    ]);
    expect(landingOfficeDocument(hidden, null).videos).toEqual([]);
    const outside: ComposedPage = {
      ...mantu,
      videos: [
        {
          id: 'cdn',
          kind: 'url',
          title: 'Reel',
          src: 'https://cdn.example/reel.mp4',
          anonymized: false,
        },
      ],
    };
    expect(landingOfficeDocument(outside, null).videos).toEqual([]);
  });

  it('sends the document session cookie only to the document API', () => {
    const cookie = landingDocCookieAssignment('tok', 60, true);
    expect(cookie).toContain('Path=/api/public/d');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).not.toMatch(/Path=\/;/);
  });
});
