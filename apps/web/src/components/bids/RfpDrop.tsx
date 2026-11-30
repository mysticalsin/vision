import { FACT_COMPANIES, FACT_COMPANY_LABEL, titleFromFileName } from '@vision/core';
import { useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { useNavigate } from 'react-router';
import { Label } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { useCreateBid } from '@/lib/bids';
import { cn } from '@/lib/cn';
import { prepareKnowledgeFile, PrepareError, type ReviewedText } from '@/lib/knowledge-ocr';

const selectClass =
  'h-12 w-full min-w-0 rounded-xl border border-input bg-card px-4 text-base text-foreground transition-[border-color,box-shadow] duration-150 focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

function plainDropError(message: string): string {
  switch (message) {
    case 'That file needs text':
      return 'That file has no text yet. Try another file.';
    case 'That file is too large':
      return 'That file is too large.';
    case 'That file could not be read':
      return 'That file could not be read. Try another file.';
    case 'Could not save':
      return 'Could not create this bid. Try again.';
    default:
      return message;
  }
}

/** Drop an RFP. The title comes from the file name. Company defaults to Mantu. */
export function RfpDrop() {
  const create = useCreateBid();
  const navigate = useNavigate();
  const [company, setCompany] = useState<(typeof FACT_COMPANIES)[number]>('mantu');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(file: File) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const prepared = await prepareKnowledgeFile(file, () => undefined);
      const body = new FormData();
      body.set('title', titleFromFileName(file.name));
      body.set('company', company);
      body.set('file', file);
      if (prepared.kind === 'review') {
        if (prepared.text.trim() === '') {
          setError('That file needs text');
          return;
        }
        attachReview(body, prepared);
      }
      const draft = await create.mutateAsync(body);
      void navigate(`/bids/${draft.bid.id}`);
    } catch (err) {
      const message =
        err instanceof PrepareError
          ? err.message
          : err instanceof ApiError
            ? err.message
            : 'Could not save';
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  const drop = useDropzone({
    multiple: false,
    disabled: busy,
    onDrop: (files) => {
      const next = files[0];
      if (next) void submit(next);
    },
  });

  const shown = error ? plainDropError(error) : '';

  return (
    <section className="grid gap-4" aria-labelledby="rfp-drop-heading" data-testid="rfp-drop">
      <div>
        <h2 id="rfp-drop-heading" className="text-xl text-heading">
          Drop an RFP
        </h2>
        <p className="mt-2 max-w-2xl text-base leading-relaxed text-muted-foreground">
          Drop the buyer's file. The proposal is built from Knowledge and from work already done.
          Spotlight Rev is called when a client is connected. Until then the proposal uses the local
          sample, and it says so.
        </p>
      </div>
      <div className="max-w-xs">
        <Label htmlFor="rfp-company">Company</Label>
        <select
          id="rfp-company"
          className={selectClass}
          value={company}
          onChange={(event) => setCompany(event.target.value as (typeof FACT_COMPANIES)[number])}
        >
          {FACT_COMPANIES.map((item) => (
            <option key={item} value={item}>
              {FACT_COMPANY_LABEL[item]}
            </option>
          ))}
        </select>
      </div>
      <div
        {...drop.getRootProps()}
        className={cn(
          'grid min-h-40 min-w-0 cursor-pointer place-items-center rounded-2xl border border-dashed px-6 py-8 text-center transition-colors',
          drop.isDragActive || drop.isFocused ? 'border-primary bg-accent' : 'border-input bg-card',
          shown && 'border-danger bg-danger-soft',
          busy && 'cursor-wait',
        )}
      >
        <input
          {...drop.getInputProps({
            id: 'rfp-file',
            'aria-label': 'RFP',
            'aria-invalid': shown ? true : undefined,
          })}
        />
        <div className="grid gap-1">
          <p className="text-base font-medium text-heading">Drop the RFP</p>
          <p className="text-sm text-muted-foreground" role={busy ? 'status' : undefined}>
            {busy ? 'Building the proposal' : 'PDF, Word, or text'}
          </p>
        </div>
      </div>
      {shown ? (
        <p role="alert" className="text-sm text-danger">
          {shown}
        </p>
      ) : null}
    </section>
  );
}

function attachReview(body: FormData, review: ReviewedText) {
  body.set('ocrText', review.text);
  body.set('ocrConfidence', String(Math.round(review.confidence)));
  body.set(
    'ocrPages',
    JSON.stringify(
      (review.pages.length ? review.pages : [{ page: 1, confidence: review.confidence }]).map(
        (page) => ({
          page: page.page,
          confidence: Math.round(page.confidence),
        }),
      ),
    ),
  );
  body.set('ocrCorrected', '1');
  if (review.language) body.set('ocrLanguage', review.language);
  if (review.script) body.set('ocrScript', review.script);
}
