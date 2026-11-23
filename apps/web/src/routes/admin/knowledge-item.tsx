import { CONFIDENTIALITY, CONFIDENTIALITY_LABEL, LOW_OCR_CONFIDENCE } from '@vision/core';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { KnowledgeText } from '@/components/admin/KnowledgeText';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { formatDateTimeWithZone } from '@/lib/format';
import {
  lowPageSentence,
  useDeleteKnowledge,
  useKnowledgeItem,
  useUpdateKnowledgeConfidentiality,
} from '@/lib/knowledge';

function Row({ label, value }: { label: string; value: string }) {
  if (value.trim() === '') return null;
  return (
    <>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-base break-words">{value}</dd>
    </>
  );
}

/** One knowledge item: provenance, and the extracted text as text. */
export default function KnowledgeItemPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const query = useKnowledgeItem(id);
  const remove = useDeleteKnowledge();
  const update = useUpdateKnowledgeConfidentiality(id);
  const [confirm, setConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [confidentiality, setConfidentiality] = useState('internal');
  const [saveError, setSaveError] = useState('');
  const item = query.data?.data;

  useEffect(() => {
    if (item) setConfidentiality(item.confidentiality);
  }, [item]);

  const ocr = item?.provenance.locator.ocr;
  const low = ocr?.pages.filter((page) => page.confidence < LOW_OCR_CONFIDENCE) ?? [];

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-4">
        <ol className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <li>
            <Link to="/knowledge" className="text-link">
              Knowledge
            </Link>
          </li>
          <li className="text-muted-foreground" aria-hidden="true">
            /
          </li>
          <li className="min-w-0 truncate">{item?.title ?? ''}</li>
        </ol>
      </nav>
      <PageHeader
        title={item?.title ?? 'Knowledge'}
        actions={
          item ? (
            <Button
              variant="danger"
              onClick={() => {
                setDeleteError(null);
                setConfirm(true);
              }}
            >
              Delete
            </Button>
          ) : null
        }
      />
      {query.isPending ? <p>Loading</p> : null}
      {query.isError ? <p className="text-danger">Not found</p> : null}
      {item ? (
        <div className="grid max-w-3xl gap-8">
          <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-2">
            <Row label="Kind" value={item.kind.replaceAll('_', ' ')} />
            <Row label="Label" value={item.label.replaceAll('_', ' ')} />
            <Row label="Region" value={item.region ?? ''} />
            <Row label="Client" value={item.client ?? ''} />
            <Row label="Sector" value={item.sector ?? ''} />
            <Row label="Year" value={item.year === null ? '' : String(item.year)} />
            <Row label="Source" value={item.provenance.sourceId} />
            <Row label="Adapter" value={item.provenance.adapter} />
            <Row label="Author" value={item.provenance.author ?? ''} />
            <Row label="Retrieved" value={formatDateTimeWithZone(item.provenance.retrievedAt)} />
            <Row label="Hash" value={item.provenance.contentSha256} />
            {ocr ? <Row label="Text" value="OCR" /> : null}
            {ocr ? <Row label="Confidence" value={String(ocr.confidence)} /> : null}
            {ocr?.language ? (
              <Row
                label="Language"
                value={ocr.script ? `${ocr.script}, ${ocr.language}` : ocr.language}
              />
            ) : null}
            {ocr && ocr.language === null ? (
              <Row label="Language" value="Language not detected" />
            ) : null}
            {ocr?.low && low.length > 0 ? (
              <p>{lowPageSentence(low.map((page) => page.page))}</p>
            ) : null}
          </dl>
          <form
            className="grid max-w-sm gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setSaveError('');
              update.mutate(confidentiality, {
                onError: (err) =>
                  setSaveError(err instanceof ApiError ? err.message : 'Could not save'),
              });
            }}
          >
            <div>
              <Label htmlFor="item-confidentiality">Confidentiality</Label>
              <select
                id="item-confidentiality"
                className="h-12 w-full min-w-0 rounded-xl border border-input bg-card px-4 text-base text-foreground"
                value={confidentiality}
                onChange={(event) => setConfidentiality(event.target.value)}
              >
                {CONFIDENTIALITY.map((option) => (
                  <option key={option} value={option}>
                    {CONFIDENTIALITY_LABEL[option]}
                  </option>
                ))}
              </select>
            </div>
            {saveError ? <p className="text-danger">{saveError}</p> : null}
            <div>
              <Button type="submit" disabled={update.isPending}>
                Save
              </Button>
            </div>
          </form>
          <KnowledgeText text={query.data?.preview ?? ''} />
          <ConfirmDialog
            open={confirm}
            onOpenChange={(open) => {
              if (!open) setDeleteError(null);
              setConfirm(open);
            }}
            title="Delete"
            description={item.title}
            confirmLabel="Delete this item"
            danger
            pending={remove.isPending}
            error={deleteError}
            onConfirm={() => {
              setDeleteError(null);
              remove.mutate(item.id, {
                onSuccess: () => navigate('/knowledge'),
                onError: (err) =>
                  setDeleteError(
                    err instanceof ApiError ? err.message : 'Could not delete this item',
                  ),
              });
            }}
          />
        </div>
      ) : null}
    </>
  );
}
