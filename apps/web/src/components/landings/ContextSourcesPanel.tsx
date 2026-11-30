import { publicHttpsUrl, type LandingCustomer, type NewsItem } from '@vision/core';
import {
  BriefcaseBusiness,
  Building2,
  CalendarClock,
  FileText,
  FileUp,
  Globe,
  Plus,
  X,
} from 'lucide-react';
import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label } from '@/components/ui/input';

export interface StudioBidItem {
  id: string;
  title: string;
  company: LandingCustomer;
  updatedAt: number;
  coverage: { filled: number; total: number };
}

export interface StudioKnowledgeItem {
  id: string;
  title: string;
  kind: string;
  label: string;
  client: string | null;
  sector: string | null;
  year: number | null;
}

export interface StudioScreeningItem {
  id: string;
  title: string | null;
  createdAt: number;
  questionCount: number;
}

export interface StudioFactItem {
  id: string;
  company: LandingCustomer;
  kind: string;
  subject: string;
  value: string;
  source: string;
}

export interface UploadedPreviewFile {
  id: string;
  file: File;
  previewText: string;
}

export interface ContextSourcesPanelProps {
  customer: LandingCustomer;
  knowledge: readonly StudioKnowledgeItem[];
  bids: readonly StudioBidItem[];
  screenings: readonly StudioScreeningItem[];
  facts: readonly StudioFactItem[];
  files: readonly UploadedPreviewFile[];
  selectedKnowledgeIds: readonly string[];
  selectedBidId: string | null;
  selectedScreeningId: string | null;
  meetingNotes: string;
  includeCompanyFacts: boolean;
  news: readonly NewsItem[];
  onAddFiles: (nextFiles: File[]) => void;
  onRemoveFile: (fileId: string) => void;
  onChangeKnowledgeIds: (nextIds: string[]) => void;
  onChangeBidId: (bidId: string | null) => void;
  onChangeScreeningId: (screeningId: string | null) => void;
  onChangeMeetingNotes: (notes: string) => void;
  onChangeIncludeCompanyFacts: (include: boolean) => void;
  onChangeNews: (nextNews: NewsItem[]) => void;
}

type DockTab = 'documents' | 'proposals' | 'meetings' | 'facts';

const MAX_FILES = 5;
const MAX_KNOWLEDGE = 8;
const MAX_NEWS = 10;
const ACCEPTED_EXTENSIONS = '.pdf,.docx,.pptx,.txt,.md';

const notesAreaClass =
  'min-h-24 w-full rounded-xl border border-input bg-card px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted-foreground transition-[border-color,box-shadow] duration-150 focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Progressive-disclosure source dock with four focused tabs:
 * Documents & Files | Proposals | Meeting Notes | Facts & News.
 */
export function ContextSourcesPanel({
  customer,
  knowledge,
  bids,
  screenings,
  facts,
  files,
  selectedKnowledgeIds,
  selectedBidId,
  selectedScreeningId,
  meetingNotes,
  includeCompanyFacts,
  news,
  onAddFiles,
  onRemoveFile,
  onChangeKnowledgeIds,
  onChangeBidId,
  onChangeScreeningId,
  onChangeMeetingNotes,
  onChangeIncludeCompanyFacts,
  onChangeNews,
}: ContextSourcesPanelProps) {
  const [activeTab, setActiveTab] = useState<DockTab>('documents');
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState('');
  const [newsTitle, setNewsTitle] = useState('');
  const [newsUrl, setNewsUrl] = useState('');
  const [newsDate, setNewsDate] = useState('');
  const [newsError, setNewsError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const customerFacts = facts.filter((fact) => fact.company === customer);

  function acceptIncomingFiles(incoming: FileList | File[]) {
    const list = Array.from(incoming).filter((file) => file.size > 0);
    if (list.length === 0) return;
    const remaining = MAX_FILES - files.length;
    if (remaining <= 0) {
      setFileError(`Attach at most ${MAX_FILES} files.`);
      return;
    }
    const accepted = list.slice(0, remaining);
    if (list.length > remaining) {
      setFileError(
        `Only the first ${remaining} file${remaining === 1 ? '' : 's'} were added (limit ${MAX_FILES}).`,
      );
    } else {
      setFileError('');
    }
    onAddFiles(accepted);
  }

  function onFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) {
      acceptIncomingFiles(event.target.files);
    }
    event.target.value = '';
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files) {
      acceptIncomingFiles(event.dataTransfer.files);
    }
  }

  function toggleKnowledge(id: string) {
    if (selectedKnowledgeIds.includes(id)) {
      onChangeKnowledgeIds(selectedKnowledgeIds.filter((item) => item !== id));
      return;
    }
    if (selectedKnowledgeIds.length >= MAX_KNOWLEDGE) return;
    onChangeKnowledgeIds([...selectedKnowledgeIds, id]);
  }

  function addNewsItem() {
    setNewsError('');
    if (news.length >= MAX_NEWS) {
      setNewsError(`Add at most ${MAX_NEWS} verified news links.`);
      return;
    }
    const title = newsTitle.trim();
    const safeUrl = publicHttpsUrl(newsUrl.trim());
    if (title === '') {
      setNewsError('Enter a headline for the news link.');
      return;
    }
    if (!safeUrl) {
      setNewsError('Enter a valid public https:// URL.');
      return;
    }
    if (news.some((item) => item.url === safeUrl)) {
      setNewsError('That news link is already attached.');
      return;
    }
    onChangeNews([...news, { title, url: safeUrl, published: newsDate.trim() }]);
    setNewsTitle('');
    setNewsUrl('');
    setNewsDate('');
  }

  const docsCount = files.length + selectedKnowledgeIds.length;
  const proposalsCount = selectedBidId ? 1 : 0;
  const meetingsCount = (selectedScreeningId ? 1 : 0) + (meetingNotes.trim() !== '' ? 1 : 0);
  const factsCount = (includeCompanyFacts && customerFacts.length > 0 ? 1 : 0) + news.length;

  const tabs: readonly {
    id: DockTab;
    label: string;
    count: number;
    icon: typeof FileText;
  }[] = [
    { id: 'documents', label: 'Documents & Files', count: docsCount, icon: FileText },
    { id: 'proposals', label: 'Proposals', count: proposalsCount, icon: BriefcaseBusiness },
    { id: 'meetings', label: 'Meeting Notes', count: meetingsCount, icon: CalendarClock },
    { id: 'facts', label: 'Facts & News', count: factsCount, icon: Globe },
  ];

  return (
    <div className="studio-panel" role="group" aria-labelledby="studio-sources-heading">
      <div className="studio-panel-head">
        <div>
          <h3 id="studio-sources-heading" className="studio-panel-title">
            Grounding sources
          </h3>
          <p className="studio-panel-subtitle">
            Attach files, proposals, screening notes, verified facts, and confirmed press links.
          </p>
        </div>
      </div>

      <div className="studio-dock">
        <div className="studio-dock-tabs" role="tablist" aria-label="Briefing source categories">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`studio-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`studio-panel-${tab.id}`}
                className="studio-dock-tab"
                data-active={active ? 'true' : 'false'}
                onClick={() => setActiveTab(tab.id)}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.count > 0 ? (
                  <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[11px] font-semibold text-heading tabular-nums">
                    {tab.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Tab 1: Documents & Files */}
        {activeTab === 'documents' ? (
          <div
            id="studio-panel-documents"
            role="tabpanel"
            aria-labelledby="studio-tab-documents"
            className="studio-dock-body"
          >
            <div
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={
                dragging
                  ? 'grid gap-3 rounded-2xl border-2 border-dashed border-primary bg-accent/60 px-4 py-5 text-center transition-colors'
                  : 'grid gap-3 rounded-2xl border border-dashed border-input bg-background/60 px-4 py-5 text-center transition-colors'
              }
            >
              <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-accent text-accent-foreground">
                <FileUp size={18} aria-hidden="true" />
              </div>
              <div className="grid gap-1">
                <p className="text-sm font-medium text-heading">
                  Drop briefing files here or browse
                </p>
                <p className="text-xs text-muted-foreground">
                  PDF, Word (.docx), PowerPoint (.pptx), Markdown, or plain text — up to {MAX_FILES}{' '}
                  files.
                </p>
              </div>
              <div className="flex justify-center">
                <input
                  ref={fileInputRef}
                  id="studio-source-files"
                  type="file"
                  multiple
                  accept={ACCEPTED_EXTENSIONS}
                  aria-label="Upload briefing documents"
                  className="sr-only"
                  onChange={onFileInputChange}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={files.length >= MAX_FILES}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose files
                </Button>
              </div>
            </div>

            {fileError ? (
              <p role="alert" className="text-xs text-danger">
                {fileError}
              </p>
            ) : null}

            {files.length > 0 ? (
              <ul className="studio-source-list" aria-label="Attached files">
                {files.map((item) => (
                  <li key={item.id} className="studio-source-chip" data-selected="true">
                    <FileText size={13} aria-hidden="true" />
                    <span className="max-w-[14rem] truncate">{item.file.name}</span>
                    <span className="text-[11px] opacity-75">{formatBytes(item.file.size)}</span>
                    <button
                      type="button"
                      className="inline-flex rounded-full p-0.5 hover:bg-black/10"
                      aria-label={`Remove file ${item.file.name}`}
                      onClick={() => onRemoveFile(item.id)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="grid gap-2 pt-1">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Vision Knowledge Library ({selectedKnowledgeIds.length}/{MAX_KNOWLEDGE})
              </p>
              {knowledge.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No knowledge documents available in this workspace yet.
                </p>
              ) : (
                <ul className="studio-source-list">
                  {knowledge.map((item) => {
                    const selected = selectedKnowledgeIds.includes(item.id);
                    const limitReached = !selected && selectedKnowledgeIds.length >= MAX_KNOWLEDGE;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="studio-source-chip cursor-pointer transition-colors disabled:opacity-50"
                          data-selected={selected ? 'true' : 'false'}
                          aria-pressed={selected}
                          disabled={limitReached}
                          onClick={() => toggleKnowledge(item.id)}
                        >
                          <FileText size={12} aria-hidden="true" />
                          <span className="max-w-[15rem] truncate">{item.title}</span>
                          {item.sector ? (
                            <span className="text-[11px] opacity-75">{item.sector}</span>
                          ) : item.year ? (
                            <span className="text-[11px] opacity-75">{item.year}</span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        ) : null}

        {/* Tab 2: Proposals */}
        {activeTab === 'proposals' ? (
          <div
            id="studio-panel-proposals"
            role="tabpanel"
            aria-labelledby="studio-tab-proposals"
            className="studio-dock-body"
          >
            {bids.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border bg-background/60 px-4 py-4 text-xs text-muted-foreground">
                No Bid Pipeline proposals saved yet. You can still paste proposal scope into
                Customer context or upload a proposal file.
              </p>
            ) : (
              <div className="grid gap-2">
                {selectedBidId ? (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      className="text-xs font-medium text-muted-foreground underline underline-offset-2 hover:text-heading"
                      onClick={() => onChangeBidId(null)}
                    >
                      Detach proposal
                    </button>
                  </div>
                ) : null}
                <ul className="m-0 grid list-none gap-2 p-0">
                  {bids.map((bid) => {
                    const selected = selectedBidId === bid.id;
                    return (
                      <li key={bid.id}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => onChangeBidId(selected ? null : bid.id)}
                          className={
                            selected
                              ? 'flex w-full items-center justify-between gap-3 rounded-xl border border-primary bg-accent px-3.5 py-2.5 text-left transition-colors'
                              : 'flex w-full items-center justify-between gap-3 rounded-xl border border-border bg-background px-3.5 py-2.5 text-left transition-colors hover:border-primary'
                          }
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-heading">
                              {bid.title}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {bid.company === 'mantu' ? 'Mantu' : 'Amaris'} · {bid.coverage.filled}{' '}
                              of {bid.coverage.total} sections filled
                            </p>
                          </div>
                          <span className="shrink-0 rounded-full bg-card px-2.5 py-0.5 text-xs font-semibold text-heading">
                            {selected ? 'Attached' : 'Attach'}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        ) : null}

        {/* Tab 3: Meeting Notes */}
        {activeTab === 'meetings' ? (
          <div
            id="studio-panel-meetings"
            role="tabpanel"
            aria-labelledby="studio-tab-meetings"
            className="studio-dock-body"
          >
            {screenings.length > 0 ? (
              <div className="grid gap-2">
                <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  Vision Screening Meeting Brief
                </p>
                <ul className="studio-source-list">
                  {screenings.map((screening) => {
                    const selected = selectedScreeningId === screening.id;
                    const label = screening.title?.trim() || 'Screening room';
                    return (
                      <li key={screening.id}>
                        <button
                          type="button"
                          className="studio-source-chip cursor-pointer transition-colors"
                          data-selected={selected ? 'true' : 'false'}
                          aria-pressed={selected}
                          onClick={() => onChangeScreeningId(selected ? null : screening.id)}
                        >
                          <CalendarClock size={12} aria-hidden="true" />
                          <span className="max-w-[14rem] truncate">{label}</span>
                          <span className="text-[11px] opacity-75 tabular-nums">
                            {screening.questionCount}{' '}
                            {screening.questionCount === 1 ? 'question' : 'questions'}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            <div>
              <Label htmlFor="studio-meeting-notes">Meeting notes &amp; open actions</Label>
              <textarea
                id="studio-meeting-notes"
                aria-label="Meeting notes"
                className={notesAreaClass}
                placeholder={
                  'Claire: Confirm regional data residency before phase 2?\nMarc: Agreed on biweekly steering review.'
                }
                value={meetingNotes}
                onChange={(event) => onChangeMeetingNotes(event.target.value)}
              />
              <p className="mt-1.5 text-xs text-muted-foreground">
                One point per line. Prefix with an owner name (e.g. &ldquo;Claire: …&rdquo;) or end
                with a question mark to classify open items automatically.
              </p>
            </div>
          </div>
        ) : null}

        {/* Tab 4: Facts & News */}
        {activeTab === 'facts' ? (
          <div
            id="studio-panel-facts"
            role="tabpanel"
            aria-labelledby="studio-tab-facts"
            className="studio-dock-body"
          >
            <div className="flex items-start justify-between gap-4 rounded-xl border border-border bg-background px-3.5 py-3">
              <div className="min-w-0">
                <label
                  htmlFor="studio-include-facts"
                  className="flex items-center gap-1.5 text-sm font-medium text-heading"
                >
                  <Building2 size={14} aria-hidden="true" />
                  <span>Include verified company facts</span>
                </label>
                <p className="mt-1 text-xs text-muted-foreground">
                  {customerFacts.length > 0
                    ? `${customerFacts.length} confirmed ${customer === 'mantu' ? 'Mantu' : 'Amaris'} ${customerFacts.length === 1 ? 'fact' : 'facts'} ready to ground figures and copy.`
                    : 'Automatically pulls verified register facts for the chosen customer when available.'}
                </p>
              </div>
              <Checkbox
                id="studio-include-facts"
                aria-label="Include verified company facts"
                checked={includeCompanyFacts}
                onCheckedChange={(checked) => onChangeIncludeCompanyFacts(checked === true)}
              />
            </div>

            {includeCompanyFacts && customerFacts.length > 0 ? (
              <ul className="m-0 grid list-none gap-1.5 p-0">
                {customerFacts.slice(0, 4).map((fact) => (
                  <li
                    key={fact.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-muted/60 px-3 py-1.5 text-xs"
                  >
                    <span className="font-semibold text-heading">{fact.subject}</span>
                    <span className="text-muted-foreground">{fact.value}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="grid gap-3 border-t border-border pt-3">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Confirmed HTTPS News Links ({news.length}/{MAX_NEWS})
              </p>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <Label htmlFor="studio-news-title">News headline</Label>
                  <Input
                    id="studio-news-title"
                    value={newsTitle}
                    placeholder="European freight milestone"
                    className="h-10 text-sm"
                    onChange={(event) => setNewsTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addNewsItem();
                      }
                    }}
                  />
                </div>
                <div>
                  <Label htmlFor="studio-news-url">HTTPS address</Label>
                  <Input
                    id="studio-news-url"
                    type="url"
                    value={newsUrl}
                    placeholder="https://example.com/article"
                    className="h-10 text-sm"
                    onChange={(event) => setNewsUrl(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addNewsItem();
                      }
                    }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-2.5">
                <div className="min-w-[10rem] flex-1">
                  <Label htmlFor="studio-news-date">Published date (optional)</Label>
                  <Input
                    id="studio-news-date"
                    value={newsDate}
                    placeholder="2026-10-18"
                    className="h-10 text-sm"
                    onChange={(event) => setNewsDate(event.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={addNewsItem}
                  disabled={news.length >= MAX_NEWS}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>Add news link</span>
                </Button>
              </div>

              {newsError ? (
                <p role="alert" className="text-xs text-danger">
                  {newsError}
                </p>
              ) : null}

              {news.length > 0 ? (
                <ul className="studio-source-list" aria-label="Confirmed news links">
                  {news.map((item) => (
                    <li key={item.url} className="studio-source-chip" data-selected="true">
                      <Globe size={12} aria-hidden="true" />
                      <span className="max-w-[15rem] truncate">{item.title}</span>
                      <button
                        type="button"
                        className="inline-flex rounded-full p-0.5 hover:bg-black/10"
                        aria-label={`Remove news link ${item.title}`}
                        onClick={() => onChangeNews(news.filter((entry) => entry.url !== item.url))}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
