import {
  FACT_COMPANIES,
  FACT_COMPANY_LABEL,
  FACT_KIND_LABEL,
  FACT_KINDS,
  SECTIONS,
  sectionLabel,
  type FactCompany,
  type FactKind,
  type Section,
} from '@vision/core';
import { Input, Label } from '@/components/ui/input';

const fieldClass =
  'h-12 w-full min-w-0 max-w-full rounded-xl border border-input bg-card px-4 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

export function SelectField({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        className={fieldClass}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function companyOptions() {
  return FACT_COMPANIES.map((company) => ({ value: company, label: FACT_COMPANY_LABEL[company] }));
}

export function kindOptions() {
  return FACT_KINDS.map((kind) => ({ value: kind, label: FACT_KIND_LABEL[kind] }));
}

export function sectionOptions() {
  return SECTIONS.map((section) => ({ value: section, label: sectionLabel(section) }));
}

export function isCompany(value: string): value is FactCompany {
  return (FACT_COMPANIES as readonly string[]).includes(value);
}

export function isKind(value: string): value is FactKind {
  return (FACT_KINDS as readonly string[]).includes(value);
}

export function isSection(value: string): value is Section {
  return (SECTIONS as readonly string[]).includes(value);
}

export function TextArea({
  id,
  label,
  value,
  maxLength,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  maxLength: number;
  onChange: (value: string) => void;
}) {
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        className={`${fieldClass} h-28 py-3`}
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export function TextField({
  id,
  label,
  value,
  maxLength,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  maxLength: number;
  onChange: (value: string) => void;
}) {
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
