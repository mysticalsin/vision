import {
  bidPastWork,
  pastWorkText,
  spotlightAvailability,
  type BidPastWork,
  type SpotlightAvailability,
} from '@vision/core';
import { connections } from '@vision/db';
import type { AppDeps } from '../deps.js';

/**
 * Past work for one company.
 * A client on `deps.spotlight` is the only caller. A saved connection with no
 * client stays on the local sample and does not pretend the call succeeded.
 */
export async function pastWorkFor(deps: AppDeps, company: string): Promise<BidPastWork> {
  const client = deps.spotlight ?? null;
  let availability: SpotlightAvailability = 'absent';
  if (!client) {
    try {
      const rows = await connections.listConnections(deps.db);
      availability = spotlightAvailability(rows);
    } catch {
      availability = 'absent';
    }
  }
  return bidPastWork(client, company, availability);
}

export { pastWorkText };
