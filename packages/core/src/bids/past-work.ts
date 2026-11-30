/**
 * Past work for a proposal.
 * Spotlight Rev is called only when a real client is passed in. This module
 * does not construct a client, and it does not invent a host or a token.
 * With no client, the proposal uses the typed local sample and says so.
 */

import {
  landingSourceNote,
  localSampleSource,
  storySource,
  type SpotlightRevClient,
} from '../stories/landing.js';
import { BID_TITLE_MAX } from './fill.js';

export type PastWorkOrigin = 'local-sample' | 'spotlight-rev';

/** How a saved MCP row relates to a client this process can call. */
export type SpotlightAvailability = 'absent' | 'not_connected' | 'unwired';

export interface BidPastWork {
  origin: PastWorkOrigin;
  note: string;
  title: string;
  summary: string;
  work: readonly string[];
}

const LOCAL_NOTE = landingSourceNote('local-sample');
const SPOTLIGHT_NOTE = landingSourceNote('spotlight-rev');
const EMPTY_NOTE =
  'Spotlight Rev did not return work for this bid. The proposal uses the local sample.';
const UNWIRED_NOTE =
  'Spotlight Rev is saved as a connection, and this pipeline has no client for it yet. Nothing was pulled. The proposal uses the local sample.';

const SPOTLIGHT_NAME = /spotlight\s*rev/i;

/** A title for a dropped file. The extension is dropped. An empty name becomes "Proposal". */
export function titleFromFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const raw = dot > 0 ? base.slice(0, dot) : dot < 0 ? base : '';
  const stem = raw.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const title = stem === '' ? 'Proposal' : stem;
  return title.slice(0, BID_TITLE_MAX);
}

/**
 * A connection whose name is Spotlight Rev. Status is the only signal used.
 * A URL on the row is ignored here, because this function does not call it.
 */
export function spotlightAvailability(
  rows: readonly { name: string; status: string }[],
): SpotlightAvailability {
  const row = rows.find((item) => SPOTLIGHT_NAME.test(item.name));
  if (!row) return 'absent';
  if (row.status !== 'connected') return 'not_connected';
  return 'unwired';
}

function localPast(company: string): BidPastWork {
  const page = localSampleSource.peek(company);
  return {
    origin: 'local-sample',
    note: LOCAL_NOTE,
    title: page?.story.title ?? '',
    summary: page?.story.summary ?? '',
    work: page?.work ?? [],
  };
}

function withNote(company: string, note: string): BidPastWork {
  return { ...localPast(company), note };
}

/**
 * Asks Spotlight Rev when `client` is set. A thrown call or an empty answer
 * stays on the local sample and does not claim a pull. No client means the
 * local sample, including when a connection row exists but nothing here can call it.
 */
export async function bidPastWork(
  client: SpotlightRevClient | null,
  company: string,
  availability: SpotlightAvailability = 'absent',
): Promise<BidPastWork> {
  if (!client) {
    if (availability === 'unwired') return withNote(company, UNWIRED_NOTE);
    return localPast(company);
  }
  try {
    const page = await storySource(client).landing(company);
    if (!page || page.origin !== 'spotlight-rev' || page.story.title.trim() === '') {
      return withNote(company, EMPTY_NOTE);
    }
    return {
      origin: 'spotlight-rev',
      note: SPOTLIGHT_NOTE,
      title: page.story.title,
      summary: page.story.summary,
      work: page.work,
    };
  } catch {
    return withNote(company, EMPTY_NOTE);
  }
}

/** The words a proposal can cite for past work, including the source sentence. */
export function pastWorkText(work: BidPastWork): string {
  return [work.note, work.title, work.summary, ...work.work]
    .filter((line) => line.trim() !== '')
    .join('\n');
}
