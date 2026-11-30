import { ARCHETYPE_CATALOG, type LandingArchetype, type LandingCustomer } from '@vision/core';
import { Download, ExternalLink, Film, FolderOpen, Globe, ShieldCheck, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { engineDisplayName } from '@/components/landings/StudioModelPanel';
import { CopyButton } from '@/components/share/CopyLink';
import { Button } from '@/components/ui/button';

export interface SavedLandingSummary {
  id: string;
  slug: string;
  customer: LandingCustomer;
  recipientCompany: string;
  title: string;
  status: 'draft' | 'published' | 'archived';
  archetype: LandingArchetype;
  anonymized: boolean;
  engine: string;
  videoCount: number;
  qualityScore: number | null;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
  publicUrl: string | null;
}

export interface SavedLandingsRailProps {
  items: readonly SavedLandingSummary[];
  activeId: string | null;
  busyId: string | null;
  onSelect: (id: string) => void;
  onTogglePublish: (item: SavedLandingSummary) => void;
  onDelete: (id: string) => void;
}

type StatusFilter = 'all' | 'published' | 'draft';

function formatShortDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

/**
 * Rail of persisted personalized landing pages with status filter, quick studio reload,
 * publish toggle, public `/p/:slug` link & copy action, exports, and two-step delete.
 */
export function SavedLandingsRail({
  items,
  activeId,
  busyId,
  onSelect,
  onTogglePublish,
  onDelete,
}: SavedLandingsRailProps) {
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (filter === 'all') return items;
    return items.filter((item) => item.status === filter);
  }, [filter, items]);

  if (items.length === 0) return null;

  return (
    <section
      className="studio-saved-rail"
      aria-labelledby="studio-saved-heading"
      data-testid="saved-landings-rail"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3
            id="studio-saved-heading"
            className="text-xl font-semibold tracking-tight text-heading"
          >
            Saved briefings
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Reopen any draft in the studio, publish it to a public /p/ link, or download office
            formats.
          </p>
        </div>

        <div className="studio-dock-tabs" role="group" aria-label="Filter saved briefings">
          {(
            [
              { id: 'all', label: `All (${items.length})` },
              {
                id: 'published',
                label: `Published (${items.filter((i) => i.status === 'published').length})`,
              },
              {
                id: 'draft',
                label: `Drafts (${items.filter((i) => i.status === 'draft').length})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              className="studio-dock-tab"
              data-active={filter === tab.id ? 'true' : 'false'}
              aria-pressed={filter === tab.id}
              onClick={() => setFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border bg-card px-5 py-6 text-sm text-muted-foreground">
          No briefings match this status filter.
        </p>
      ) : (
        <ul className="studio-saved-list">
          {filtered.map((item) => {
            const isActive = activeId === item.id;
            const isBusy = busyId === item.id;
            const isPublished = item.status === 'published';
            const confirmingDelete = confirmDeleteId === item.id;
            const brandLabel = item.anonymized
              ? 'Anonymized'
              : item.customer === 'mantu'
                ? 'Mantu'
                : 'Amaris';
            const archetypeLabel = ARCHETYPE_CATALOG[item.archetype]?.label ?? item.archetype;
            const shareUrl =
              item.publicUrl ??
              (typeof window !== 'undefined'
                ? `${window.location.origin}/p/${item.slug}`
                : `/p/${item.slug}`);

            return (
              <li
                key={item.id}
                className="studio-saved-card"
                data-active={isActive ? 'true' : 'false'}
              >
                <div className="grid gap-2">
                  <div className="studio-saved-meta">
                    <span
                      className={
                        isPublished
                          ? 'rounded-full bg-success-soft px-2.5 py-0.5 text-[11px] font-semibold text-success-text'
                          : 'rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground'
                      }
                    >
                      {isPublished
                        ? 'Published'
                        : item.status === 'archived'
                          ? 'Archived'
                          : 'Draft'}
                    </span>
                    <span>{brandLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span>{archetypeLabel}</span>
                  </div>

                  <h4 className="studio-saved-title">{item.title}</h4>

                  <div className="studio-saved-meta">
                    {!item.anonymized && item.recipientCompany ? (
                      <span className="font-medium text-foreground">{item.recipientCompany}</span>
                    ) : null}
                    <span>{engineDisplayName(item.engine)}</span>
                    {item.qualityScore !== null ? (
                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                        <ShieldCheck size={12} aria-hidden="true" />
                        <span>{`${item.qualityScore}/100`}</span>
                      </span>
                    ) : null}
                    {item.videoCount > 0 ? (
                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                        <Film size={12} aria-hidden="true" />
                        <span>{item.videoCount}</span>
                      </span>
                    ) : null}
                    <span>{formatShortDate(item.updatedAt)}</span>
                  </div>
                </div>

                <div className="grid gap-2.5 border-t border-border pt-3">
                  <div className="studio-saved-actions">
                    <Button
                      type="button"
                      variant={isActive ? 'primary' : 'secondary'}
                      size="sm"
                      disabled={isBusy}
                      onClick={() => onSelect(item.id)}
                    >
                      <FolderOpen size={13} aria-hidden="true" />
                      <span>{isActive ? 'Loaded' : 'Load in studio'}</span>
                    </Button>

                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={isBusy}
                      onClick={() => onTogglePublish(item)}
                    >
                      <Globe size={13} aria-hidden="true" />
                      <span>{isPublished ? 'Unpublish' : 'Publish'}</span>
                    </Button>

                    {isPublished ? (
                      <>
                        <Button asChild variant="ghost" size="sm">
                          <Link to={`/p/${item.slug}`} aria-label={`Open ${item.title}`}>
                            <ExternalLink size={13} aria-hidden="true" />
                            <span>Open</span>
                          </Link>
                        </Button>
                        <CopyButton text={shareUrl} label="Copy URL" variant="ghost" size="sm" />
                      </>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                      <a
                        href={`/api/landing-pages/personalized/${item.id}/pptx`}
                        aria-label={`Download ${item.title} PowerPoint`}
                        className="inline-flex items-center gap-1 hover:text-heading"
                      >
                        <Download size={11} aria-hidden="true" />
                        <span>PPTX</span>
                      </a>
                      <a
                        href={`/api/landing-pages/personalized/${item.id}/docx`}
                        aria-label={`Download ${item.title} Word proposal`}
                        className="inline-flex items-center gap-1 hover:text-heading"
                      >
                        <Download size={11} aria-hidden="true" />
                        <span>DOCX</span>
                      </a>
                      <a
                        href={`/api/landing-pages/personalized/${item.id}/txt`}
                        aria-label={`Download ${item.title} Plain text`}
                        className="inline-flex items-center gap-1 hover:text-heading"
                      >
                        <Download size={11} aria-hidden="true" />
                        <span>TXT</span>
                      </a>
                    </div>

                    {confirmingDelete ? (
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            onDelete(item.id);
                          }}
                        >
                          Confirm delete
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-danger"
                        aria-label={`Delete ${item.title}`}
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteId(item.id)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
