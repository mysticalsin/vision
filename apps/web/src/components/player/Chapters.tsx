import { Menu } from './Menu';
import { formatClock } from './time';

export interface Chapter {
  startMs: number;
  title: string;
}

/** The chapter playing at `ms`: the one with the latest start that is not still ahead. */
export function chapterAt(chapters: readonly Chapter[], ms: number): Chapter | undefined {
  let found: Chapter | undefined;
  for (const c of chapters) {
    if (c.startMs > ms) continue;
    if (!found || c.startMs >= found.startMs) found = c;
  }
  return found;
}

/** Chapter boundaries as fractions of the duration, for the scrubber. The first chapter's start is not a tick. */
export function chapterTicks(chapters: readonly Chapter[], durationMs: number): number[] {
  if (durationMs <= 0) return [];
  return chapters
    .filter((c) => c.startMs > 0 && c.startMs < durationMs)
    .map((c) => c.startMs / durationMs);
}

export interface ChaptersMenuProps {
  chapters: readonly Chapter[];
  positionMs: number;
  onSeek: (ms: number) => void;
  onOpenChange: (open: boolean) => void;
}

/** The chapters list: pick one to jump to it. */
export function ChaptersMenu({ chapters, positionMs, onSeek, onOpenChange }: ChaptersMenuProps) {
  const current = chapterAt(chapters, positionMs);
  return (
    <Menu
      label="Chapters"
      icon="chapters"
      onOpenChange={onOpenChange}
      items={chapters.map((c) => ({
        key: String(c.startMs),
        label: c.title,
        detail: formatClock(c.startMs / 1000),
        checked: c === current,
        onSelect: () => onSeek(c.startMs),
      }))}
      role="menuitem"
      wide
    />
  );
}
