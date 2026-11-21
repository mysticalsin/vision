import { useId, useState } from 'react';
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
  const [error, setError] = useState<string | null>(null);
  const [proofId, setProofId] = useState(videos[0]?.videoId ?? '');
  const field = 'rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground';
  const nameId = useId();
  const statementId = useId();
  const assumptionId = useId();
  const unitId = useId();
  const minId = useId();
  const maxId = useId();

  return (
    <section aria-label="Problem room" className="grid gap-4">
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const assumptionName = assumption.trim();
          const id = assumptionName.toLowerCase().replace(/[^a-z0-9]+/g, '');
          const minN = Number(min);
          const maxN = Number(max);
          const missing: string[] = [];
          if (!name.trim()) missing.push('Name');
          if (!statement.trim()) missing.push('Statement');
          if (!id) missing.push('Assumption');
          if (!unit.trim()) missing.push('Unit');
          if (
            min.trim() === '' ||
            max.trim() === '' ||
            !Number.isFinite(minN) ||
            !Number.isFinite(maxN) ||
            minN > maxN
          ) {
            missing.push('a minimum that is not above the maximum');
          }
          if (missing.length > 0) {
            setError(`Add ${missing.join(', ')} before you approve.`);
            return;
          }
          setError(null);
          onApprove({
            name: name.trim(),
            statement: statement.trim(),
            assumptions: [
              {
                id,
                name: assumptionName,
                unit: unit.trim(),
                min: minN,
                max: maxN,
              },
            ],
          });
        }}
      >
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-1 text-sm font-medium text-heading">Problem room details</legend>
          <label className="grid gap-1 text-sm" htmlFor={nameId}>
            Name
            <input
              id={nameId}
              className={field}
              value={name}
              aria-invalid={!name.trim() && error !== null ? true : undefined}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm" htmlFor={statementId}>
            Statement
            <input
              id={statementId}
              className={field}
              value={statement}
              aria-invalid={!statement.trim() && error !== null ? true : undefined}
              onChange={(event) => setStatement(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm" htmlFor={assumptionId}>
            Assumption
            <input
              id={assumptionId}
              className={field}
              value={assumption}
              aria-invalid={
                !assumption
                  .trim()
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '') && error !== null
                  ? true
                  : undefined
              }
              onChange={(event) => setAssumption(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm" htmlFor={unitId}>
            Unit
            <input
              id={unitId}
              className={field}
              value={unit}
              aria-invalid={!unit.trim() && error !== null ? true : undefined}
              onChange={(event) => setUnit(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm" htmlFor={minId}>
            Minimum
            <input
              id={minId}
              className={field}
              type="number"
              value={min}
              onChange={(event) => setMin(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm" htmlFor={maxId}>
            Maximum
            <input
              id={maxId}
              className={field}
              type="number"
              value={max}
              onChange={(event) => setMax(event.target.value)}
            />
          </label>
        </fieldset>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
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
