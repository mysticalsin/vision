/**
 * The written answer. One bid, three shapes: a page, slides, and a document.
 * The words come from the filled fields. No model is called.
 */

import { FACT_COMPANY_LABEL, type FactCompany } from '../facts/register.js';
import { PROPOSAL_FIELDS } from './fill.js';

export interface ProposalSection {
  id: string;
  label: string;
  value: string;
}

export interface ProposalMedia {
  id: string;
  kind: 'image' | 'video';
  name: string;
}

/** Colours for a landing document. Absent on a bid answer and on an anonymized page. */
export interface ProposalTheme {
  /** Page ground, `#RRGGBB`. */
  background: string;
  /** The single highlight, `#RRGGBB`. */
  highlight: string;
  /** Body type, `#RRGGBB`. */
  ink: string;
}

export interface ProposalDocument {
  title: string;
  companyLabel: string;
  sections: ProposalSection[];
  images: ProposalMedia[];
  videos: ProposalMedia[];
  theme?: ProposalTheme;
}

export type AnswerBlock = 'open' | 'media' | 'review' | 'ready';

/** Why the three answers are still closed. Null when they can be opened. */
export function answerPendingMessage(block: AnswerBlock): string | null {
  if (block === 'open') return 'A field is still open';
  if (block === 'media') return 'Add a picture and a video';
  if (block === 'review') return 'Review the answer first';
  return null;
}

/**
 * Open fields first, then a missing picture or video, then review.
 * Ready means every field is filled, a picture and a video are placed, and someone has reviewed it.
 * The landing page, the PowerPoint, and the Word file are written from the filled fields before that.
 */
export function answerBlock(input: {
  openFields: number;
  images: number;
  videos: number;
  reviewed: boolean;
}): AnswerBlock {
  if (input.openFields > 0) return 'open';
  if (input.images < 1 || input.videos < 1) return 'media';
  if (!input.reviewed) return 'review';
  return 'ready';
}

export function assembleProposal(input: {
  title: string;
  company: FactCompany;
  fields: readonly { id: string; label: string; status: 'filled' | 'empty'; value: string }[];
  media: readonly ProposalMedia[];
  /** Past work already chosen. Empty means the proposal has none. */
  pastWork?: string;
}): ProposalDocument {
  const rank = new Map(PROPOSAL_FIELDS.map((field, index) => [field.id, index]));
  const sections = input.fields
    .filter((field) => field.status === 'filled' && field.value.trim() !== '')
    .slice()
    .sort(
      (a, b) =>
        (rank.get(a.id) ?? PROPOSAL_FIELDS.length) - (rank.get(b.id) ?? PROPOSAL_FIELDS.length),
    )
    .map((field) => ({ id: field.id, label: field.label, value: field.value.trim() }));
  const past = input.pastWork?.trim() ?? '';
  if (past !== '') sections.push({ id: 'past_work', label: 'Past work', value: past });
  return {
    title: input.title,
    companyLabel: FACT_COMPANY_LABEL[input.company],
    sections,
    images: input.media.filter((item) => item.kind === 'image'),
    videos: input.media.filter((item) => item.kind === 'video'),
  };
}

/** The filled words, in template order. Pictures and videos stay in the office files. */
export function proposalText(doc: ProposalDocument): string {
  const lines = [doc.title, doc.companyLabel, ''];
  for (const section of doc.sections) {
    lines.push(section.label, section.value, '');
  }
  return lines.join('\n');
}
