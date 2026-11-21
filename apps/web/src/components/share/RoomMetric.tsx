export interface RoomWindow {
  opens: number;
  saves: number;
}

export type RoomMetricData =
  | { error: true }
  | {
      asOf: number;
      days30: RoomWindow;
      days90: RoomWindow;
      neverOpened: number;
    };

const DAY_MS = 24 * 60 * 60 * 1000;

function localDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function WindowLine({ days, asOf, window }: { days: number; asOf: number; window: RoomWindow }) {
  return (
    <div className="grid gap-1">
      <p>{days} days</p>
      <p>
        {localDay(asOf - days * DAY_MS)} – {localDay(asOf)}
      </p>
      {window.opens === 0 ? (
        <p>
          <span>no calculator opens in this window</span>
        </p>
      ) : (
        <p>
          <span>{window.saves}</span> <span>save of {window.opens} calculator open</span>
        </p>
      )}
    </div>
  );
}

/** Saves over calculator opens. The denominator is a buyer who opened the calculator, not a video open. */
export function RoomMetric({ metric }: { metric: RoomMetricData }) {
  if ('error' in metric) {
    return <p role="alert">The room count could not be computed.</p>;
  }
  return (
    <section aria-labelledby="room-metric-title" className="grid gap-2">
      <h2 id="room-metric-title" className="text-xl font-medium text-heading">
        Problem room
      </h2>
      <WindowLine days={30} asOf={metric.asOf} window={metric.days30} />
      <WindowLine days={90} asOf={metric.asOf} window={metric.days90} />
      <p>Rooms whose calculator never opened: {metric.neverOpened}</p>
    </section>
  );
}
