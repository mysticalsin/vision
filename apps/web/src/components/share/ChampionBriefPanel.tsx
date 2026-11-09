import { ClipboardCopy, FileText } from 'lucide-react';
import { useState } from 'react';
import { BriefForm } from '@/components/brief/BriefForm';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { When } from '@/components/share/When';
import {
  isBriefConflict,
  useBriefStatus,
  useSaveBrief,
  useShareBrief,
  type BriefView,
} from '@/lib/brief';

const STATUS_TEXT: Record<BriefView['status'], string> = {
  draft: 'Draft: only your team sees it',
  with_buyer: 'Shared with the viewers of this link: they can edit it',
  released: 'Released: fixed, nobody edits it any more',
};

const errorText = (err: unknown) =>
  isBriefConflict(err) && err instanceof Error
    ? err.message
    : 'The brief was not saved. Try again.';

function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  };
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="secondary" onClick={() => void copy()}>
          <ClipboardCopy aria-hidden="true" /> Copy brief
        </Button>
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {copied === 'yes' ? 'Brief copied.' : copied === 'no' ? 'Copy failed: select the text below.' : ''}
        </p>
      </div>
      <textarea
        readOnly
        aria-label="Champion brief text"
        value={text}
        rows={14}
        className="w-full rounded-xl border border-input bg-card px-4 py-3 font-mono text-sm"
        onFocus={(e) => e.currentTarget.select()}
      />
    </div>
  );
}

function BriefEditor({ shareId, brief, live }: { shareId: string; brief: BriefView; live: boolean }) {
  const save = useSaveBrief(shareId);
  const status = useBriefStatus(shareId);
  const [confirming, setConfirming] = useState(false);
  const released = brief.status === 'released';
  const who = brief.updatedBy.role === 'buyer' ? `the buyer (${brief.updatedBy.name ?? 'a viewer'})` : (brief.updatedBy.name ?? 'your team');

  return (
    <div className="grid gap-5 rounded-3xl border border-border bg-card p-5 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={released ? 'success' : brief.status === 'with_buyer' ? 'purple' : 'neutral'}>
          {STATUS_TEXT[brief.status]}
        </Badge>
        {brief.label ? <Badge tone="warning">{brief.label}</Badge> : null}
      </div>
      <p className="text-sm text-muted-foreground">
        {brief.template.title} (template v{brief.template.version}
        {brief.template.validated ? '' : ', not validated yet'}) · Last changed by {who},{' '}
        <When ms={brief.updatedAt} />
      </p>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Discovery prompts</summary>
        <ul className="mt-2 grid list-disc gap-1 pl-5 text-muted-foreground">
          {brief.template.prompts.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </details>
      <p className="text-sm">
        Proof:{' '}
        {brief.proof.length > 0
          ? brief.proof.map((p) => p.title).join(', ')
          : 'no story on this link has cleared sharing rights, so none is cited.'}
        {brief.illustrations > 0
          ? ` ${brief.illustrations} illustrative ${brief.illustrations === 1 ? 'story is' : 'stories are'} not cited as evidence.`
          : ''}
      </p>

      {released ? (
        <CopyText text={brief.text} />
      ) : (
        <BriefForm
          key={brief.revision}
          brief={brief}
          tone="portal"
          saving={save.isPending}
          saveLabel="Save brief"
          disabled={!live}
          onSave={(content) =>
            save.mutate({ ...content, templateId: brief.templateId, revision: brief.revision })
          }
        />
      )}
      {save.isError ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(save.error)}
        </p>
      ) : null}

      {!released && live ? (
        <div className="grid gap-3 border-t border-border pt-4">
          <div className="flex flex-wrap gap-3">
            {brief.status === 'draft' ? (
              <Button
                variant="secondary"
                loading={status.isPending && status.variables?.status === 'with_buyer'}
                onClick={() => status.mutate({ status: 'with_buyer', revision: brief.revision })}
              >
                Share with viewers
              </Button>
            ) : null}
            {confirming ? null : (
              <Button variant="secondary" onClick={() => setConfirming(true)}>
                Release brief
              </Button>
            )}
          </div>
          {confirming ? (
            <div role="group" aria-label="Release the brief" className="grid gap-3 rounded-2xl bg-muted p-4">
              <p className="text-sm">
                Releasing fixes the brief as it reads now, so you can copy it for use outside the
                screening. Nobody can edit it afterwards. Nothing is sent to anyone.
              </p>
              <div className="flex flex-wrap gap-3">
                <Button
                  loading={status.isPending && status.variables?.status === 'released'}
                  onClick={() =>
                    status.mutate(
                      { status: 'released', revision: brief.revision },
                      { onSettled: () => setConfirming(false) },
                    )
                  }
                >
                  Release now
                </Button>
                <Button variant="ghost" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Save your changes first: sharing and releasing use the last saved version.
          </p>
        </div>
      ) : null}
      {status.isError ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(status.error)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The champion brief of a screening: started from a problem template, shared with the link's viewers to edit, and
 * released by the seller for use outside the room. Figures stay blank until their assumptions are known.
 */
export function ChampionBriefPanel({ shareId, live }: { shareId: string; live: boolean }) {
  const query = useShareBrief(shareId);
  const save = useSaveBrief(shareId);

  if (query.isPending) return <Skeleton className="h-32 w-full rounded-3xl" />;
  if (query.isError) {
    return (
      <div role="alert" className="flex items-center gap-3 text-sm text-danger">
        Could not load the brief.
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  const { brief, templates } = query.data;
  if (brief) return <BriefEditor shareId={shareId} brief={brief} live={live} />;

  return (
    <div className="grid gap-4">
      <EmptyState
        icon={FileText}
        title="No champion brief yet"
        description="Start one from a problem template. Your team sees it until you share it with the viewers of this link."
      />
      {live ? (
        <ul aria-label="Problem templates" className="grid gap-3">
          {templates.map((t) => (
            <li key={t.id} className="grid gap-2 rounded-3xl border border-border bg-card p-5 shadow-card">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{t.title}</p>
                {t.validated ? null : <Badge tone="warning">UNVALIDATED</Badge>}
              </div>
              <p className="text-sm text-muted-foreground">{t.summary}</p>
              <div>
                <Button
                  size="sm"
                  loading={save.isPending}
                  onClick={() =>
                    save.mutate({
                      templateId: t.id,
                      revision: 0,
                      assumptions: {},
                      problem: null,
                      impact: null,
                      nextStep: null,
                    })
                  }
                >
                  Start brief from “{t.title}”
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {save.isError ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(save.error)}
        </p>
      ) : null}
    </div>
  );
}
