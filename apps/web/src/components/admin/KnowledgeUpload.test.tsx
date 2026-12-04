import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { PrepareError } from '@/lib/knowledge-ocr';
import { renderWithProviders } from '../../../test/helpers';
import { KnowledgeUpload } from './KnowledgeUpload';

const prepare = vi.hoisted(() => vi.fn());
const recognise = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
const isPdf = vi.hoisted(() => vi.fn(() => false));

vi.mock('@/lib/knowledge-ocr', () => ({
  prepareKnowledgeFile: prepare,
  recogniseDocument: recognise,
  isPdfFile: isPdf,
  PrepareError: class PrepareError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'PrepareError';
    }
  },
}));

vi.mock('@/lib/knowledge', async () => {
  const actual = await vi.importActual<typeof import('@/lib/knowledge')>('@/lib/knowledge');
  return {
    ...actual,
    knowledgeResource: {
      ...actual.knowledgeResource,
      create,
    },
  };
});

const fields = {
  title: '',
  kind: 'proposal' as const,
  label: 'sales_knowledge' as const,
  confidentiality: 'internal' as const,
  region: '',
  client: '',
  sector: '',
  year: '',
};

function fileInput(): HTMLInputElement {
  const input = document.querySelector('#knowledge-file');
  if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
  return input;
}

function hasCode(text: string | null, codes: readonly number[]): boolean {
  if (text === null) return false;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (codes.includes(code)) return true;
  }
  return false;
}

function reviewOf(text: string, confidence: number, pages: { page: number; confidence: number }[]) {
  return {
    kind: 'review' as const,
    text,
    confidence,
    pages,
    script: null,
    language: 'eng',
  };
}

describe('KnowledgeUpload', () => {
  beforeEach(() => {
    prepare.mockReset();
    recognise.mockReset();
    create.mockReset();
    isPdf.mockReset();
    isPdf.mockReturnValue(false);
  });

  it('leaves Add disabled until there is something to paste', () => {
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.getByLabelText('Upload')).toBeInTheDocument();
    expect(screen.getByLabelText('Paste')).toBeInTheDocument();
  });

  it('shows Reading until preparation finishes', async () => {
    const user = userEvent.setup();
    prepare.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'note.txt', { type: 'text/plain' }));
    const reading = await screen.findByRole('status');
    expect(reading).toHaveTextContent('Reading');
    expect(reading).toHaveFocus();
    expect(screen.getByRole('progressbar', { name: 'note.txt' })).toHaveAttribute('value', '0');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('shows recognition progress on the existing scale', async () => {
    const user = userEvent.setup();
    prepare.mockImplementation((_file: File, onProgress: (ratio: number) => void) => {
      onProgress(0.5);
      return new Promise(() => {});
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByText('Recognising')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'scan.png' })).toHaveAttribute('value', '40');
    expect(create).not.toHaveBeenCalled();
  });

  it('waits for Save before uploading a text file', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'hello' });
    create.mockResolvedValue({ created: true, data: {} });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['hello'], 'note.txt', { type: 'text/plain' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Review');
    expect(screen.getByLabelText('Text')).toHaveValue('hello');
    expect(create).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Uploaded');
    expect(create).toHaveBeenCalledOnce();
    expect(screen.getByRole('progressbar', { name: 'note.txt' })).toHaveAttribute('value', '100');
  });

  it('saves an empty text file and shows the server refusal', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: ' \n ' });
    create.mockRejectedValue(new ApiError(400, 'validation', 'That file is empty'));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File([], 'empty.txt', { type: 'text/plain' }));
    expect(await screen.findByText('Press Save to store this file.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Text')).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is empty');
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[1]).not.toHaveProperty('ocrText');
  });

  it('keeps Add disabled when the title is only slashes', async () => {
    const user = userEvent.setup();
    renderWithProviders(<KnowledgeUpload fields={{ ...fields, title: '///' }} />);
    await user.type(screen.getByLabelText('Paste'), 'Northwind keeps the regional proposal');
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('does not store an empty title as pasted.txt', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'Northwind keeps the regional proposal' });
    create.mockResolvedValue({ created: true, data: {} });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.type(screen.getByLabelText('Paste'), 'Northwind keeps the regional proposal');
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.queryByText('pasted.txt')).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('renders a chosen file name without control or bidi characters', async () => {
    const user = userEvent.setup();
    prepare.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const raw = `note${'\u202E'}${'\u007F'}${'\u0085'}.txt`;
    await user.upload(fileInput(), new File(['x'], raw, { type: 'text/plain' }));
    expect(await screen.findByRole('progressbar', { name: 'note.txt' })).toBeInTheDocument();
    expect(screen.getByText('note.txt')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: raw })).not.toBeInTheDocument();
    expect(hasCode(document.body.textContent, [0x7f, 0x85, 0x202e])).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it('renders a dot path file name as file', async () => {
    const user = userEvent.setup();
    prepare.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], '..', { type: 'text/plain' }));
    expect(await screen.findByRole('progressbar', { name: 'file' })).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: '..' })).not.toBeInTheDocument();
    expect(screen.queryByText('..')).not.toBeInTheDocument();
  });

  it('names a paste from a title that had bidi and control characters', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'Northwind keeps the regional proposal' });
    create.mockResolvedValue({ created: true, data: {} });
    renderWithProviders(
      <KnowledgeUpload fields={{ ...fields, title: `Harbour${'\u202E'}${'\u007F'} note` }} />,
    );
    await user.type(screen.getByLabelText('Paste'), 'Northwind keeps the regional proposal');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Harbour note.txt')).toBeInTheDocument();
    expect(hasCode(document.body.textContent, [0x7f, 0x202e])).toBe(false);
    expect(create).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect((create.mock.calls[0]?.[0] as File).name).toBe('Harbour note.txt');
  });

  it('names a paste titled .. as file.txt', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'Northwind keeps the regional proposal' });
    create.mockResolvedValue({ created: true, data: {} });
    renderWithProviders(<KnowledgeUpload fields={{ ...fields, title: '..' }} />);
    await user.type(screen.getByLabelText('Paste'), 'Northwind keeps the regional proposal');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('file.txt')).toBeInTheDocument();
    expect(screen.queryByText('..')).not.toBeInTheDocument();
    expect(screen.queryByText('...txt')).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('does not split an emoji at the end of a long paste name', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'Northwind keeps the regional proposal' });
    const title = `${'a'.repeat(179)}\u{1F600}`;
    renderWithProviders(<KnowledgeUpload fields={{ ...fields, title }} />);
    await user.type(screen.getByLabelText('Paste'), 'Northwind keeps the regional proposal');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const name = await screen.findByRole('progressbar');
    expect(name).toHaveAccessibleName(`${'a'.repeat(179)}.txt`);
    const shown = name.getAttribute('aria-label') ?? '';
    for (const char of shown) {
      const code = char.codePointAt(0) ?? 0;
      expect(code < 0xd800 || code > 0xdfff).toBe(true);
    }
  });

  it('warns when a file name is only whitespace and does not borrow the title', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'hello' });
    renderWithProviders(<KnowledgeUpload fields={{ ...fields, title: 'Harbour note' }} />);
    await user.upload(fileInput(), new File(['hello'], '   ', { type: 'text/plain' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That file needs a name.');
    expect(screen.queryByText('Harbour note.txt')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('uploads the sanitized name the type gate and the row both use', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'hello' });
    create.mockResolvedValue({ created: true, data: {} });
    const raw = `note.txt${'\u202E'}${'\u200B'}${'\uFE0F'}`;
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['hello'], raw, { type: 'text/plain' }));
    expect(await screen.findByRole('progressbar', { name: 'note.txt' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(create).toHaveBeenCalledOnce();
    expect((create.mock.calls[0]?.[0] as File).name).toBe('note.txt');
  });

  it('offers the full file name from a single line at keyboard focus', async () => {
    const user = userEvent.setup();
    prepare.mockReturnValue(new Promise(() => {}));
    const name = `${'n'.repeat(80)}.txt`;
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], name, { type: 'text/plain' }));
    const label = await screen.findByText(name);
    expect(label).toHaveAttribute('title', name);
    expect(label).toHaveAttribute('aria-label', name);
    expect(label.tabIndex).toBe(0);
    expect(label.className).toContain('truncate');
  });

  it('names a paste from the title', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'Northwind keeps the regional proposal' });
    create.mockResolvedValue({ created: true, data: {} });
    renderWithProviders(<KnowledgeUpload fields={{ ...fields, title: 'Harbour note' }} />);
    await user.type(screen.getByLabelText('Paste'), 'Northwind keeps the regional proposal');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Harbour note.txt')).toBeInTheDocument();
    expect(screen.queryByText('pasted.txt')).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(create.mock.calls[0]?.[0]).toBeInstanceOf(File);
    expect((create.mock.calls[0]?.[0] as File).name).toBe('Harbour note.txt');
    expect(screen.getByLabelText('Paste')).toHaveValue('');
  });

  it('does not upload a reading until Save, then sends the edited text', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue(reviewOf('Harbour', 90, [{ page: 1, confidence: 90 }]));
    create.mockResolvedValue({ created: true, data: {} });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    const text = await screen.findByLabelText('Text');
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText('Confidence 90')).toBeInTheDocument();
    await user.clear(text);
    await user.type(text, 'Harbour edited');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({
        confidentiality: 'internal',
        ocrText: 'Harbour edited',
        ocrConfidence: '90',
        ocrCorrected: '1',
        ocrLanguage: 'eng',
      }),
    );
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(screen.queryByLabelText('Text')).not.toBeInTheDocument();
  });

  it('keeps the reading on screen and disables Save while the upload is in flight', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue(reviewOf('Harbour', 90, [{ page: 1, confidence: 90 }]));
    create.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploading')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByLabelText('Text')).toHaveValue('Harbour');
    expect(screen.getByRole('progressbar', { name: 'scan.png' })).toHaveAttribute('value', '90');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(create).toHaveBeenCalledOnce();
  });

  it('does not upload a reading when confidentiality has not been chosen', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue(reviewOf('Harbour', 90, [{ page: 1, confidence: 90 }]));
    renderWithProviders(<KnowledgeUpload fields={{ ...fields, confidentiality: '' }} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    const save = await screen.findByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    await user.click(save);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not upload a text file when confidentiality is blank', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'hello' });
    renderWithProviders(<KnowledgeUpload fields={{ ...fields, confidentiality: '' }} />);
    await user.upload(fileInput(), new File(['hello'], 'note.txt', { type: 'text/plain' }));
    const save = await screen.findByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    await user.click(save);
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByText('Uploaded')).not.toBeInTheDocument();
  });

  it('does not upload an empty reading', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue(reviewOf('Harbour', 90, [{ page: 1, confidence: 90 }]));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    await user.clear(await screen.findByLabelText('Text'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That file needs text')).toBeInTheDocument();
    expect(screen.getByLabelText('Text')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('shows a prepare failure with a next step and Retry', async () => {
    const user = userEvent.setup();
    prepare.mockRejectedValue(new PrepareError('That file could not be read'));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('That file could not be read');
    expect(alert).toHaveClass('text-danger');
    expect(alert).toHaveFocus();
    expect(screen.getByText('Try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('says when the file is already here', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'hello' });
    create.mockResolvedValue({ created: false, data: {} });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['hello'], 'note.txt', { type: 'text/plain' }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    const notice = await screen.findByText('That file is already here');
    expect(notice).not.toHaveClass('text-danger');
  });

  it('shows a network failure as Could not upload, with a next step and Retry', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'hello' });
    create.mockRejectedValue(new Error('nope'));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['hello'], 'note.txt', { type: 'text/plain' }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not upload');
    expect(alert).toHaveClass('text-danger');
    expect(screen.getByText('Try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    // A bar left at the saving mark reads as success next to the failure.
    expect(screen.getByRole('progressbar', { name: 'note.txt' })).toHaveValue(0);
  });

  it('shows the server refusal sentences, including a legacy office file, and the next step', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: null });
    create
      .mockRejectedValueOnce(new ApiError(400, 'validation', 'That file is empty'))
      .mockRejectedValueOnce(new ApiError(400, 'validation', 'That file is too large'))
      .mockRejectedValueOnce(new ApiError(400, 'validation', 'That file type is not supported'));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File([], 'empty.txt', { type: 'text/plain' }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is empty');
    expect(screen.getByRole('progressbar', { name: 'empty.txt' })).toHaveValue(0);
    expect(screen.getByText('Choose a file that has text.')).toBeInTheDocument();
    await user.upload(fileInput(), new File(['x'], 'big.txt', { type: 'text/plain' }));
    await user.click(screen.getAllByRole('button', { name: 'Save' }).at(-1)!);
    expect(await screen.findByText('That file is too large')).toBeInTheDocument();
    expect(screen.getByText('Choose a smaller file.')).toBeInTheDocument();
    await user.upload(fileInput(), new File(['x'], 'legacy.doc', { type: 'application/msword' }));
    await user.click(screen.getAllByRole('button', { name: 'Save' }).at(-1)!);
    expect(await screen.findByText('That file type is not supported')).toBeInTheDocument();
    expect(
      screen.getByText('Use a pdf, docx, xlsx, pptx, txt, md, png, or jpg.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Save it as \.docx or \.pptx/)).not.toBeInTheDocument();
    expect(create).toHaveBeenCalledTimes(3);
  });

  it('shows an undetected language and a script name', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({
      kind: 'review',
      text: 'Harbour',
      confidence: 70,
      pages: [{ page: 1, confidence: 70 }],
      script: 'Latin',
      language: null,
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByText('Language not detected')).toBeInTheDocument();
    expect(screen.getByText('Latin')).toBeInTheDocument();
  });

  it('recognises a PDF the server still says needs text', async () => {
    const user = userEvent.setup();
    isPdf.mockReturnValue(true);
    prepare.mockResolvedValue({ kind: 'direct', text: null });
    create.mockRejectedValueOnce(new ApiError(400, 'validation', 'That file needs text'));
    recognise.mockImplementation(async (_file: File, onProgress: (ratio: number) => void) => {
      onProgress(0.25);
      return reviewOf('From the scan', 70, [{ page: 1, confidence: 70 }]);
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['%PDF'], 'pages.pdf', { type: 'application/pdf' }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByLabelText('Text')).toHaveValue('From the scan');
    expect(create).toHaveBeenCalledOnce();
    expect(recognise).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('keeps one row per file when two files are picked together', async () => {
    // The reducer is one file at a time. The picker allows several files, and each file is its own
    // row that waits for Save. A file picked while a review is open still replaces that row.
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'hello' });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), [
      new File(['one'], 'one.txt', { type: 'text/plain' }),
      new File(['two'], 'two.txt', { type: 'text/plain' }),
    ]);
    expect(await screen.findByText('one.txt')).toBeInTheDocument();
    expect(screen.getByText('two.txt')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(2);
    expect(create).not.toHaveBeenCalled();
  });

  it('replaces the file under review instead of starting a second row', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({ kind: 'direct', text: 'first' });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['first'], 'first.txt', { type: 'text/plain' }));
    expect(await screen.findByLabelText('Text')).toHaveValue('first');
    prepare.mockResolvedValue({ kind: 'direct', text: 'second' });
    await user.upload(fileInput(), new File(['second'], 'second.txt', { type: 'text/plain' }));
    expect(await screen.findByLabelText('Text')).toHaveValue('second');
    expect(screen.getAllByLabelText('Text')).toHaveLength(1);
    expect(screen.queryByText('first.txt')).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('stops the read when Escape is pressed', async () => {
    const user = userEvent.setup();
    prepare.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'note.txt', { type: 'text/plain' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Reading');
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('status')).toHaveTextContent('Cancelled');
    expect(create).not.toHaveBeenCalled();
  });
});

describe('KnowledgeUpload low pages', () => {
  beforeEach(() => {
    prepare.mockReset();
    recognise.mockReset();
    create.mockReset();
    isPdf.mockReset();
    isPdf.mockReturnValue(false);
  });

  it('marks a page at 79 and leaves a page at 80 unmarked', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({
      kind: 'review',
      text: 'Harbour',
      confidence: 79,
      pages: [
        { page: 1, confidence: 79 },
        { page: 2, confidence: 80 },
      ],
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(
      await screen.findByText('Page 1 may be misread. Check the text before using it.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Page 2 may be misread/)).not.toBeInTheDocument();
  });

  it('does not mark a page at 80', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({
      kind: 'review',
      text: 'Harbour',
      confidence: 80,
      pages: [{ page: 1, confidence: 80 }],
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    await user.upload(fileInput(), new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByText('Confidence 80')).toBeInTheDocument();
    expect(screen.queryByText(/^Low/)).not.toBeInTheDocument();
  });

  it('announces a refusal and clears the bar', async () => {
    const user = userEvent.setup();
    prepare.mockRejectedValue(new PrepareError('That file is too large'));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is too large');
    expect((screen.getByRole('progressbar') as HTMLProgressElement).value).toBe(0);
  });

  it('announces recognising in a polite live region', async () => {
    const user = userEvent.setup();
    prepare.mockImplementation((_file: File, onProgress: (ratio: number) => void) => {
      onProgress(0.5);
      return new Promise(() => undefined);
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByText('Recognising')).toHaveAttribute('aria-live', 'polite');
  });
});

describe('KnowledgeUpload upload limit', () => {
  beforeEach(() => {
    prepare.mockReset();
    create.mockReset();
    prepare.mockResolvedValue({ kind: 'direct' });
  });

  it('drops the bar when the server says too many requests', async () => {
    const user = userEvent.setup();
    create.mockRejectedValueOnce(new ApiError(429, 'rate_limited', 'Too many requests'));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    const file = new File(['Northwind keeps the regional proposal\n'], 'note-21.txt', {
      type: 'text/plain',
    });
    await user.upload(input, file);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Too many requests')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'note-21.txt' })).toHaveAttribute('value', '0');
  });

  it('fills the bar when the upload is stored', async () => {
    const user = userEvent.setup();
    create.mockResolvedValueOnce({ created: true, data: { id: '01ITEM' } });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(
      input,
      new File(['Northwind keeps the regional proposal\n'], 'note-01.txt', {
        type: 'text/plain',
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'note-01.txt' })).toHaveAttribute(
      'value',
      '100',
    );
  });
});
