import {
  rankVisionVideosForContext,
  type LandingCustomer,
  type LandingVideoAttachment,
  type VisionVideoCandidate,
} from '@vision/core';
import { Film, ListVideo, Lock, Search, Sparkles, Star, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatClock } from '@/components/player/time';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';

export interface StudioVideoChapterItem {
  title: string;
  startMs: number;
}

export interface StudioVideoItem {
  id: string;
  title: string;
  section: string | null;
  posterUrl: string | null;
  durationMs: number | null;
  serviceLine: string | null;
  offer: string | null;
  customers: string[];
  summary: string | null;
  chapters: StudioVideoChapterItem[];
  rightsBlock: string | null;
}

interface RecommendResponse {
  items: (Omit<StudioVideoItem, 'rightsBlock'> & {
    score: number;
    reasons: string[];
  })[];
}

export interface VisionVideoPickerProps {
  videos: readonly StudioVideoItem[];
  loading?: boolean;
  selectedIds: readonly string[];
  customer: LandingCustomer;
  context: string;
  recipientCompany: string;
  anonymized: boolean;
  onChangeSelected: (nextIds: string[]) => void;
}

const MAX_VIDEOS = 6;

type SectionFilter = 'all' | 'customer' | 'anonymised';

export function studioVideoToAttachment(
  video: StudioVideoItem,
  options: { featured: boolean; anonymized: boolean },
): LandingVideoAttachment {
  return {
    id: video.id,
    kind: 'library',
    title: video.title,
    src: video.id,
    ...(video.posterUrl ? { poster: video.posterUrl } : {}),
    ...(video.durationMs !== null && video.durationMs > 0 ? { durationMs: video.durationMs } : {}),
    ...(video.summary ? { summary: video.summary } : {}),
    ...(video.chapters.length > 0 ? { chapters: video.chapters } : {}),
    ...(video.section ? { section: video.section } : {}),
    ...(video.serviceLine ? { serviceLine: video.serviceLine } : {}),
    ...(!options.anonymized && video.customers.length > 0 ? { customers: video.customers } : {}),
    featured: options.featured,
    anonymized: options.anonymized || video.section === 'anonymised',
  };
}

function formatDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return null;
  return formatClock(ms / 1000);
}

function toCandidate(video: StudioVideoItem): VisionVideoCandidate {
  return {
    id: video.id,
    title: video.title,
    ...(video.summary ? { summary: video.summary } : {}),
    ...(video.chapters.length > 0 ? { chapters: video.chapters } : {}),
    ...(video.section ? { section: video.section } : {}),
    ...(video.serviceLine ? { serviceLine: video.serviceLine } : {}),
    ...(video.offer ? { offer: video.offer } : {}),
    ...(video.customers.length > 0 ? { customers: video.customers } : {}),
    ...(video.durationMs !== null ? { durationMs: video.durationMs } : {}),
    ...(video.posterUrl ? { poster: video.posterUrl } : {}),
    published: true,
  };
}

/**
 * First-class Vision Video Library selector with poster thumbnails, chapter badges,
 * rights gating, anonymised section enforcement, and AI context auto-matching.
 */
export function VisionVideoPicker({
  videos,
  loading = false,
  selectedIds,
  customer,
  context,
  recipientCompany,
  anonymized,
  onChangeSelected,
}: VisionVideoPickerProps) {
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState<SectionFilter>('all');
  const [matching, setMatching] = useState(false);
  const [matchReasons, setMatchReasons] = useState<Record<string, readonly string[]>>({});
  const [matchNotice, setMatchNotice] = useState('');

  const effectiveFilter: SectionFilter = anonymized ? 'anonymised' : sectionFilter;

  const byId = useMemo(() => new Map(videos.map((item) => [item.id, item])), [videos]);

  const selectedVideos = useMemo(
    () =>
      selectedIds.flatMap((id) => {
        const found = byId.get(id);
        if (!found) return [];
        if (found.rightsBlock !== null) return [];
        if (anonymized && found.section !== 'anonymised') return [];
        return [found];
      }),
    [anonymized, byId, selectedIds],
  );

  const visibleVideos = useMemo(() => {
    const query = search.trim().toLowerCase();
    return videos
      .filter((video) => {
        if (anonymized && video.section !== 'anonymised') return false;
        if (!anonymized && effectiveFilter === 'anonymised' && video.section !== 'anonymised') {
          return false;
        }
        if (!anonymized && effectiveFilter === 'customer' && video.section === 'anonymised') {
          return false;
        }
        if (query === '') return true;
        const haystack = [
          video.title,
          video.serviceLine ?? '',
          video.offer ?? '',
          video.summary ?? '',
          ...video.customers,
          ...video.chapters.map((ch) => ch.title),
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(query);
      })
      .sort((a, b) => {
        const aMatch = matchReasons[a.id] ? 1 : 0;
        const bMatch = matchReasons[b.id] ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
        const aBlocked = a.rightsBlock !== null ? 1 : 0;
        const bBlocked = b.rightsBlock !== null ? 1 : 0;
        if (aBlocked !== bBlocked) return aBlocked - bBlocked;
        return 0;
      });
  }, [anonymized, effectiveFilter, matchReasons, search, videos]);

  function toggleVideo(video: StudioVideoItem) {
    if (video.rightsBlock !== null) return;
    if (anonymized && video.section !== 'anonymised') return;
    if (selectedIds.includes(video.id)) {
      onChangeSelected(selectedIds.filter((id) => id !== video.id));
      return;
    }
    if (selectedIds.length >= MAX_VIDEOS) return;
    onChangeSelected([...selectedIds, video.id]);
  }

  function makeFeatured(videoId: string) {
    if (!selectedIds.includes(videoId)) return;
    onChangeSelected([videoId, ...selectedIds.filter((id) => id !== videoId)]);
  }

  async function autoMatchVideos() {
    if (matching) return;
    setMatching(true);
    setMatchNotice('');
    try {
      const response = await api<RecommendResponse>('/api/landing-pages/studio/recommend-videos', {
        method: 'POST',
        body: {
          customer,
          ...(context.trim() !== '' ? { context: context.trim() } : {}),
          ...(!anonymized && recipientCompany.trim() !== ''
            ? { recipientCompany: recipientCompany.trim() }
            : {}),
          anonymized,
          limit: 6,
        },
      });
      const reasonsMap: Record<string, readonly string[]> = {};
      for (const item of response.items) {
        reasonsMap[item.id] = item.reasons;
      }
      setMatchReasons(reasonsMap);
      const topIds = response.items
        .filter(
          (item) =>
            (!anonymized || item.section === 'anonymised') &&
            byId.get(item.id)?.rightsBlock == null,
        )
        .slice(0, 2)
        .map((item) => item.id);
      if (topIds.length > 0) {
        onChangeSelected(topIds);
        setMatchNotice(
          `Matched ${topIds.length} Vision ${topIds.length === 1 ? 'video' : 'videos'} to your briefing.`,
        );
      } else {
        setMatchNotice('No eligible published Vision videos matched this filter yet.');
      }
    } catch {
      // Offline / test fallback using deterministic local video ranking.
      const eligible = videos.filter((video) => video.rightsBlock === null).map(toCandidate);
      const ranked = rankVisionVideosForContext({
        candidates: eligible,
        customer,
        ...(context.trim() !== '' ? { context: context.trim() } : {}),
        ...(!anonymized && recipientCompany.trim() !== ''
          ? { recipientCompany: recipientCompany.trim() }
          : {}),
        anonymized,
        limit: 6,
      });
      const reasonsMap: Record<string, readonly string[]> = {};
      for (const entry of ranked) {
        reasonsMap[entry.candidate.id] = entry.reasons;
      }
      setMatchReasons(reasonsMap);
      const topIds = ranked.slice(0, 2).map((entry) => entry.candidate.id);
      if (topIds.length > 0) {
        onChangeSelected(topIds);
        setMatchNotice(
          `Matched ${topIds.length} Vision ${topIds.length === 1 ? 'video' : 'videos'} locally.`,
        );
      } else {
        setMatchNotice('No eligible Vision videos found.');
      }
    } finally {
      setMatching(false);
    }
  }

  return (
    <div className="studio-panel" role="group" aria-labelledby="studio-videos-heading">
      <div className="studio-panel-head">
        <div>
          <h3 id="studio-videos-heading" className="studio-panel-title">
            Vision video library
          </h3>
          <p className="studio-panel-subtitle">
            {selectedVideos.length > 0
              ? `${selectedVideos.length} attached · #1 plays as the featured hero film.`
              : 'Pick up to 6 Vision films, or leave empty to use the official sample film.'}
          </p>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={matching}
          disabled={videos.length === 0 && !loading}
          onClick={() => void autoMatchVideos()}
        >
          <Sparkles size={14} aria-hidden="true" />
          <span>Auto-match Vision videos</span>
        </Button>
      </div>

      {selectedVideos.length > 0 ? (
        <div className="grid gap-2 rounded-xl border border-border bg-background/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Attached screening reel ({selectedVideos.length}/{MAX_VIDEOS})
            </span>
            <button
              type="button"
              className="text-xs font-medium text-muted-foreground underline underline-offset-2 hover:text-heading"
              onClick={() => onChangeSelected([])}
            >
              Clear selection
            </button>
          </div>
          <ul className="studio-source-list">
            {selectedVideos.map((video, index) => (
              <li key={video.id} className="studio-source-chip" data-selected="true">
                <span className="font-mono text-xs font-bold">#{index + 1}</span>
                <span className="max-w-[16rem] truncate">{video.title}</span>
                {index > 0 ? (
                  <button
                    type="button"
                    className="inline-flex items-center gap-0.5 text-xs underline underline-offset-2"
                    aria-label={`Make ${video.title} featured`}
                    onClick={() => makeFeatured(video.id)}
                  >
                    <Star size={11} aria-hidden="true" />
                    <span>Feature</span>
                  </button>
                ) : (
                  <span className="text-[11px] font-semibold opacity-80">Featured</span>
                )}
                <button
                  type="button"
                  className="inline-flex rounded-full p-0.5 hover:bg-black/10"
                  aria-label={`Remove ${video.title}`}
                  onClick={() => onChangeSelected(selectedIds.filter((id) => id !== video.id))}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[12rem] flex-1">
          <Search
            size={15}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search Vision videos"
            placeholder="Filter by title, service line, or chapter…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="h-10 pl-9 text-sm"
          />
        </div>

        <div className="studio-dock-tabs" role="group" aria-label="Filter Vision videos by section">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'customer', label: 'Customer' },
              { id: 'anonymised', label: 'Anonymised' },
            ] as const
          ).map((pill) => {
            const disabled = anonymized && pill.id !== 'anonymised';
            const active = effectiveFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                className="studio-dock-tab"
                data-active={active ? 'true' : 'false'}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => setSectionFilter(pill.id)}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </div>

      {anonymized ? (
        <p className="text-xs text-muted-foreground">
          Anonymized mode active — showing verified anonymised library videos only.
        </p>
      ) : null}

      {matchNotice ? (
        <p role="status" className="text-xs font-medium text-heading">
          {matchNotice}
        </p>
      ) : null}

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading Vision video library…</p>
      ) : visibleVideos.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-background/60 px-4 py-5 text-sm text-muted-foreground">
          {videos.length === 0
            ? 'No published Vision library videos loaded yet. The official customer sample film remains active in your preview.'
            : 'No published Vision videos match the active filter.'}
        </div>
      ) : (
        <div className="studio-video-grid">
          {visibleVideos.map((video) => {
            const selectedIndex = selectedIds.indexOf(video.id);
            const isSelected = selectedIndex !== -1;
            const isBlocked = video.rightsBlock !== null;
            const duration = formatDuration(video.durationMs);
            const chapterCount = video.chapters.length;
            const reasons = matchReasons[video.id];

            return (
              <button
                key={video.id}
                type="button"
                className="studio-video-tile disabled:cursor-not-allowed disabled:opacity-55"
                data-selected={isSelected ? 'true' : 'false'}
                aria-pressed={isSelected}
                disabled={isBlocked || (!isSelected && selectedIds.length >= MAX_VIDEOS)}
                onClick={() => toggleVideo(video)}
              >
                <div className="studio-video-thumb">
                  {video.posterUrl ? (
                    <img src={video.posterUrl} alt="" loading="lazy" />
                  ) : (
                    <Film size={22} aria-hidden="true" />
                  )}
                  {duration ? <span className="studio-video-duration">{duration}</span> : null}
                  {isSelected ? (
                    <span
                      className="studio-video-check"
                      aria-label={`Selected #${selectedIndex + 1}`}
                    >
                      {selectedIndex + 1}
                    </span>
                  ) : null}
                </div>

                <div className="studio-video-meta">
                  <p className="studio-video-title">{video.title}</p>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                    {chapterCount > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5">
                        <ListVideo size={11} aria-hidden="true" />
                        <span>{`${chapterCount} ${chapterCount === 1 ? 'chapter' : 'chapters'}`}</span>
                      </span>
                    ) : null}
                    {video.section === 'anonymised' ? (
                      <span className="rounded-full bg-muted px-2 py-0.5">Anonymised</span>
                    ) : video.serviceLine ? (
                      <span className="rounded-full bg-muted px-2 py-0.5">{video.serviceLine}</span>
                    ) : null}
                    {isBlocked ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-danger-soft px-2 py-0.5 text-danger">
                        <Lock size={10} aria-hidden="true" />
                        <span>Rights blocked</span>
                      </span>
                    ) : null}
                  </div>

                  {reasons && reasons.length > 0 ? (
                    <p className="studio-video-reasons">{reasons.join(' · ')}</p>
                  ) : video.summary ? (
                    <p className="studio-video-reasons">{video.summary}</p>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
