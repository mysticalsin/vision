import { GLM_WEIGHT_MB, pageNeedsReview } from '@vision/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import {
  GLM_WEIGHT_BYTES,
  readKnowledgeFile,
  removeWeights,
  rereadKnowledgeFile,
  weightsStored,
  type ReadPage,
} from '@/lib/glm/read';
import { isPdfFile, PrepareError } from '@/lib/knowledge-ocr';
import { knowledgeResource, lowPageSentence, type KnowledgeUploadFields } from '@/lib/knowledge';

const areaClass =
  'min-h-28 w-full min-w-0 max-w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

interface ReviewState {
  text: string;
  recognized: string;
  confidence: number | null;
  pages: ReadPage[];
  script: string | null;
  language: string | null;
}

interface Job {
  id: string;
  name: string;
  file: File;
  progress: number;
  status: string;
  error: string;
  review: ReviewState | null;
  abort: AbortController;
}

function messageOf(err: unknown): string {
  if (err instanceof ApiError || err instanceof PrepareError) return err.message;
  return 'Could not upload';
}

function lowPages(review: ReviewState): number[] {
  return review.pages.filter((page) => pageNeedsReview(page)).map((page) => page.page);
}

function engineLine(pages: readonly ReadPage[]): string {
  const name = (engine: ReadPage['engine']) => (engine === 'glm' ? 'GLM' : 'Tesseract');
  const names = pages.map((page) => name(page.engine));
  if (names.every((value) => value === names[0])) return names[0] ?? 'Tesseract';
  return pages.map((page) => `${page.page} ${name(page.engine)}`).join(' ');
}

function reviewFrom(read: {
  text: string;
  confidence: number | null;
  pages: Array<
    ReadPage | { page: number; confidence?: number; script: string | null; language: string | null }
  >;
  script: string | null;
  language: string | null;
}): ReviewState {
  return {
    text: read.text,
    recognized: read.text,
    confidence: read.confidence,
    pages: read.pages.map((page) => ({
      page: page.page,
      ...('confidence' in page && page.confidence !== undefined
        ? { confidence: page.confidence }
        : {}),
      script: page.script,
      language: page.language,
      engine: 'engine' in page && page.engine ? page.engine : 'tesseract',
    })),
    script: read.script,
    language: read.language,
  };
}

/** One drop zone, a file picker, and a paste box. Each file shows its own progress. */
export function KnowledgeUpload({ fields }: { fields: KnowledgeUploadFields }) {
  const client = useQueryClient();
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const [jobs, setJobs] = useState<Job[]>([]);
  const [paste, setPaste] = useState('');
  const [stored, setStored] = useState(false);
  const [consent, setConsent] = useState<{ resolve: (allowed: boolean) => void } | null>(null);
  const consentRef = useRef(consent);
  consentRef.current = consent;

  useEffect(() => {
    void weightsStored().then(setStored);
  }, []);

  const requestConsent = (bytes: number) =>
    new Promise<boolean>((resolve) => {
      if (bytes !== GLM_WEIGHT_BYTES) {
        resolve(false);
        return;
      }
      setConsent({
        resolve: (allowed) => {
          setConsent(null);
          if (allowed) setStored(true);
          resolve(allowed);
        },
      });
    });

  const patch = (id: string, partial: Partial<Job>) => {
    setJobs((current) => current.map((job) => (job.id === id ? { ...job, ...partial } : job)));
  };

  const send = async (job: Job, review: ReviewState | null) => {
    const draft = review?.text.trim() ?? '';
    if (review && draft === '') {
      patch(job.id, { error: 'That file needs text' });
      return;
    }
    patch(job.id, { status: 'Uploading', progress: 90, error: '' });
    const extra = review
      ? {
          ocrText: draft,
          ...(review.confidence === null ? {} : { ocrConfidence: String(review.confidence) }),
          ocrPages: JSON.stringify(review.pages),
          ocrCorrected: draft === review.recognized.trim() ? '0' : '1',
          ocrLanguage: review.language ?? '',
          ocrScript: review.script ?? '',
        }
      : {};
    try {
      const result = await knowledgeResource.create(job.file, { ...fieldsRef.current, ...extra });
      patch(job.id, {
        status: result.created ? 'Uploaded' : 'That file is already here',
        progress: 100,
        error: '',
        review: null,
      });
      await client.invalidateQueries({ queryKey: ['knowledge'] });
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.message === 'That file needs text' &&
        review === null &&
        isPdfFile(job.file)
      ) {
        try {
          const recognised = await rereadKnowledgeFile(job.file, {
            signal: job.abort.signal,
            requestConsent,
            onPage: (page, total) => patch(job.id, { status: `${page}/${total}` }),
            onProgress: (ratio) =>
              patch(job.id, { status: 'Recognising', progress: Math.round(ratio * 80), error: '' }),
          });
          patch(job.id, {
            status: 'Review',
            progress: 80,
            error: '',
            review: reviewFrom(recognised),
          });
          return;
        } catch (ocrErr) {
          patch(job.id, { status: 'Review', error: messageOf(ocrErr) });
          return;
        }
      }
      patch(job.id, { status: messageOf(err), error: messageOf(err) });
    }
  };

  const run = async (job: Job) => {
    try {
      const prepared = await readKnowledgeFile(job.file, {
        signal: job.abort.signal,
        requestConsent,
        onPage: (page, total) => patch(job.id, { status: `${page}/${total}` }),
        onProgress: (ratio) =>
          patch(job.id, { status: 'Recognising', progress: Math.round(ratio * 80) }),
      });
      if (prepared.kind === 'review') {
        patch(job.id, { status: 'Review', progress: 80, review: reviewFrom(prepared) });
        return;
      }
      await send(job, null);
    } catch (err) {
      patch(job.id, { status: messageOf(err), error: messageOf(err) });
    }
  };

  const enqueue = (files: File[]) => {
    const next = files.map((file) => ({
      id: crypto.randomUUID(),
      name: file.name || 'pasted.txt',
      file,
      progress: 0,
      status: 'Reading',
      error: '',
      review: null,
      abort: new AbortController(),
    }));
    setJobs((current) => [...current, ...next]);
    for (const job of next) void run(job);
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: enqueue,
    multiple: true,
  });
  const inputProps = getInputProps();

  return (
    <div className="grid min-w-0 gap-4">
      {stored ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              void removeWeights().then(() => setStored(false));
            }}
          >
            Remove
          </Button>
        </div>
      ) : null}
      <Dialog
        open={consent !== null}
        onOpenChange={(open) => {
          if (!open) consentRef.current?.resolve(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{GLM_WEIGHT_MB} MB</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => consent?.resolve(false)}>
              Not now
            </Button>
            <Button type="button" onClick={() => consent?.resolve(true)}>
              Allow
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <div
        {...getRootProps({
          tabIndex: -1,
          'data-testid': 'knowledge-drop',
          className: isDragActive
            ? 'relative flex min-h-28 min-w-0 items-center justify-center overflow-hidden rounded-3xl border-2 border-dashed border-primary bg-accent px-4 py-6 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring'
            : 'relative flex min-h-28 min-w-0 items-center justify-center overflow-hidden rounded-3xl border-2 border-dashed border-input bg-card px-4 py-6 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring',
        })}
        style={{ minHeight: '7rem' }}
      >
        <input
          {...inputProps}
          id="knowledge-file"
          aria-label="Upload"
          tabIndex={0}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            maxWidth: '100%',
            height: '7rem',
            opacity: 0,
            cursor: 'pointer',
          }}
        />
        <span className="pointer-events-none text-base font-medium" aria-hidden="true">
          Upload
        </span>
      </div>

      <form
        className="grid min-w-0 gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const text = paste.trim();
          if (text === '') return;
          const file = new File([paste], 'pasted.txt', { type: 'text/plain' });
          setPaste('');
          enqueue([file]);
        }}
      >
        <div className="min-w-0">
          <Label htmlFor="knowledge-paste">Paste</Label>
          <textarea
            id="knowledge-paste"
            className={areaClass}
            value={paste}
            onChange={(event) => setPaste(event.target.value)}
          />
        </div>
        <div>
          <Button type="submit" disabled={paste.trim() === ''}>
            Add
          </Button>
        </div>
      </form>

      {jobs.length > 0 ? (
        <ul className="grid min-w-0 gap-3">
          {jobs.map((job) => {
            const low = job.review ? lowPages(job.review) : [];
            return (
              <li key={job.id} className="min-w-0 rounded-3xl border border-border bg-card p-4">
                <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                  <p className="min-w-0 break-all">{job.name}</p>
                  <p className={job.error ? 'shrink-0 text-danger' : 'shrink-0'}>
                    {job.error || job.status}
                  </p>
                </div>
                <progress
                  className="mt-3 block h-2 w-full accent-primary"
                  max={100}
                  value={job.progress}
                  aria-label={job.name}
                />
                {job.status === 'Recognising' || job.status.includes('/') ? (
                  <div className="mt-3">
                    <Button type="button" variant="ghost" onClick={() => job.abort.abort()}>
                      Cancel
                    </Button>
                  </div>
                ) : null}
                {job.review ? (
                  <div className="mt-4 grid min-w-0 gap-3">
                    <div className="min-w-0">
                      <Label htmlFor={`knowledge-text-${job.id}`}>Text</Label>
                      <textarea
                        id={`knowledge-text-${job.id}`}
                        className={areaClass}
                        value={job.review.text}
                        onChange={(event) => {
                          const text = event.target.value;
                          patch(job.id, {
                            review: job.review ? { ...job.review, text } : job.review,
                          });
                        }}
                      />
                    </div>
                    <p>{engineLine(job.review.pages)}</p>
                    {job.review.confidence !== null ? (
                      <p>Confidence {job.review.confidence}</p>
                    ) : null}
                    {job.review.language === null ? <p>Language not detected</p> : null}
                    {job.review.script ? <p>{job.review.script}</p> : null}
                    {low.length > 0 ? <p>{lowPageSentence(low)}</p> : null}
                    <div>
                      <Button
                        type="button"
                        onClick={() => void send(job, job.review)}
                        disabled={job.status === 'Uploading'}
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
