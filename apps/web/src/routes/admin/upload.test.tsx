import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '../../../test/helpers';
import UploadPage from './upload';

const PARTS_SENTENCE =
  'Add finished videos to the library. Large files are sent in parts, so an interrupted upload carries on where it stopped.';

describe('upload header', () => {
  it('names the page and keeps the file limits on the drop zone', () => {
    renderRoutes([{ path: '/admin/upload', element: <UploadPage /> }], ['/admin/upload']);
    expect(screen.getByRole('heading', { level: 1, name: 'Upload' })).toBeInTheDocument();
    expect(screen.getByText('Drop finished videos here')).toBeInTheDocument();
    expect(screen.getByText('MP4, MOV, WebM or MKV, up to 10 GiB each.')).toBeInTheDocument();
    expect(screen.queryByText(PARTS_SENTENCE)).not.toBeInTheDocument();
  });
});
