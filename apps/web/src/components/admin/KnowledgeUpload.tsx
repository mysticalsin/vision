import { LOW_OCR_CONFIDENCE } from '@vision/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import {
  isPdfFile,
  prepareKnowledgeFile,
  PrepareError,
  recogniseDocument,
  type ReviewedText,
} from '@/lib/knowledge-ocr';
import {
  knowledgeResource,
  lowPageSentence,
  type KnowledgeDraft,
  type KnowledgeUploadFields,
} from '@/lib/knowledge';

const areaClass =
  'min-h-28 w-full min-w-0 max-w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

interface ReviewState {
  text: string;
  recognized: string;
  confidence: number;
  pages: ReviewedText['pages'];
  script: string | null;
  language: string | null;
}

interface Job {
  id: string;
  name: string;
  file: File | null;
  progress: number;
  status: string;
  error: string;
  review: ReviewState | null;
  draftId: string | null;
  /** The file is on the card. The item is not stored until Save. */
  hold: boolean;
}

function reviewFromDraft(draft: KnowledgeDraft): ReviewState {
  return {
    text: draft.text,
    recognized: draft.recognized,
    confidence: draft.confidence,
    pages: draft.pages.map((page) => ({
      page: page.page,
      confidence: page.confidence,
      script: page.script ?? null,
      language: page.language ?? null,
    })),
    script: draft.script,
    language: draft.language,
  };
}

function messageOf(err: unknown): string {
  if (err instanceof ApiError || err instanceof PrepareError) return err.message;
  return 'Could not upload';
}

function lowPages(review: ReviewState): number[] {
  return review.pages
    .filter((page) => page.confidence < LOW_OCR_CONFIDENCE)
    .map((page) => page.page);
}

/** One drop zone, a file picker, and a paste box. Each file shows its own progress. */
export function KnowledgeUpload({
  fields,
  onFile,
}: {
  fields: KnowledgeUploadFields;
  onFile?: (file: File) => void;
}) {
  const client = useQueryClient();
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const [jobs, setJobs] = useState<Job[]>([]);
  const [paste, setPaste] = useState('');
  const pendingDrafts = useRef(new Map<string, Promise<string | null>>());
  const draftTimers = useRef(new Map<string, number>());

  useEffect(() => {
    let cancel = false;
    knowledgeResource
      .listDrafts()
      .then((drafts) => {
        if (cancel) return;
        setJobs((current) => {
          const known = new Set(current.map((job) => job.draftId));
          const restored = drafts
            .filter((draft) => !known.has(draft.id))
            .map((draft) => ({
              id: draft.id,
              name: draft.filename,
              file: null,
              progress: 80,
              status: 'Review',
              error: '',
              review: reviewFromDraft(draft),
              draftId: draft.id,
              hold: true,
            }));
          return [...restored, ...current];
        });
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    const unsaved = jobs.some((job) => job.review && !job.draftId);
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [jobs]);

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
          ocrConfidence: String(review.confidence),
          ocrPages: JSON.stringify(review.pages),
          ocrCorrected: draft === review.recognized.trim() ? '0' : '1',
          ocrLanguage: review.language ?? '',
          ocrScript: review.script ?? '',
        }
      : {};
    try {
      let draftId = job.draftId;
      if (review && !draftId) draftId = (await pendingDrafts.current.get(job.id)) ?? null;
      const fields = { ...fieldsRef.current, ...extra };
      const result = draftId
        ? await knowledgeResource.saveDraft(draftId, fields)
        : job.file
          ? await knowledgeResource.create(job.file, fields)
          : null;
      if (!result) {
        patch(job.id, { error: 'Could not upload' });
        return;
      }
      patch(job.id, {
        status: result.created ? 'Uploaded' : 'That file is already here',
        progress: 100,
        error: '',
        review: null,
        hold: false,
      });
      await client.invalidateQueries({ queryKey: ['knowledge'] });
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.message === 'That file needs text' &&
        review === null &&
        job.file !== null &&
        isPdfFile(job.file)
      ) {
        try {
          const recognised = await recogniseDocument(job.file, (ratio, detail) => {
            patch(job.id, {
              status: detail && detail !== '' ? detail : 'Recognising',
              progress: Math.round(ratio * 80),
              error: '',
            });
          });
          patch(job.id, {
            status: 'Review',
            progress: 80,
            error: '',
            review: {
              text: recognised.text,
              recognized: recognised.text,
              confidence: recognised.confidence,
              pages: recognised.pages,
              script: recognised.script,
              language: recognised.language,
            },
          });
          remember(job, {
            text: recognised.text,
            recognized: recognised.text,
            confidence: recognised.confidence,
            pages: recognised.pages,
            script: recognised.script,
            language: recognised.language,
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

  const remember = (job: Job, review: ReviewState) => {
    if (!job.file) return;
    const task = knowledgeResource.createDraft(job.file, review).then(
      (draft) => {
        patch(job.id, { draftId: draft.id });
        return draft.id;
      },
      () => null,
    );
    pendingDrafts.current.set(job.id, task);
  };

  const keepText = (draftId: string, text: string) => {
    const pending = draftTimers.current.get(draftId);
    if (pending !== undefined) window.clearTimeout(pending);
    draftTimers.current.set(
      draftId,
      window.setTimeout(() => {
        draftTimers.current.delete(draftId);
        void knowledgeResource.updateDraft(draftId, text).catch(() => undefined);
      }, 400),
    );
  };

  const run = async (job: Job) => {
    if (!job.file) return;
    try {
      const prepared = await prepareKnowledgeFile(job.file, (ratio, detail) => {
        patch(job.id, {
          status: detail && detail !== '' ? detail : 'Recognising',
          progress: Math.round(ratio * 80),
        });
      });
      if (prepared.kind === 'review') {
        if (prepared.text.trim() === '') {
          const message =
            prepared.language === null ? 'Language not detected' : 'That file could not be read';
          patch(job.id, { status: message, error: message, review: null });
          return;
        }
        patch(job.id, {
          status: 'Review',
          progress: 80,
          review: {
            text: prepared.text,
            recognized: prepared.text,
            confidence: prepared.confidence,
            pages: prepared.pages,
            script: prepared.script,
            language: prepared.language,
          },
        });
        remember(job, {
          text: prepared.text,
          recognized: prepared.text,
          confidence: prepared.confidence,
          pages: prepared.pages,
          script: prepared.script,
          language: prepared.language,
        });
        return;
      }
      patch(job.id, { status: 'Ready', progress: 100, hold: true });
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
      draftId: null,
      hold: false,
    }));
    setJobs((current) => [...current, ...next]);
    for (const file of files) onFile?.(file);
    for (const job of next) void run(job);
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: enqueue,
    multiple: true,
  });
  const inputProps = getInputProps();

  return (
    <div className="grid min-w-0 gap-4">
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
                          if (job.draftId) keepText(job.draftId, text);
                        }}
                        onBlur={(event) => {
                          if (!job.draftId) return;
                          const pending = draftTimers.current.get(job.draftId);
                          if (pending !== undefined) window.clearTimeout(pending);
                          draftTimers.current.delete(job.draftId);
                          void knowledgeResource
                            .updateDraft(job.draftId, event.target.value)
                            .catch(() => undefined);
                        }}
                      />
                    </div>
                    <p>Confidence {job.review.confidence}</p>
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
                ) : job.hold ? (
                  <div className="mt-4">
                    <Button
                      type="button"
                      onClick={() => void send(job, null)}
                      disabled={job.status === 'Uploading'}
                    >
                      Save
                    </Button>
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
