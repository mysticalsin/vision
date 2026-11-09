import { FileText } from 'lucide-react';
import { BriefForm } from '@/components/brief/BriefForm';
import { ApiError } from '@/lib/api';
import { isBriefConflict, useEditViewerBrief, useViewerBrief } from '@/lib/brief';
import { formatLongDate } from '@/lib/format';

function errorText(err: unknown): string {
  if (err instanceof ApiError && (isBriefConflict(err) || err.code === 'rate_limited' || err.status === 400)) {
    return err.message;
  }
  return 'Your changes were not saved. Try again.';
}

/**
 * The champion brief the sender shared with this link: a one-page case for the viewer's own colleagues. Viewers of
 * the link can edit it until the sender releases it; the sender decides when it is used outside the room.
 */
export function BriefPanel({ token }: { token: string }) {
  const query = useViewerBrief(token);
  const edit = useEditViewerBrief(token);
  const brief = query.data;
  if (!brief) return null;
  const released = brief.status === 'released';

  return (
    <section
      aria-labelledby="brief-title"
      className="grid gap-4 rounded-3xl border border-white/10 bg-white/5 p-5 backdrop-blur"
    >
      <div className="flex flex-wrap items-center gap-2">
        <FileText aria-hidden="true" className="size-5 text-yellow" />
        <h2 id="brief-title" className="text-lg font-medium text-white">
          Champion brief
        </h2>
        {brief.label ? (
          <span className="rounded-full border border-yellow/50 px-3 py-1 text-xs font-medium text-yellow">
            {brief.label}
          </span>
        ) : null}
      </div>
      <p className="text-sm text-white/80">
        {released
          ? `Released by the sender${brief.releasedAt ? ` on ${formatLongDate(brief.releasedAt)}` : ''}. It no longer changes.`
          : 'A draft for your colleagues. Correct anything, especially the figures: only you know them. Everyone you share this link with sees the same brief.'}
      </p>
      {released ? (
        <pre className="whitespace-pre-wrap break-words rounded-2xl bg-black/20 p-4 font-sans text-sm text-white/90">
          {brief.text}
        </pre>
      ) : (
        <BriefForm
          key={brief.revision}
          brief={brief}
          tone="room"
          saving={edit.isPending}
          saveLabel="Save changes"
          onSave={(content) => edit.mutate({ ...content, revision: brief.revision })}
        />
      )}
      <p role="status" aria-live="polite" className="text-sm text-white/80">
        {edit.isSuccess && !released ? 'Saved. The sender sees your changes.' : ''}
      </p>
      {edit.isError ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(edit.error)}
        </p>
      ) : null}
    </section>
  );
}
