import { describe, expect, it } from 'vitest';
import { buildLandingPrompt } from './landing-design-engine.js';
import {
  CINEMATIC_LANDING_SKILL_ID,
  applyLandingSkill,
  cinematicLandingSkill,
  parseLandingSkillStore,
  resolveLandingSkill,
} from './landing-skills.js';

describe('landing skills', () => {
  it('seeds the cinematic skill and ignores a broken store', () => {
    const store = parseLandingSkillStore(null);
    const skill = resolveLandingSkill(store);
    expect(skill.id).toBe(CINEMATIC_LANDING_SKILL_ID);
    expect(skill.layout?.logos.mantu).toBe('/brand/mantu-white.png');
    expect(skill.layout?.logos.amaris).toBe('/brand/amaris-white.png');
    expect(skill.layout?.font).toBe('Space Grotesk');
  });

  it('keeps a custom skill and selects it when asked', () => {
    const store = parseLandingSkillStore({
      activeId: 'harbour-brief',
      custom: [{ id: 'harbour-brief', name: 'Harbour', prompt: 'Shorter headlines.' }],
    });
    expect(resolveLandingSkill(store).prompt).toBe('Shorter headlines.');
  });

  it('drops unreadable custom skills and unknown selections', () => {
    const store = parseLandingSkillStore({
      activeId: 'missing-skill',
      custom: [
        { id: CINEMATIC_LANDING_SKILL_ID, name: 'Clone', prompt: 'Steal the builtin id.' },
        { id: 'Harbour-Brief', name: 'Harbour', prompt: 'Uppercase ids are not stored.' },
        { id: 'ok', name: '', prompt: 'Needs a name.' },
        { id: 'ok-prompt', name: 'Prompt', prompt: '   ' },
        'not-an-object',
        { id: 'harbour-brief', name: 'Harbour', prompt: 'Shorter headlines.' },
      ],
    });
    expect(store).toEqual({
      activeId: CINEMATIC_LANDING_SKILL_ID,
      custom: [{ id: 'harbour-brief', name: 'Harbour', prompt: 'Shorter headlines.' }],
    });
    expect(parseLandingSkillStore([{ id: 'harbour-brief' }]).activeId).toBe(
      CINEMATIC_LANDING_SKILL_ID,
    );
  });

  it('caps stored custom skills at twelve', () => {
    const custom = Array.from({ length: 14 }, (_, i) => ({
      id: `skill-${String(i + 1).padStart(2, '0')}`,
      name: `Skill ${i + 1}`,
      prompt: `Prompt for skill ${i + 1}.`,
    }));
    const store = parseLandingSkillStore({ activeId: 'skill-14', custom });
    expect(store.custom).toHaveLength(12);
    expect(store.custom[0]?.id).toBe('skill-01');
    expect(store.custom[11]?.id).toBe('skill-12');
    expect(store.activeId).toBe(CINEMATIC_LANDING_SKILL_ID);
  });

  it('appends the skill to the landing prompt once', () => {
    const prompt = buildLandingPrompt({
      customer: 'mantu',
      context: 'Operations review.',
    });
    const skill = cinematicLandingSkill();
    const once = applyLandingSkill(prompt, skill);
    const twice = applyLandingSkill(once, skill);
    expect(once.system).toContain('Active Vision skill: mantu-amaris-cinematic-landings');
    expect(once.system).toContain('official white wordmark');
    expect(twice.system).toBe(once.system);
    expect(prompt.system).not.toContain('Active Vision skill:');
  });
});
