import { FACT_COMPANIES, FACT_COMPANY_LABEL } from '@vision/core';
import { useRef, useState, type FormEvent } from 'react';
import { useDropzone } from 'react-dropzone';
import { Link, useNavigate } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { useCreateBid } from '@/lib/bids';
import { prepareKnowledgeFile, PrepareError, type ReviewedText } from '@/lib/knowledge-ocr';

const areaClass =
  'min-h-28 w-full min-w-0 max-w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

/** One file and one paste. The draft is filled from both. */
export default function BidNewPage() {
  const create = useCreateBid();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [company, setCompany] = useState<(typeof FACT_COMPANIES)[number]>('mantu');
  const [context, setContext] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [review, setReview] = useState<ReviewedText | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const readToken = useRef(0);

  const drop = useDropzone({
    multiple: false,
    onDrop: (files) => {
      const next = files[0];
      if (!next) return;
      const token = ++readToken.current;
      setError('');
      setFile(next);
      setReview(null);
      setReading(true);
      void prepareKnowledgeFile(next, () => undefined)
        .then((prepared) => {
          if (token !== readToken.current) return;
          if (prepared.kind === 'review') setReview(prepared);
        })
        .catch((err: unknown) => {
          if (token !== readToken.current) return;
          setFile(null);
          setError(err instanceof PrepareError ? err.message : 'That file could not be read');
        })
        .finally(() => {
          if (token === readToken.current) setReading(false);
        });
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (reading) return;
    if (!file && context.trim() === '') {
      setError('A file or context is required');
      return;
    }
    const ocrBox = document.getElementById('bid-ocr') as HTMLTextAreaElement | null;
    const contextBox = document.getElementById('bid-context') as HTMLTextAreaElement | null;
    const ocrValue = ocrBox?.value.trim() ?? '';
    const contextValue = (contextBox?.value ?? context).trim();
    if (ocrBox && ocrValue === '') {
      setError('That file needs text');
      return;
    }
    const body = new FormData();
    body.set('title', title);
    body.set('company', company);
    if (contextValue !== '') body.set('context', contextValue);
    if (file) body.set('file', file);
    if (ocrBox) {
      body.set('ocrText', ocrValue);
      body.set('ocrConfidence', String(Math.round(review?.confidence ?? 80)));
      body.set(
        'ocrPages',
        JSON.stringify(
          (review?.pages?.length ? review.pages : [{ page: 1, confidence: 80 }]).map((page) => ({
            page: page.page,
            confidence: Math.round(page.confidence),
          })),
        ),
      );
      body.set('ocrCorrected', '1');
      if (review?.language) body.set('ocrLanguage', review.language);
      if (review?.script) body.set('ocrScript', review.script);
    }
    setError('');
    create.mutate(body, {
      onSuccess: (draft) => {
        void navigate(`/bids/${draft.bid.id}`);
      },
      onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not save'),
    });
  };

  return (
    <>
      <PageHeader title="New bid" />
      <form data-testid="bid-form" className="grid min-w-0 max-w-3xl gap-4" onSubmit={onSubmit}>
        <div className="min-w-0">
          <Label htmlFor="bid-title">Title</Label>
          <Input
            id="bid-title"
            name="title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="min-w-0">
          <Label htmlFor="bid-company">Company</Label>
          <select
            id="bid-company"
            name="company"
            className="h-12 w-full min-w-0 rounded-xl border border-input bg-card px-4 text-base"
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
          data-testid="bid-drop"
          className="grid min-h-28 min-w-0 cursor-pointer place-items-center rounded-xl border border-dashed border-input bg-card px-4 py-6 text-center"
        >
          <input id="bid-file" {...drop.getInputProps()} />
          <p className="break-all">{file ? file.name : 'Drop a file'}</p>
        </div>
        {review ? (
          <div className="min-w-0">
            <Label htmlFor="bid-ocr">Text</Label>
            <textarea
              id="bid-ocr"
              name="ocrText"
              className={areaClass}
              value={review.text}
              onChange={(event) => setReview({ ...review, text: event.target.value })}
            />
          </div>
        ) : null}
        <div className="min-w-0">
          <Label htmlFor="bid-context">Context</Label>
          <textarea
            id="bid-context"
            name="context"
            className={areaClass}
            value={context}
            onChange={(event) => setContext(event.target.value)}
          />
        </div>
        {error ? <p className="text-danger">{error}</p> : null}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" loading={create.isPending} disabled={reading}>
            Create bid
          </Button>
          <Button asChild variant="secondary">
            <Link to="/bids">Bid Pipeline</Link>
          </Button>
        </div>
      </form>
    </>
  );
}
