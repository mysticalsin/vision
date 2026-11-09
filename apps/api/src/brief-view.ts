import {
  AppError,
  championBriefText,
  estimate,
  resolveRightsGate,
  rightsVerdict,
  ROOM_SETTING_KEYS,
  templateOf,
  UNVALIDATED_LABEL,
  type ProblemTemplate,
} from '@vision/core';
import { briefs, rooms, settingsRepo, shares, type Db } from '@vision/db';

/**
 * What the brief may cite: published stories of the link whose rights are cleared for a link right now. Illustrative
 * ones are only counted; anything else (unreviewed, blocked) is neither cited nor counted.
 */
export async function proofOf(db: Db, shareId: string, now: number) {
  const items = await shares.itemsOf(db, shareId);
  const [gateValue, rights] = await Promise.all([
    settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate),
    rooms.rightsFor(
      db,
      items.map((i) => i.videoId),
    ),
  ]);
  const gate = resolveRightsGate(gateValue);
  const proof: { videoId: string; title: string }[] = [];
  let illustrations = 0;
  for (const item of items) {
    if (item.status !== 'published') continue;
    const row = rights.get(item.videoId);
    const verdict = rightsVerdict(row ? rooms.factsOf(row) : null, gate, now);
    if (verdict.block !== null) continue;
    if (verdict.status === 'cleared') proof.push({ videoId: item.videoId, title: item.title });
    else if (verdict.illustrative) illustrations += 1;
  }
  return { proof, illustrations };
}

export function templateOrConflict(id: string): ProblemTemplate {
  const template = templateOf(id);
  if (!template) throw new AppError('conflict', 'This brief uses a template that no longer exists');
  return template;
}

/**
 * The brief as both sides read it. Staff also see who last changed it; viewers only whether it was the seller or the
 * buyer side (colleagues on the same link do not see each other's addresses here). Null when there is none.
 */
export async function briefView(
  db: Db,
  share: { id: string; title: string | null },
  now: number,
  audience: 'staff' | 'viewer',
) {
  const row = await briefs.briefOf(db, share.id);
  if (!row) return null;
  const b = row.brief;
  const template = templateOrConflict(b.templateId);
  const { proof, illustrations } = await proofOf(db, share.id, now);
  const role = b.updatedByViewer !== null ? ('buyer' as const) : ('seller' as const);
  const text =
    b.status === 'released' && b.releasedText !== null
      ? b.releasedText
      : championBriefText({
          title: share.title ?? 'Screening',
          status: b.status,
          template,
          assumptions: b.assumptions,
          problem: b.problem,
          impact: b.impact,
          nextStep: b.nextStep,
          proof,
          illustrations,
          releasedAt: b.releasedAt,
        });
  return {
    templateId: b.templateId,
    templateVersion: b.templateVersion,
    template: {
      title: template.title,
      version: template.version,
      summary: template.summary,
      prompts: template.prompts,
      inputs: template.inputs,
      validated: template.validated,
    },
    label: template.validated ? null : UNVALIDATED_LABEL,
    status: b.status,
    revision: b.revision,
    assumptions: b.assumptions,
    problem: b.problem,
    impact: b.impact,
    nextStep: b.nextStep,
    estimate: estimate(template, b.assumptions),
    proof: proof.map((p) => ({ title: p.title })),
    illustrations,
    updatedAt: b.updatedAt,
    updatedBy:
      audience === 'staff'
        ? { role, name: role === 'buyer' ? row.viewerEmail : (row.editorName ?? row.editorEmail) }
        : { role },
    releasedAt: b.releasedAt,
    text,
  };
}
