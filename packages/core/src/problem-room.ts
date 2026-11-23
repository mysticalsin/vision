import type { RightsVerdict } from './rooms.js';

/** One assumption the template names. The range is inclusive. */
export interface RoomAssumption {
  id: string;
  name: string;
  unit: string;
  min: number;
  max: number;
}

export interface RoomTemplate {
  name: string;
  statement: string;
  synthetic: boolean;
  status: 'draft' | 'approved';
  assumptions: readonly RoomAssumption[];
}

export interface RoomProof {
  videoId: string;
  synthetic: boolean;
  caveats: string | null;
  verdict: RightsVerdict;
}

export type AssembledRoom =
  | {
      available: true;
      evidence: true;
      statement: string;
      caveats: string | null;
      assumptions: readonly RoomAssumption[];
    }
  | { available: false; evidence: false; reason: 'unavailable' | 'not_evidence' };

/**
 * A room is shown only when an approved synthetic template is bound to a synthetic proof whose
 * rights verdict has no block and whose status is cleared. Illustrative is not cleared.
 * A later block hides the room as evidence. This does not invent a second rights decision.
 */
export function assembleRoom(
  template: RoomTemplate | null,
  proof: RoomProof | null,
): AssembledRoom {
  if (
    template === null ||
    template.status !== 'approved' ||
    !template.synthetic ||
    proof === null ||
    !proof.synthetic
  ) {
    return { available: false, evidence: false, reason: 'unavailable' };
  }
  const cleared =
    proof.verdict.status === 'cleared' &&
    proof.verdict.block === null &&
    !proof.verdict.illustrative;
  if (!cleared) return { available: false, evidence: false, reason: 'not_evidence' };
  return {
    available: true,
    evidence: true,
    statement: template.statement,
    caveats: proof.caveats,
    assumptions: template.assumptions,
  };
}

/** A saved number is kept only inside the inclusive range. Absent is unknown, never zero. */
export function assumptionInRange(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

/** Staff template input. A longer name, statement, or list is refused. */
export const TEMPLATE_NAME_MAX = 200;
export const TEMPLATE_STATEMENT_MAX = 2000;
export const TEMPLATE_ASSUMPTIONS_MAX = 20;
export const ASSUMPTION_ID_MAX = 64;
export const ASSUMPTION_NAME_MAX = 200;
export const ASSUMPTION_UNIT_MAX = 32;
