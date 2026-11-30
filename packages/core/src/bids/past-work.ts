/**
 * Past work for a proposal.
 * Spotlight Ref is called from the bid route, and only for a saved connection.
 * This module does not choose a host or a token.
 * With no citations, the proposal uses the typed local sample and says nothing was pulled.
 */

import {
  landingSourceNote,
  localSampleSource,
  playableVideoSrc,
  storySource,
  type SpotlightRevClient,
} from '../stories/landing.js';
import { BID_TITLE_MAX } from './fill.js';
import { SPOTLIGHT_CONNECTION_NAME, citationLines } from './spotlight-ref.js';

export type PastWorkOrigin = 'local-sample' | 'spotlight-rev';

/** How a saved MCP row relates to a call this process can make. */
export type SpotlightAvailability = 'absent' | 'not_connected' | 'unwired' | 'not_pulled';

export interface BidPastWork {
  origin: PastWorkOrigin;
  note: string;
  title: string;
  summary: string;
  work: readonly string[];
}

const LOCAL_NOTE = landingSourceNote('local-sample');
const SPOTLIGHT_NOTE = landingSourceNote('spotlight-rev');
const NOTHING_PULLED_NOTE = 'Nothing was pulled. The proposal uses the local sample.';
const CITATION_NOTE = 'These citations were pulled from Spotlight Ref.';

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
 * A connection whose name is Spotlight Ref or Spotlight Rev.
 * Status is the only signal used. A URL on the row is ignored here.
 */
export function spotlightAvailability(
  rows: readonly { name: string; status: string }[],
): SpotlightAvailability {
  const row = rows.find((item) => SPOTLIGHT_CONNECTION_NAME.test(item.name));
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
 * Asks an injected client when one is set. A story is past work only when it
 * includes a real video src. Anything else stays on the local sample and does
 * not claim a pull.
 */
export async function bidPastWork(
  client: SpotlightRevClient | null,
  company: string,
  availability: SpotlightAvailability = 'absent',
): Promise<BidPastWork> {
  if (!client) {
    if (availability === 'unwired' || availability === 'not_pulled') {
      return withNote(company, NOTHING_PULLED_NOTE);
    }
    return localPast(company);
  }
  try {
    const page = await storySource(client).landing(company);
    if (!page || page.origin !== 'spotlight-rev' || page.story.title.trim() === '') {
      return withNote(company, NOTHING_PULLED_NOTE);
    }
    if (playableVideoSrc(page.video.src) === null) return withNote(company, NOTHING_PULLED_NOTE);
    return {
      origin: 'spotlight-rev',
      note: SPOTLIGHT_NOTE,
      title: page.story.title,
      summary: page.story.summary,
      work: page.work,
    };
  } catch {
    return withNote(company, NOTHING_PULLED_NOTE);
  }
}

/**
 * One citation per Spotlight Ref reference. Title and description only.
 * An empty list stays on the local sample and does not claim a pull.
 */
export function citedPastWork(
  company: string,
  references: readonly { title: string; description: string | null }[],
): BidPastWork {
  const lines = citationLines(references);
  if (lines.length === 0) return withNote(company, NOTHING_PULLED_NOTE);
  const first = references.find((reference) => reference.title.trim() !== '');
  const summary = (first?.description ?? '').replace(/\s+/g, ' ').trim();
  return {
    origin: 'spotlight-rev',
    note: CITATION_NOTE,
    title: (first?.title ?? '').replace(/\s+/g, ' ').trim(),
    summary,
    work: lines,
  };
}

/** The words a proposal can cite for past work, including the source sentence. */
export function pastWorkText(work: BidPastWork): string {
  return [work.note, work.title, work.summary, ...work.work]
    .filter((line) => line.trim() !== '')
    .join('\n');
}
