import {
  estimate,
  formatRange,
  type Assumptions,
  type Estimate,
  type Range,
  type TemplateInput,
} from '@vision/core';
import { useId, useMemo, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import {
  parseRange,
  rangeTextOf,
  type BriefContent,
  type BriefView,
  type RangeText,
} from '@/lib/brief';

export type BriefTone = 'portal' | 'room';

const TONE = {
  portal: {
    field:
      'w-full rounded-xl border border-input bg-card px-4 py-3 text-base text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring aria-[invalid=true]:border-danger',
    label: 'text-sm font-medium text-foreground',
    hint: 'text-xs text-muted-foreground',
    box: 'rounded-2xl border border-border p-4',
  },
  room: {
    field:
      'w-full rounded-xl border border-white/20 bg-black/30 px-4 py-3 text-base text-white placeholder:text-white/50 focus-visible:border-yellow focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-yellow aria-[invalid=true]:border-danger',
    label: 'text-sm font-medium text-white',
    hint: 'text-xs text-white/70',
    box: 'rounded-2xl bg-black/20 p-4',
  },
} as const;

const TEXT_MAX = { problem: 2000, impact: 2000, nextStep: 1000 } as const;

/** The figures as ranges, or what each still needs. Unknown is written out, never shown as zero. */
export function EstimateList({
  figures,
  tone,
  label,
}: {
  figures: readonly Estimate[];
  tone: BriefTone;
  label: string | null;
}) {
  const t = TONE[tone];
  return (
    <div className={cn('grid gap-2', t.box)}>
      <p className={t.label}>
        Estimate{label ? ` (${label}: ranges from the assumptions, not measurements)` : ''}
      </p>
      <dl aria-label="Estimate" className="grid gap-2 text-sm">
        {figures.map((f) => (
          <div key={f.key} className="grid gap-0.5">
            <dt className={t.hint}>{f.label}</dt>
            <dd className={cn('font-medium tabular-nums', tone === 'room' && 'text-white')}>
              {f.range
                ? formatRange(f.range, f.unit)
                : f.note
                  ? `Unknown: ${f.note.toLowerCase()}`
                  : `Unknown: needs ${f.missing.join('; ')}`}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function RangeField({
  input,
  value,
  by,
  error,
  tone,
  disabled,
  onChange,
}: {
  input: TemplateInput;
  value: RangeText;
  by: string | null;
  error: string | null;
  tone: BriefTone;
  disabled: boolean;
  onChange: (v: RangeText) => void;
}) {
  const t = TONE[tone];
  const id = useId();
  return (
    <fieldset className="grid gap-1.5" aria-describedby={`${id}-hint`}>
      <legend className={t.label}>{input.label}</legend>
      <div className="grid grid-cols-2 gap-2">
        {(['low', 'high'] as const).map((end) => (
          <label key={end} className="grid gap-1">
            <span className={t.hint}>{end === 'low' ? 'From' : 'To'}</span>
            <input
              inputMode="decimal"
              value={value[end]}
              disabled={disabled}
              aria-invalid={error ? true : undefined}
              onChange={(e) => onChange({ ...value, [end]: e.target.value })}
              className={cn(t.field, 'h-11 py-2')}
            />
          </label>
        ))}
      </div>
      <p id={`${id}-hint`} className={cn(t.hint, error && 'text-danger')}>
        {error ??
          (value.low.trim() === '' && value.high.trim() === ''
            ? 'Unknown'
            : by
              ? `Stated by the ${by}`
              : 'Not saved yet')}
      </p>
    </fieldset>
  );
}

/**
 * The brief's texts and assumptions, with the estimate recomputed as you type. Used by the seller in the portal and
 * by the buyer in the screening room; both save the same fields against the revision they started from.
 */
export function BriefForm({
  brief,
  tone,
  saving,
  saveLabel,
  disabled = false,
  onSave,
}: {
  brief: BriefView;
  tone: BriefTone;
  saving: boolean;
  saveLabel: string;
  disabled?: boolean;
  onSave: (content: BriefContent) => void;
}) {
  const t = TONE[tone];
  const ids = { problem: useId(), impact: useId(), nextStep: useId() };
  const [texts, setTexts] = useState({
    problem: brief.problem ?? '',
    impact: brief.impact ?? '',
    nextStep: brief.nextStep ?? '',
  });
  const [ranges, setRanges] = useState<Record<string, RangeText>>(() =>
    Object.fromEntries(brief.template.inputs.map((i) => [i.key, rangeTextOf(brief.assumptions[i.key])])),
  );

  const parsed = useMemo(
    () =>
      Object.fromEntries(
        brief.template.inputs.map((i) => [i.key, parseRange(ranges[i.key] ?? { low: '', high: '' }, i.max)]),
      ),
    [brief.template.inputs, ranges],
  );
  const errors = Object.entries(parsed).filter(([, r]) => r !== null && 'error' in r);
  const known: Record<string, Range> = {};
  for (const [key, r] of Object.entries(parsed)) {
    if (r && !('error' in r)) known[key] = r;
  }
  const preview: Assumptions = Object.fromEntries(
    Object.entries(known).map(([k, r]) => [k, { ...r, by: brief.assumptions[k]?.by ?? 'seller' }]),
  );
  const figures = estimate({ ...brief.template, id: brief.templateId, version: brief.templateVersion }, preview);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (errors.length > 0) return;
    const text = (v: string) => (v.trim() === '' ? null : v.trim());
    onSave({
      assumptions: known,
      problem: text(texts.problem),
      impact: text(texts.impact),
      nextStep: text(texts.nextStep),
    });
  };

  const textArea = (key: keyof typeof texts, label: string, rows: number) => (
    <div className="grid gap-1.5">
      <label htmlFor={ids[key]} className={t.label}>
        {label}
      </label>
      <textarea
        id={ids[key]}
        rows={rows}
        value={texts[key]}
        maxLength={TEXT_MAX[key]}
        disabled={disabled}
        onChange={(e) => setTexts((p) => ({ ...p, [key]: e.target.value }))}
        className={cn(t.field, 'resize-y')}
      />
    </div>
  );

  return (
    <form onSubmit={submit} className="grid gap-5">
      {textArea('problem', 'The problem', 3)}
      {textArea('impact', 'Impact', 3)}
      <div className="grid gap-3">
        <p className={t.label}>Assumptions</p>
        <p className={t.hint}>
          Ranges, in the buyer&apos;s own figures. Leave both boxes empty when a figure is unknown;
          one value means an exact figure.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {brief.template.inputs.map((input) => {
            const r = parsed[input.key];
            return (
              <RangeField
                key={input.key}
                input={input}
                value={ranges[input.key] ?? { low: '', high: '' }}
                by={brief.assumptions[input.key]?.by ?? null}
                error={r && 'error' in r ? r.error : null}
                tone={tone}
                disabled={disabled}
                onChange={(v) => setRanges((p) => ({ ...p, [input.key]: v }))}
              />
            );
          })}
        </div>
      </div>
      <EstimateList figures={figures} tone={tone} label={brief.label} />
      {textArea('nextStep', 'Proposed next step', 2)}
      {disabled ? null : (
        <div>
          <Button
            type="submit"
            variant={tone === 'room' ? 'secondary' : 'primary'}
            loading={saving}
            disabled={errors.length > 0}
          >
            {saveLabel}
          </Button>
        </div>
      )}
    </form>
  );
}
