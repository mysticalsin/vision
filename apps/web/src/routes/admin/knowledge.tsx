import { CONFIDENTIALITY, DATA_SOURCES, KNOWLEDGE_KINDS } from '@vision/core';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { KnowledgeText } from '@/components/admin/KnowledgeText';
import { KnowledgeUpload } from '@/components/admin/KnowledgeUpload';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { useKnowledgeItems, useKnowledgeSearch, type KnowledgeUploadFields } from '@/lib/knowledge';

const fieldClass =
  'h-12 w-full min-w-0 max-w-full rounded-xl border border-input bg-card px-4 text-base text-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

function words(value: string): string {
  return value.replaceAll('_', ' ');
}

function SelectField({
  id,
  label,
  value,
  options,
  onChange,
  blank = false,
  blankLabel,
  required = false,
}: {
  id: string;
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  blank?: boolean;
  blankLabel?: string;
  required?: boolean;
}) {
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        className={fieldClass}
        value={value}
        required={required}
        onChange={(event) => onChange(event.target.value)}
      >
        {blank ? <option value="">Any</option> : null}
        {blankLabel ? <option value="">{blankLabel}</option> : null}
        {options.map((option) => (
          <option key={option} value={option}>
            {words(option)}
          </option>
        ))}
      </select>
    </div>
  );
}

const EMPTY: KnowledgeUploadFields = {
  title: '',
  kind: 'proposal',
  label: 'sales_knowledge',
  confidentiality: '',
  region: '',
  client: '',
  sector: '',
  year: '',
};

// Loaded only for the recognition check. A normal build leaves this branch out.
if (import.meta.env.VITE_OCR_BENCH === '1') {
  void import('@/lib/ocr/bench-hook').then((mod) => mod.attachOcrBench());
}

/** Upload, list and search. The section is labelled Knowledge. */
export default function KnowledgePage() {
  const items = useKnowledgeItems();
  const [fields, setFields] = useState(EMPTY);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [label, setLabel] = useState('');
  const [region, setRegion] = useState('');
  const [year, setYear] = useState('');
  const [submitted, setSubmitted] = useState<URLSearchParams | null>(null);
  const search = useKnowledgeSearch(submitted ?? new URLSearchParams(), submitted !== null);

  const set = (key: keyof KnowledgeUploadFields) => (value: string) =>
    setFields((current) => ({ ...current, [key]: value }));

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (kind) params.set('kind', kind);
    if (label) params.set('label', label);
    if (region.trim()) params.set('region', region.trim());
    if (year.trim()) params.set('year', year.trim());
    setSubmitted(params);
  };

  const hits = search.data?.data;

  return (
    <>
      <PageHeader title="Knowledge" />
      <div data-testid="knowledge-page" className="grid min-w-0 max-w-3xl gap-8">
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="min-w-0 sm:col-span-2">
            <Label htmlFor="knowledge-title">Title</Label>
            <Input
              id="knowledge-title"
              value={fields.title}
              onChange={(event) => set('title')(event.target.value)}
            />
          </div>
          <SelectField
            id="knowledge-kind"
            label="Kind"
            value={fields.kind}
            options={KNOWLEDGE_KINDS}
            onChange={set('kind')}
          />
          <SelectField
            id="knowledge-label"
            label="Label"
            value={fields.label}
            options={DATA_SOURCES}
            onChange={set('label')}
          />
          <SelectField
            id="knowledge-confidentiality"
            label="Confidentiality"
            value={fields.confidentiality}
            options={CONFIDENTIALITY}
            onChange={set('confidentiality')}
            blankLabel="Choose"
            required
          />
          <div className="min-w-0">
            <Label htmlFor="knowledge-region">Region</Label>
            <Input
              id="knowledge-region"
              value={fields.region}
              onChange={(event) => set('region')(event.target.value)}
            />
          </div>
          <div className="min-w-0">
            <Label htmlFor="knowledge-client">Client</Label>
            <Input
              id="knowledge-client"
              value={fields.client}
              onChange={(event) => set('client')(event.target.value)}
            />
          </div>
          <div className="min-w-0">
            <Label htmlFor="knowledge-sector">Sector</Label>
            <Input
              id="knowledge-sector"
              value={fields.sector}
              onChange={(event) => set('sector')(event.target.value)}
            />
          </div>
          <div className="min-w-0">
            <Label htmlFor="knowledge-year">Year</Label>
            <Input
              id="knowledge-year"
              inputMode="numeric"
              value={fields.year}
              onChange={(event) => set('year')(event.target.value)}
            />
          </div>
        </div>
        <KnowledgeUpload fields={fields} />

        <form onSubmit={onSearch} className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="knowledge-q">Search</Label>
            <Input
              id="knowledge-q"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <SelectField
            id="filter-kind"
            label="Search kind"
            value={kind}
            options={KNOWLEDGE_KINDS}
            onChange={setKind}
            blank
          />
          <SelectField
            id="filter-label"
            label="Search label"
            value={label}
            options={DATA_SOURCES}
            onChange={setLabel}
            blank
          />
          <div>
            <Label htmlFor="filter-region">Search region</Label>
            <Input
              id="filter-region"
              value={region}
              onChange={(event) => setRegion(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="filter-year">Search year</Label>
            <Input
              id="filter-year"
              inputMode="numeric"
              value={year}
              onChange={(event) => setYear(event.target.value)}
            />
          </div>
          <div className="flex gap-3 sm:col-span-2">
            <Button type="submit">Search</Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setQuery('');
                setKind('');
                setLabel('');
                setRegion('');
                setYear('');
                setSubmitted(null);
              }}
            >
              Clear
            </Button>
          </div>
        </form>

        {submitted ? (
          search.isError ? (
            <p className="text-danger" role="alert">
              Could not search
            </p>
          ) : search.isPending || search.isFetching ? (
            <p role="status">Loading</p>
          ) : !hits || hits.length === 0 ? (
            <p>No results</p>
          ) : (
            <ul className="grid gap-4">
              {hits.map((hit) => (
                <li
                  key={hit.location.chunkId}
                  className="rounded-3xl border border-border bg-card p-5"
                >
                  <h2 className="min-w-0 break-all text-lg">
                    <Link to={`/knowledge/${hit.item.id}`} className="text-heading">
                      {hit.item.title}
                    </Link>
                  </h2>
                  <div className="mt-3">
                    <KnowledgeText text={hit.text} />
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : items.isPending ? (
          <p role="status">Loading</p>
        ) : items.isError ? (
          <p className="text-danger" role="alert">
            Could not load
          </p>
        ) : (items.data?.data.length ?? 0) === 0 ? (
          <p>No items</p>
        ) : (
          <ul className="grid gap-3">
            {items.data?.data.map((item) => (
              <li key={item.id} className="min-w-0">
                <Link to={`/knowledge/${item.id}`} className="break-all text-lg text-heading">
                  {item.title}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
