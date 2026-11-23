import { useState } from 'react';
import { Button } from '@/components/ui/button';

export interface StaffVideo {
  videoId: string;
  title: string;
}

export interface TemplateDraft {
  name: string;
  statement: string;
  assumptions: { id: string; name: string; unit: string; min: number; max: number }[];
}

export interface StaffBrief {
  viewerId: string;
  email: string;
  status: 'draft' | 'released';
  body: string;
}

/** Approve, bind, and release a draft the staff can see. No client boolean. Sends nothing. */
export function ProblemStaff({
  videos,
  briefs = [],
  onApprove,
  onBind,
  onRelease,
}: {
  videos: StaffVideo[];
  briefs?: StaffBrief[];
  onApprove: (input: TemplateDraft) => void;
  onBind: (videoId: string) => void;
  onRelease: (viewerId: string) => void;
}) {
  const [name, setName] = useState('');
  const [statement, setStatement] = useState('');
  const [assumption, setAssumption] = useState('');
  const [unit, setUnit] = useState('');
  const [min, setMin] = useState('0');
  const [max, setMax] = useState('90');
  const [proofId, setProofId] = useState(videos[0]?.videoId ?? '');
  const field = 'rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground';

  return (
    <section aria-label="Problem room" className="grid gap-4">
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          const assumptionName = assumption.trim();
          const id = assumptionName.toLowerCase().replace(/[^a-z0-9]+/g, '');
          if (!name.trim() || !statement.trim() || !id || !unit.trim()) return;
          onApprove({
            name: name.trim(),
            statement: statement.trim(),
            assumptions: [
              {
                id,
                name: assumptionName,
                unit: unit.trim(),
                min: Number(min),
                max: Number(max),
              },
            ],
          });
        }}
      >
        <label className="grid gap-1 text-sm">
          Name
          <input className={field} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Statement
          <input
            className={field}
            value={statement}
            onChange={(event) => setStatement(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          Assumption
          <input
            className={field}
            value={assumption}
            onChange={(event) => setAssumption(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          Unit
          <input className={field} value={unit} onChange={(event) => setUnit(event.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Minimum
          <input
            className={field}
            type="number"
            value={min}
            onChange={(event) => setMin(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          Maximum
          <input
            className={field}
            type="number"
            value={max}
            onChange={(event) => setMax(event.target.value)}
          />
        </label>
        <Button type="submit" className="w-fit">
          Approve
        </Button>
      </form>
      {videos.length > 0 ? (
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm">
            Proof
            <select
              className={field}
              value={proofId}
              onChange={(event) => setProofId(event.target.value)}
            >
              {videos.map((video) => (
                <option key={video.videoId} value={video.videoId}>
                  {video.title}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" onClick={() => proofId && onBind(proofId)}>
            Bind
          </Button>
        </div>
      ) : null}
      {briefs.map((brief) => (
        <div key={brief.viewerId} className="grid gap-1">
          <p>{brief.email}</p>
          <p>{brief.status}</p>
          <p>{brief.body}</p>
          {brief.status === 'draft' ? (
            <Button type="button" className="w-fit" onClick={() => onRelease(brief.viewerId)}>
              Release
            </Button>
          ) : null}
        </div>
      ))}
    </section>
  );
}
