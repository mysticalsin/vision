import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { formatDate, formatDuration } from '@/lib/format';
import { languageName } from '@/lib/language';
import { customerLine, type VideoDetail } from '@/lib/library';
import { SECTION_LABEL } from './SectionCapsule';

/** The video's facts as a definition list. Rows without a value are left out. */
export function MetaList({ video }: { video: VideoDetail }) {
  const rows: { label: string; value: ReactNode }[] = [];
  if (video.customers.length > 0) {
    rows.push({
      label: video.customers.length === 1 ? 'Customer' : 'Customers',
      value: (
        <>
          {video.customers.map((c, i) => (
            <span key={c.id}>
              {i > 0 ? ', ' : ''}
              <Link to={`/customers/${c.id}`} className="font-medium hover:underline">
                {c.name}
              </Link>
            </span>
          ))}
          {(video.customerOverflow ?? 0) > 0 ? (
            <span>{`, ${customerLine({ customers: [], customerOverflow: video.customerOverflow })}`}</span>
          ) : null}
        </>
      ),
    });
  }
  if (video.section) rows.push({ label: 'Section', value: SECTION_LABEL[video.section] });
  if (video.serviceLine) rows.push({ label: 'Service line', value: video.serviceLine.name });
  if (video.offer) rows.push({ label: 'Offer', value: video.offer.name });
  if (video.useCases.length > 0) {
    rows.push({ label: 'Use cases', value: video.useCases.map((u) => u.name).join(', ') });
  }
  if (video.language) rows.push({ label: 'Language', value: languageName(video.language) });
  if (video.ownerName) rows.push({ label: 'Owner', value: video.ownerName });
  if (video.durationMs) {
    rows.push({ label: 'Length', value: formatDuration(video.durationMs / 1000) });
  }
  if (video.publishedAt) rows.push({ label: 'Published', value: formatDate(video.publishedAt) });
  if (rows.length === 0) return null;

  return (
    <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
      {rows.map((row) => (
        <div key={row.label} className="min-w-0">
          <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {row.label}
          </dt>
          <dd className="mt-1 text-base break-words text-foreground tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
