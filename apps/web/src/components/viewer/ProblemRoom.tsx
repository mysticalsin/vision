export interface ProblemAssumption {
  id: string;
  name: string;
  unit: string;
  min: number;
  max: number;
  value: number | null;
}

export type ProblemRoomPayload =
  | { available: false }
  | {
      available: true;
      statement: string;
      caveats: string | null;
      assumptions: ProblemAssumption[];
      brief?: { status: 'draft' | 'released'; body: string } | null;
    };

export interface AssumptionSave {
  assumptionId: string;
  value: number;
  unit: string;
}

/** The problem and its proof. Nothing is shown when the room is not available. */
export function ProblemRoom({
  room,
  onSaveAssumption,
  onSaveBrief,
  saveError,
}: {
  room: ProblemRoomPayload;
  onSaveAssumption?: (input: AssumptionSave) => void;
  onSaveBrief?: (body: string) => void;
  saveError?: string | null;
}) {
  if (!room.available) return null;
  return (
    <section
      aria-labelledby="problem-title"
      className="grid content-start gap-3 rounded-3xl border border-white/10 bg-white/5 p-8"
    >
      <h2 id="problem-title" className="text-lg font-medium text-white">
        Problem
      </h2>
      {saveError ? (
        <p role="alert" className="text-sm text-white">
          {saveError}
        </p>
      ) : null}
      <p className="text-white">{room.statement}</p>
      {room.caveats ? <p className="text-white/75">{room.caveats}</p> : null}
      {room.assumptions.length > 0 ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!onSaveAssumption) return;
            const data = new FormData(event.currentTarget);
            for (const item of room.assumptions) {
              const raw = data.get(item.id);
              if (typeof raw !== 'string' || raw.trim() === '') continue;
              const value = Number(raw);
              if (!Number.isFinite(value)) continue;
              onSaveAssumption({ assumptionId: item.id, value, unit: item.unit });
            }
          }}
        >
          <ul className="grid gap-2 text-sm text-white/80">
            {room.assumptions.map((item) => (
              <li key={item.id}>
                <label className="grid gap-1">
                  <span>
                    {item.name}: {item.value === null ? 'unknown' : `${item.value} ${item.unit}`}
                  </span>
                  <input
                    name={item.id}
                    type="number"
                    min={item.min}
                    max={item.max}
                    aria-label={item.name}
                    defaultValue={item.value ?? ''}
                    className="rounded-lg border border-white/15 bg-transparent px-3 py-2 text-white"
                  />
                </label>
              </li>
            ))}
          </ul>
          {onSaveAssumption ? (
            <button
              type="submit"
              className="w-fit rounded-full bg-yellow px-4 py-2 text-sm font-medium text-ink"
            >
              Save
            </button>
          ) : null}
        </form>
      ) : null}
      {onSaveBrief && (!room.brief || room.brief.status === 'draft') ? (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const body = String(new FormData(event.currentTarget).get('body') ?? '').trim();
            if (body) onSaveBrief(body);
          }}
        >
          {room.brief ? <p>{room.brief.status}</p> : null}
          <textarea
            name="body"
            aria-label="Champion brief"
            defaultValue={room.brief?.body ?? ''}
            className="min-h-24 rounded-lg border border-white/15 bg-transparent px-3 py-2 text-white"
          />
          <button
            type="submit"
            className="w-fit rounded-full bg-yellow px-4 py-2 text-sm font-medium text-ink"
          >
            Save brief
          </button>
        </form>
      ) : room.brief ? (
        <div className="grid gap-2">
          <p>{room.brief.status}</p>
          <p>
            <span>{room.brief.body}</span>
          </p>
        </div>
      ) : null}
    </section>
  );
}
