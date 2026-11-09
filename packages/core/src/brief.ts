import { AppError } from './errors.js';
import type { RateLimiter } from './ports.js';

/**
 * Champion brief: a one-page case a buyer can take to their own colleagues. The seller starts it from a problem
 * template, the buyer can edit it in the screening room, and only the seller releases it for use outside the room.
 * The calculator works on ranges a person entered; nothing is defaulted, inferred or measured, so a figure whose
 * inputs are not all known stays blank. Pure rules; storage and routes live in @vision/db and the API.
 */

/** Shown wherever a template or its figures appear until an owner has validated the template. */
export const UNVALIDATED_LABEL = 'UNVALIDATED';

export const BRIEF_PROBLEM_MAX = 2000;
export const BRIEF_IMPACT_MAX = 2000;
export const BRIEF_NEXT_STEP_MAX = 1000;

/**
 * `draft`: only the seller's team sees it. `with_buyer`: verified viewers of the link see and may edit it.
 * `released`: the seller fixed this version for use outside the room; nobody edits it any more.
 */
export const BRIEF_STATUSES = ['draft', 'with_buyer', 'released'] as const;
export type BriefStatus = (typeof BRIEF_STATUSES)[number];

/** Who last changed an assumption: what the brief says about where each number came from. */
export const BRIEF_AUTHORS = ['seller', 'buyer'] as const;
export type BriefAuthor = (typeof BRIEF_AUTHORS)[number];

export type InputUnit = 'people' | 'hours' | 'weeks' | 'currency' | 'percent';

export interface TemplateInput {
  key: string;
  label: string;
  unit: InputUnit;
  /** Largest value accepted, to catch typos (an hours-per-week above 168 is not an assumption). */
  max: number;
}

export interface ProblemTemplate {
  id: string;
  version: number;
  /** False until an owner reviewed the wording and the arithmetic; every surface then shows `UNVALIDATED_LABEL`. */
  validated: boolean;
  title: string;
  summary: string;
  /** Discovery prompts the seller works through with the buyer; never filled in automatically. */
  prompts: readonly string[];
  inputs: readonly TemplateInput[];
}

const MANUAL_REPORTING_INPUTS = [
  { key: 'people', label: 'People who assemble the reports', unit: 'people', max: 100_000 },
  { key: 'hoursPerWeek', label: 'Hours each of them spends on it per week', unit: 'hours', max: 168 },
  { key: 'weeksPerYear', label: 'Working weeks per year', unit: 'weeks', max: 53 },
  { key: 'hourlyCost', label: 'Loaded cost of one hour of their time', unit: 'currency', max: 100_000 },
  { key: 'reductionPct', label: 'Share of that time the change could remove', unit: 'percent', max: 100 },
  { key: 'annualPrice', label: 'Annual price of the change', unit: 'currency', max: 1_000_000_000 },
] as const satisfies readonly TemplateInput[];

export type ManualReportingKey = (typeof MANUAL_REPORTING_INPUTS)[number]['key'];

export const PROBLEM_TEMPLATES = [
  {
    id: 'manual-reporting',
    version: 1,
    validated: false,
    title: 'Manual reporting effort',
    summary: 'Recurring reports are assembled by hand, which costs time and delays decisions.',
    prompts: [
      'Which reports are assembled by hand today, and for whom?',
      'Who assembles them, how often, and how long does it take?',
      'What happens when a report is late or wrong?',
      'What would have to be true for the change to be worth it?',
    ],
    inputs: MANUAL_REPORTING_INPUTS,
  },
] as const satisfies readonly ProblemTemplate[];

export type ProblemTemplateId = (typeof PROBLEM_TEMPLATES)[number]['id'];
export const PROBLEM_TEMPLATE_IDS = PROBLEM_TEMPLATES.map((t) => t.id) as [
  ProblemTemplateId,
  ...ProblemTemplateId[],
];

export function templateOf(id: string): ProblemTemplate | null {
  return PROBLEM_TEMPLATES.find((t) => t.id === id) ?? null;
}

// ---------------------------------------------------------------- ranges

export interface Range {
  low: number;
  high: number;
}

/** One assumption as stored: the range and who stated it. A key that is absent is unknown, never zero. */
export interface Assumption extends Range {
  by: BriefAuthor;
}

export type Assumptions = Partial<Record<string, Assumption>>;

/**
 * The stored assumptions after one edit by `by`: a changed or new range is attributed to `by`, an unchanged one
 * keeps its author, a removed one is gone. Keys outside the template are dropped.
 */
export function mergeAssumptions(
  template: ProblemTemplate,
  previous: Assumptions,
  next: Partial<Record<string, Range>>,
  by: BriefAuthor,
): Assumptions {
  const out: Assumptions = {};
  for (const { key } of template.inputs) {
    const range = next[key];
    if (!range) continue;
    const before = previous[key];
    const same = before !== undefined && before.low === range.low && before.high === range.high;
    out[key] = { low: range.low, high: range.high, by: same ? before.by : by };
  }
  return out;
}

export interface Estimate {
  key: 'annualHours' | 'annualCost' | 'annualSaving' | 'netAnnual' | 'roiPct';
  label: string;
  unit: InputUnit;
  /** Null when an input it needs is unknown (or the price range starts at zero, for the return). */
  range: Range | null;
  /** Labels of the unknown inputs it needs, in template order. */
  missing: string[];
  /** Why the figure is blank although every input is known. */
  note: string | null;
}

const round = (n: number) => Math.round(n);

/**
 * Figures of the manual-reporting template as ranges: low from the low ends, high from the high ends (every input
 * is non-negative, so each product is monotonic). Net and return take the price the other way round: the low net
 * pairs the lowest saving with the highest price. A figure is blank whenever an input it needs is unknown.
 */
export function estimate(template: ProblemTemplate, assumptions: Assumptions): Estimate[] {
  const label = (key: string) => template.inputs.find((i) => i.key === key)?.label ?? key;
  const need = (keys: readonly ManualReportingKey[]) => {
    const missing = keys.filter((k) => assumptions[k] === undefined).map(label);
    const ranges = keys.map((k) => assumptions[k]);
    return { missing, ranges: missing.length === 0 ? (ranges as Range[]) : null };
  };
  const product = (rs: Range[], scale = 1): Range => ({
    low: rs.reduce((p, r) => p * r.low, scale),
    high: rs.reduce((p, r) => p * r.high, scale),
  });

  const hours = need(['people', 'hoursPerWeek', 'weeksPerYear']);
  const cost = need(['people', 'hoursPerWeek', 'weeksPerYear', 'hourlyCost']);
  const saving = need(['people', 'hoursPerWeek', 'weeksPerYear', 'hourlyCost', 'reductionPct']);
  const net = need([
    'people',
    'hoursPerWeek',
    'weeksPerYear',
    'hourlyCost',
    'reductionPct',
    'annualPrice',
  ]);

  const savingRange = saving.ranges ? product(saving.ranges, 0.01) : null;
  const price = assumptions['annualPrice'];
  const netRange =
    net.ranges && savingRange && price
      ? { low: savingRange.low - price.high, high: savingRange.high - price.low }
      : null;
  const roiBlank = net.ranges !== null && price !== undefined && price.low <= 0;
  const roiRange =
    net.ranges && savingRange && price && price.low > 0
      ? {
          low: (savingRange.low / price.high - 1) * 100,
          high: (savingRange.high / price.low - 1) * 100,
        }
      : null;
  const rounded = (r: Range | null) => (r ? { low: round(r.low), high: round(r.high) } : null);

  return [
    {
      key: 'annualHours',
      label: 'Hours spent on the task per year',
      unit: 'hours',
      range: rounded(hours.ranges ? product(hours.ranges) : null),
      missing: hours.missing,
      note: null,
    },
    {
      key: 'annualCost',
      label: 'Cost of that time per year',
      unit: 'currency',
      range: rounded(cost.ranges ? product(cost.ranges) : null),
      missing: cost.missing,
      note: null,
    },
    {
      key: 'annualSaving',
      label: 'Time cost the change could remove per year',
      unit: 'currency',
      range: rounded(savingRange),
      missing: saving.missing,
      note: null,
    },
    {
      key: 'netAnnual',
      label: 'Net per year after the price',
      unit: 'currency',
      range: rounded(netRange),
      missing: net.missing,
      note: null,
    },
    {
      key: 'roiPct',
      label: 'Return on the price',
      unit: 'percent',
      range: rounded(roiRange),
      missing: net.missing,
      note: roiBlank ? 'The price range starts at zero, so a return cannot be computed' : null,
    },
  ];
}

// ---------------------------------------------------------------- text

/** Whole numbers with thousands separators, independent of the runtime's locale. */
export function formatAmount(n: number): string {
  const sign = n < 0 ? '−' : '';
  const digits = String(Math.abs(Math.round(n)));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const UNIT_TEXT: Record<InputUnit, (s: string) => string> = {
  people: (s) => `${s} people`,
  hours: (s) => `${s} hours`,
  weeks: (s) => `${s} weeks`,
  currency: (s) => `${s} (buyer's currency)`,
  percent: (s) => `${s}%`,
};

export function formatRange(range: Range, unit: InputUnit): string {
  const text =
    range.low === range.high
      ? formatAmount(range.low)
      : `${formatAmount(range.low)} to ${formatAmount(range.high)}`;
  return UNIT_TEXT[unit](text);
}

export interface BriefProof {
  title: string;
}

export interface ChampionBriefInput {
  title: string;
  status: BriefStatus;
  template: ProblemTemplate;
  assumptions: Assumptions;
  problem: string | null;
  impact: string | null;
  nextStep: string | null;
  /** Stories on the link whose rights are cleared for sharing by link right now. */
  proof: readonly BriefProof[];
  /** Stories on the link shown only as illustrations: counted, never cited. */
  illustrations: number;
  releasedAt: number | null;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const paragraph = (text: string | null) => (text && text.trim() ? text.trim() : '(not written yet)');

/** Plain text of the brief, as the seller copies it once released (and as both sides preview it before). */
export function championBriefText(b: ChampionBriefInput): string {
  const state =
    b.status === 'released' && b.releasedAt !== null
      ? `Released ${isoDay(b.releasedAt)}`
      : 'Draft, not released';
  const lines = [`Champion brief: ${b.title}`, state, ''];
  if (!b.template.validated) {
    lines.push(
      `${UNVALIDATED_LABEL}: the "${b.template.title}" template (v${b.template.version}) has not been validated.`,
      'Figures are ranges computed from the assumptions listed below, not measurements.',
      '',
    );
  }
  lines.push('The problem', paragraph(b.problem), '');
  lines.push('Impact', paragraph(b.impact), '');
  lines.push(`Estimate${b.template.validated ? '' : ` (${UNVALIDATED_LABEL})`}`);
  for (const e of estimate(b.template, b.assumptions)) {
    const value = e.range
      ? formatRange(e.range, e.unit)
      : e.note
        ? `unknown (${e.note.toLowerCase()})`
        : `unknown (needs: ${e.missing.join('; ')})`;
    lines.push(`- ${e.label}: ${value}`);
  }
  lines.push('', 'Assumptions');
  for (const input of b.template.inputs) {
    const a = b.assumptions[input.key];
    lines.push(
      `- ${input.label}: ${a ? `${formatRange(a, input.unit)}, stated by the ${a.by}` : 'unknown'}`,
    );
  }
  lines.push('', 'Proof');
  if (b.proof.length > 0) {
    lines.push(...b.proof.map((p) => `- ${p.title} (sharing rights cleared)`));
  } else {
    lines.push('- No story with cleared sharing rights is attached yet.');
  }
  if (b.illustrations > 0) {
    lines.push(
      `- ${b.illustrations} illustrative ${b.illustrations === 1 ? 'story is' : 'stories are'} not cited as evidence.`,
    );
  }
  lines.push('', 'Proposed next step', paragraph(b.nextStep));
  return lines.join('\n');
}

// ---------------------------------------------------------------- limits

/** Brief saves one viewer session may make per hour. */
export const BRIEF_EDITS_PER_HOUR = 60;

/** Counts one buyer edit against the viewer's hourly limit; throws `rate_limited` (429) beyond it. */
export async function enforceBriefEditLimit(limiter: RateLimiter, viewerId: string): Promise<void> {
  const r = await limiter.hit(`viewer:brief:${viewerId}`, BRIEF_EDITS_PER_HOUR, 60 * 60 * 1000);
  if (!r.allowed) {
    throw new AppError('rate_limited', 'Too many requests', { retryAfterMs: r.retryAfterMs });
  }
}
