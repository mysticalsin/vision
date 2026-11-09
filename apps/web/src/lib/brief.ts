import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Assumptions,
  BriefAuthor,
  BriefStatus,
  Estimate,
  Range,
  TemplateInput,
} from '@vision/core';
import { api, ApiError } from './api';
import { viewerBase } from './viewer';

// ------------------------------------------------------------------ types (mirror apps/api/src/brief-view.ts)

export interface BriefView {
  templateId: string;
  templateVersion: number;
  template: {
    title: string;
    version: number;
    summary: string;
    prompts: string[];
    inputs: TemplateInput[];
    validated: boolean;
  };
  /** `UNVALIDATED` until an owner validated the template. */
  label: string | null;
  status: BriefStatus;
  revision: number;
  assumptions: Assumptions;
  problem: string | null;
  impact: string | null;
  nextStep: string | null;
  estimate: Estimate[];
  proof: { title: string }[];
  illustrations: number;
  updatedAt: number;
  /** Viewers only learn the side; staff also see the name or address. */
  updatedBy: { role: BriefAuthor; name?: string | null };
  releasedAt: number | null;
  text: string;
}

export interface BriefTemplateSummary {
  id: string;
  version: number;
  title: string;
  summary: string;
  validated: boolean;
}

/** What either side saves: ranges by input key (absent = unknown) and the three texts. */
export interface BriefContent {
  assumptions: Record<string, Range>;
  problem: string | null;
  impact: string | null;
  nextStep: string | null;
}

/** A 409 from either side: someone else saved first, or the brief was released meanwhile. */
export const isBriefConflict = (err: unknown) => err instanceof ApiError && err.status === 409;

// ------------------------------------------------------------------ staff side

const staffKey = (shareId: string) => ['shares', 'brief', shareId] as const;

export const useShareBrief = (shareId: string) =>
  useQuery({
    queryKey: staffKey(shareId),
    queryFn: ({ signal }) =>
      api<{ brief: BriefView | null; templates: BriefTemplateSummary[] }>(
        `/api/shares/${encodeURIComponent(shareId)}/brief`,
        { signal },
      ),
  });

export function useSaveBrief(shareId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BriefContent & { templateId: string; revision: number }) =>
      api<{ brief: BriefView }>(`/api/shares/${encodeURIComponent(shareId)}/brief`, {
        method: 'PUT',
        body: input,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: staffKey(shareId) }),
    onError: (err) => {
      if (isBriefConflict(err)) void qc.invalidateQueries({ queryKey: staffKey(shareId) });
    },
  });
}

export function useBriefStatus(shareId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { status: 'with_buyer' | 'released'; revision: number }) =>
      api<{ brief: BriefView }>(`/api/shares/${encodeURIComponent(shareId)}/brief/status`, {
        method: 'POST',
        body: input,
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: staffKey(shareId) }),
  });
}

// ------------------------------------------------------------------ viewer side

const viewerKey = (token: string) => ['viewer', token, 'brief'] as const;

/** The brief the seller shared with this link, or null when there is none to show (404). */
export function useViewerBrief(token: string) {
  return useQuery({
    queryKey: viewerKey(token),
    queryFn: async () => {
      try {
        return (await api<{ brief: BriefView }>(`${viewerBase(token)}/brief`)).brief;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
    retry: false,
  });
}

export function useEditViewerBrief(token: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BriefContent & { revision: number }) =>
      api<{ brief: BriefView }>(`${viewerBase(token)}/brief`, { method: 'PUT', body: input }),
    onSuccess: (saved) => qc.setQueryData(viewerKey(token), saved.brief),
    onError: (err) => {
      if (isBriefConflict(err)) void qc.invalidateQueries({ queryKey: viewerKey(token) });
    },
  });
}

// ------------------------------------------------------------------ range fields

/** Text typed into a low and a high box. Both empty: unknown. One filled: that exact figure. */
export interface RangeText {
  low: string;
  high: string;
}

export function rangeTextOf(range: Range | undefined): RangeText {
  return range ? { low: String(range.low), high: String(range.high) } : { low: '', high: '' };
}

const number = (text: string): number | null | 'invalid' => {
  const t = text.trim().replace(/,/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : 'invalid';
};

/** The range typed, `null` when unknown, or the reason it cannot be used. */
export function parseRange(text: RangeText, max: number): Range | null | { error: string } {
  const low = number(text.low);
  const high = number(text.high);
  if (low === 'invalid' || high === 'invalid') return { error: 'Use a number of zero or more' };
  if (low === null && high === null) return null;
  const range = { low: low ?? (high as number), high: high ?? (low as number) };
  if (range.low > range.high) return { error: 'The low end is above the high end' };
  if (range.high > max) return { error: `At most ${max}` };
  return range;
}
