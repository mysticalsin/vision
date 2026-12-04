import { applyTransition, clipFilename, locatorName, type TransitionLog } from '@vision/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { knowledgeResource, lowPageSentence, type KnowledgeUploadFields } from '@/lib/knowledge';
import {
  isPdfFile,
  prepareKnowledgeFile,
  PrepareError,
  recogniseDocument,
  type PreparedFile,
  type ReviewedText,
} from '@/lib/knowledge-ocr';
import {
  initialKnowledgeUpload,
  knowledgeUploadView,
  lowConfidencePages,
  transitionKnowledgeUpload,
  type KnowledgeReview,
  type KnowledgeUploadEffect,
  type KnowledgeUploadEvent,
  type KnowledgeUploadState,
} from '@/lib/knowledge-upload-machine';

const areaClass =
  'min-h-28 w-full min-w-0 max-w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

const knowledgeUploadLog: TransitionLog = (event, data) => {
  console.warn(event, data);
};

interface Job {
  id: string;
  file: File;
  state: KnowledgeUploadState;
  /** Bumped when the reducer emits abort, so a late result is ignored. */
  generation: number;
}

function messageOf(err: unknown): string {
  if (err instanceof ApiError || err instanceof PrepareError) return err.message;
  return 'Could not upload';
}

function reviewFromReading(prepared: ReviewedText): KnowledgeReview {
  return {
    source: 'reading',
    editable: true,
    text: prepared.text,
    recognized: prepared.text,
    confidence: prepared.confidence,
    pages: prepared.pages,
    script: prepared.script,
    language: prepared.language,
  };
}

function reviewFromFile(text: string | null): KnowledgeReview {
  return {
    source: 'file',
    editable: text != null && text.trim() !== '',
    text: text ?? '',
    recognized: text ?? '',
    confidence: 0,
    pages: [],
    script: null,
    language: null,
  };
}

function textRequired(review: KnowledgeReview): boolean {
  return review.source === 'reading' || review.editable;
}

/** The paste is stored under the title. An empty title has no name, so it is not stored. */
function filenameFromTitle(title: string): string | null {
  const stem = title.trim().replace(/[\\/]/g, ' ').replace(/\s+/g, ' ').trim();
  if (stem === '') return null;
  const clipped = clipFilename(locatorName(stem), 180);
  return clipped.toLowerCase().endsWith('.txt') ? clipped : `${clipped}.txt`;
}

/** One drop zone, a file picker, and a paste box. Each file waits for Save. */
export function KnowledgeUpload({ fields }: { fields: KnowledgeUploadFields }) {
  const client = useQueryClient();
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const jobsRef = useRef<Job[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const composerRef = useRef<KnowledgeUploadState>(initialKnowledgeUpload());
  const [paste, setPaste] = useState('');
  const [nameAlert, setNameAlert] = useState('');
  const nameAlertRef = useRef<HTMLParagraphElement>(null);

  const settleComposer = (event: KnowledgeUploadEvent) => {
    const applied = applyTransition(
      composerRef.current,
      transitionKnowledgeUpload(composerRef.current, event),
      knowledgeUploadLog,
    );
    composerRef.current = applied.state;
  };

  const commit = (id: string, event: KnowledgeUploadEvent): readonly KnowledgeUploadEffect[] => {
    const current = jobsRef.current;
    const index = current.findIndex((job) => job.id === id);
    const job = index >= 0 ? current[index] : undefined;
    if (!job) return [];
    const applied = applyTransition(
      job.state,
      transitionKnowledgeUpload(job.state, event),
      knowledgeUploadLog,
    );
    const generation = applied.effects.includes('abort') ? job.generation + 1 : job.generation;
    const copy = current.slice();
    copy[index] = { ...job, state: applied.state, generation };
    jobsRef.current = copy;
    setJobs(copy);
    return applied.effects;
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const live = (id: string, generation: number) =>
    jobsRef.current.find((job) => job.id === id)?.generation === generation;

  const send = async (id: string, generation: number) => {
    const job = jobsRef.current.find((item) => item.id === id);
    if (!job || job.generation !== generation || job.state.status !== 'saving') return;
    const review = job.state.review;
    const draft = review?.text.trim() ?? '';
    if (review && textRequired(review) && draft === '') return;
    const extra =
      review && draft !== ''
        ? review.source === 'reading'
          ? {
              ocrText: draft,
              ocrConfidence: String(review.confidence),
              ocrPages: JSON.stringify(review.pages),
              ocrCorrected: draft === review.recognized.trim() ? '0' : '1',
              ocrLanguage: review.language ?? '',
              ocrScript: review.script ?? '',
            }
          : { ocrText: draft }
        : {};
    try {
      const result = await knowledgeResource.create(job.file, { ...fieldsRef.current, ...extra });
      if (!live(id, generation)) return;
      commit(id, { type: 'uploaded', created: result.created });
      await client.invalidateQueries({ queryKey: ['knowledge'] });
    } catch (err) {
      if (!live(id, generation)) return;
      const fileBackedEmpty = review?.source === 'file' && review.text.trim() === '';
      if (
        err instanceof ApiError &&
        err.message === 'That file needs text' &&
        isPdfFile(job.file) &&
        (review === null || fileBackedEmpty)
      ) {
        const effects = commit(id, { type: 'needsText' });
        if (!effects.includes('recognise')) return;
        try {
          const recognised = await recogniseDocument(job.file, (ratio) => {
            if (!live(id, generation)) return;
            commit(id, { type: 'progress', ratio });
          });
          if (!live(id, generation)) return;
          commit(id, { type: 'recognised', review: reviewFromReading(recognised) });
        } catch (ocrErr) {
          if (!live(id, generation)) return;
          commit(id, { type: 'fail', message: messageOf(ocrErr) });
        }
        return;
      }
      commit(id, { type: 'fail', message: messageOf(err) });
    }
  };

  const run = async (id: string, generation: number) => {
    const job = jobsRef.current.find((item) => item.id === id);
    if (!job || job.generation !== generation) return;
    try {
      if (isPdfFile(job.file)) commit(id, { type: 'extract' });
      const prepared: PreparedFile = await prepareKnowledgeFile(job.file, (ratio) => {
        if (!live(id, generation)) return;
        commit(id, { type: 'progress', ratio });
      });
      if (!live(id, generation)) return;
      if (prepared.kind === 'review') {
        commit(id, { type: 'recognised', review: reviewFromReading(prepared) });
        return;
      }
      commit(id, { type: 'direct', review: reviewFromFile(prepared.text) });
    } catch (err) {
      if (!live(id, generation)) return;
      commit(id, { type: 'fail', message: messageOf(err) });
    }
  };

  const nameOf = (file: File): string | null => {
    if (file.name.trim() === '') return null;
    return locatorName(file.name);
  };

  const enqueue = (files: File[]) => {
    setNameAlert(files.some((file) => file.name.trim() === '') ? 'That file needs a name.' : '');
    const ready = files.flatMap((file) => {
      const name = nameOf(file);
      if (name === null) return [];
      const named = file.name === name ? file : new File([file], name, { type: file.type });
      return [{ file: named, name }];
    });
    const incoming = ready[0];
    const reviewing = jobsRef.current.find((job) => job.state.status === 'review');
    if (reviewing && incoming) {
      const name = incoming.name;
      const applied = applyTransition(
        initialKnowledgeUpload(),
        transitionKnowledgeUpload(initialKnowledgeUpload(), { type: 'accept', name }),
        knowledgeUploadLog,
      );
      const generation = reviewing.generation + 1;
      const copy = jobsRef.current.map((job) =>
        job.id === reviewing.id
          ? { ...job, file: incoming.file, state: applied.state, generation }
          : job,
      );
      jobsRef.current = copy;
      setJobs(copy);
      void run(reviewing.id, generation);
      return;
    }
    const next = ready.map(({ file, name }) => {
      const applied = applyTransition(
        initialKnowledgeUpload(),
        transitionKnowledgeUpload(initialKnowledgeUpload(), { type: 'accept', name }),
        knowledgeUploadLog,
      );
      return {
        id: crypto.randomUUID(),
        file,
        state: applied.state,
        generation: 0,
      };
    });
    jobsRef.current = [...jobsRef.current, ...next];
    setJobs(jobsRef.current);
    for (const job of next) void run(job.id, job.generation);
  };

  useEffect(() => {
    if (nameAlert !== '') nameAlertRef.current?.focus();
  }, [nameAlert]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const active = [...jobsRef.current]
        .reverse()
        .find((job) => knowledgeUploadView(job.state).canCancel);
      if (!active) return;
      event.preventDefault();
      commitRef.current(active.id, { type: 'cancel' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: (accepted) => {
      settleComposer({ type: 'cancelChoose' });
      enqueue(accepted);
    },
    onDragEnter: () => settleComposer({ type: 'choose' }),
    onDragLeave: () => settleComposer({ type: 'cancelChoose' }),
    onFileDialogOpen: () => settleComposer({ type: 'choose' }),
    onFileDialogCancel: () => settleComposer({ type: 'cancelChoose' }),
    multiple: true,
  });
  const inputProps = getInputProps();
  const confidentialityMissing = fields.confidentiality.trim() === '';

  const save = (id: string) => {
    const effects = commit(id, {
      type: 'save',
      confidentiality: fieldsRef.current.confidentiality,
    });
    const current = jobsRef.current.find((item) => item.id === id);
    if (effects.includes('upload') && current) void send(current.id, current.generation);
  };

  const retry = (id: string) => {
    const job = jobsRef.current.find((item) => item.id === id);
    if (!job) return;
    if (job.state.status === 'review') {
      save(id);
      return;
    }
    const effects = commit(id, { type: 'retry' });
    const current = jobsRef.current.find((item) => item.id === id);
    if (effects.includes('prepare') && current) void run(current.id, current.generation);
  };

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
      {nameAlert !== '' ? (
        <p
          ref={nameAlertRef}
          tabIndex={-1}
          role="alert"
          className="text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {nameAlert}
        </p>
      ) : null}

      <form
        className="grid min-w-0 gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const text = paste.trim();
          const name = filenameFromTitle(fields.title);
          if (text === '' || name === null) return;
          const file = new File([paste], name, { type: 'text/plain' });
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
          <Button
            type="submit"
            disabled={paste.trim() === '' || filenameFromTitle(fields.title) === null}
          >
            Add
          </Button>
        </div>
      </form>

      {jobs.length > 0 ? (
        <ul className="grid min-w-0 gap-3">
          {jobs.map((job) => (
            <UploadJob
              key={job.id}
              job={job}
              confidentialityMissing={confidentialityMissing}
              onEdit={(text) => commit(job.id, { type: 'edit', text })}
              onSave={() => save(job.id)}
              onCancel={() => commit(job.id, { type: 'cancel' })}
              onRetry={() => retry(job.id)}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function UploadJob({
  job,
  confidentialityMissing,
  onEdit,
  onSave,
  onCancel,
  onRetry,
}: {
  job: Job;
  confidentialityMissing: boolean;
  onEdit: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const view = knowledgeUploadView(job.state);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const phase = job.state.status;
  const error = view.error;
  const showText =
    view.review !== null && (view.review.source === 'reading' || view.review.editable);

  useEffect(() => {
    if (phase === 'review' && error === '' && textRef.current) {
      textRef.current.focus();
      return;
    }
    if (
      phase === 'sniffing' ||
      phase === 'extracting' ||
      phase === 'saved' ||
      phase === 'cancelled' ||
      error !== ''
    ) {
      statusRef.current?.focus();
    }
  }, [phase, error]);

  const low = view.review ? lowConfidencePages(view.review.pages) : [];

  return (
    <li className="min-w-0 rounded-3xl border border-border bg-card p-4">
      <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
        <p
          className="min-w-0 truncate focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          tabIndex={0}
          title={view.name}
          aria-label={view.name}
        >
          {view.name}
        </p>
        <p
          ref={statusRef}
          tabIndex={-1}
          role={view.error ? 'alert' : 'status'}
          aria-live={view.error ? undefined : 'polite'}
          className={
            view.error
              ? 'shrink-0 text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
              : 'shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
          }
        >
          {view.error || view.label}
        </p>
      </div>
      <progress
        className="mt-3 block h-2 w-full accent-primary"
        max={100}
        value={view.progress}
        aria-label={view.name}
        aria-live="polite"
      />
      {view.guidance ? <p className="mt-2">{view.guidance}</p> : null}
      {view.review ? (
        <div className="mt-4 grid min-w-0 gap-3">
          {showText ? (
            <div className="min-w-0">
              <Label htmlFor={`knowledge-text-${job.id}`}>Text</Label>
              <textarea
                ref={textRef}
                id={`knowledge-text-${job.id}`}
                className={areaClass}
                value={view.review.text}
                onChange={(event) => onEdit(event.target.value)}
              />
            </div>
          ) : (
            <p>Press Save to store this file.</p>
          )}
          {view.review.source === 'reading' ? (
            <>
              <p>Confidence {view.review.confidence}</p>
              {view.review.language === null ? <p>Language not detected</p> : null}
              {view.review.script ? <p>{view.review.script}</p> : null}
              {low.length > 0 ? <p>{lowPageSentence(low)}</p> : null}
            </>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={onSave}
              disabled={view.saveDisabled || confidentialityMissing}
            >
              Save
            </Button>
            {view.canCancel ? (
              <Button type="button" variant="secondary" onClick={onCancel}>
                Cancel
              </Button>
            ) : null}
            {view.canRetry ? (
              <Button type="button" variant="secondary" onClick={onRetry}>
                Retry
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {view.canCancel ? (
            <Button type="button" variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
          {view.canRetry ? (
            <Button type="button" variant="secondary" onClick={onRetry}>
              Retry
            </Button>
          ) : null}
        </div>
      )}
    </li>
  );
}
