import { LOW_OCR_CONFIDENCE, titleFromFilename } from '@vision/core';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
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
import { knowledgeResource, lowPageSentence, type KnowledgeUploadFields } from '@/lib/knowledge';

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
  file: File;
  progress: number;
  status: string;
  error: string;
  review: ReviewState | null;
  /** Prepared, and not stored until Save. */
  hold: boolean;
}

function messageOf(err: unknown): string {
  if (err instanceof ApiError || err instanceof PrepareError) return err.message;
  return 'Could not upload';
}

const DIRECT_EXTENSIONS = new Set([
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'txt',
  'md',
  'png',
  'jpg',
  'jpeg',
]);

/** Shown before Save. These files cannot be stored, so the card says so immediately. */
function refusal(file: File): string | null {
  if (file.size === 0) return 'That file is empty';
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!DIRECT_EXTENSIONS.has(ext)) return 'That file type is not supported';
  return null;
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

  const patch = (id: string, partial: Partial<Job>) => {
    setJobs((current) => current.map((job) => (job.id === id ? { ...job, ...partial } : job)));
  };

  const dismiss = (id: string) => {
    setJobs((current) => current.filter((job) => job.id !== id));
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
      const current = fieldsRef.current;
      if (current.confidentiality.trim() === '') {
        patch(job.id, { error: 'Confidentiality is required' });
        return;
      }
      const result = await knowledgeResource.create(job.file, {
        ...current,
        ...extra,
        title: current.title.trim() === '' ? titleFromFilename(job.file.name) : current.title,
      });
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
        isPdfFile(job.file)
      ) {
        try {
          const recognised = await recogniseDocument(job.file, (ratio) => {
            patch(job.id, { status: 'Recognising', progress: Math.round(ratio * 80), error: '' });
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
    const refused = refusal(job.file);
    if (refused) {
      patch(job.id, { status: refused, error: refused });
      return;
    }
    try {
      const prepared = await prepareKnowledgeFile(job.file, (ratio) => {
        patch(job.id, { status: 'Recognising', progress: Math.round(ratio * 80) });
      });
      if (prepared.kind === 'review') {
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
            const confidentialityChosen = fields.confidentiality.trim() !== '';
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
                        }}
                      />
                    </div>
                    <p>Confidence {job.review.confidence}</p>
                    {job.review.language === null ? <p>Language not detected</p> : null}
                    {job.review.script ? <p>{job.review.script}</p> : null}
                    {low.length > 0 ? <p>{lowPageSentence(low)}</p> : null}
                    <div className="flex flex-wrap gap-3">
                      <Button
                        type="button"
                        onClick={() => void send(job, job.review)}
                        disabled={job.status === 'Uploading' || !confidentialityChosen}
                      >
                        Save
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => dismiss(job.id)}
                        disabled={job.status === 'Uploading'}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : job.hold ? (
                  <div className="mt-4 flex flex-wrap gap-3">
                    <Button
                      type="button"
                      onClick={() => void send(job, null)}
                      disabled={job.status === 'Uploading' || !confidentialityChosen}
                    >
                      Save
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => dismiss(job.id)}
                      disabled={job.status === 'Uploading'}
                    >
                      Cancel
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
