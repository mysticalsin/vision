import {
  FACT_SOURCE_MAX,
  FACT_SUBJECT_MAX,
  FACT_VALUE_MAX,
  SECTIONS,
  type Section,
} from '@vision/core';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  companyOptions,
  isCompany,
  isKind,
  isSection,
  kindOptions,
  sectionOptions,
  SelectField,
  TextArea,
  TextField,
} from '@/components/facts/FactFields';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import { useMe } from '@/lib/auth';
import { dayToEpoch, saveFailure, useCreateFact } from '@/lib/facts';

function firstOwner(sections: readonly string[] | undefined): Section {
  const held = new Set(sections ?? []);
  return (
    SECTIONS.find((section) => held.has(section) && section.startsWith('bid.')) ?? 'bid.qualify'
  );
}

/** Create one company fact. */
export default function FactNewPage() {
  const me = useMe();
  const create = useCreateFact();
  const navigate = useNavigate();
  const [company, setCompany] = useState('mantu');
  const [kind, setKind] = useState('fact');
  const [subject, setSubject] = useState('');
  const [value, setValue] = useState('');
  const [source, setSource] = useState('');
  const [owner, setOwner] = useState<string | null>(null);
  const [day, setDay] = useState('');
  const [error, setError] = useState('');
  const ownerSection = owner ?? firstOwner(me.data?.sections);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!isCompany(company) || !isKind(kind) || !isSection(ownerSection)) return;
    const reviewDueAt = dayToEpoch(day);
    if (reviewDueAt === null) {
      setError('A review date is required');
      return;
    }
    setError('');
    create.mutate(
      { company, kind, subject, value, source, ownerSection, reviewDueAt },
      {
        onSuccess: (result) => {
          void navigate(`/bids/facts/${result.data.id}`);
        },
        onError: (err) => {
          setError(saveFailure(err));
        },
      },
    );
  };

  return (
    <>
      <PageHeader title="New fact" />
      <form data-testid="fact-form" className="grid min-w-0 max-w-3xl gap-4" onSubmit={onSubmit}>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <SelectField
            id="fact-company"
            label="Company"
            value={company}
            options={companyOptions()}
            onChange={setCompany}
          />
          <SelectField
            id="fact-kind"
            label="Kind"
            value={kind}
            options={kindOptions()}
            onChange={setKind}
          />
        </div>
        <TextField
          id="fact-subject"
          label="Subject"
          maxLength={FACT_SUBJECT_MAX}
          value={subject}
          onChange={setSubject}
        />
        <TextArea
          id="fact-value"
          label="Value"
          maxLength={FACT_VALUE_MAX}
          value={value}
          onChange={setValue}
        />
        <TextArea
          id="fact-source"
          label="Source"
          maxLength={FACT_SOURCE_MAX}
          value={source}
          onChange={setSource}
        />
        <SelectField
          id="fact-owner"
          label="Owner"
          value={ownerSection}
          options={sectionOptions()}
          onChange={setOwner}
        />
        <div className="min-w-0">
          <Label htmlFor="fact-review">Review due</Label>
          <input
            id="fact-review"
            type="date"
            required
            value={day}
            onChange={(event) => setDay(event.target.value)}
            className="h-12 w-full min-w-0 max-w-full rounded-xl border border-input bg-card px-4 text-base text-foreground"
          />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" loading={create.isPending}>
            Save
          </Button>
          <Button asChild variant="secondary">
            <Link to="/bids/facts">Company facts</Link>
          </Button>
        </div>
      </form>
    </>
  );
}
