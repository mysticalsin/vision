import { describe, expect, it } from 'vitest';
import { loadBriefStatus, transitionBrief, type BriefState } from './problem-room-state.js';

const draft: BriefState = { version: 1, status: 'draft' };
const released: BriefState = { version: 1, status: 'released' };

describe('brief status', () => {
  it('keeps a draft on edit and releases it once, from staff only', () => {
    const edited = transitionBrief(draft, { type: 'edit', actor: 'buyer' });
    expect(edited.ok).toBe(true);
    if (edited.ok) expect(edited.state.status).toBe('draft');

    const once = transitionBrief(draft, { type: 'release', actor: 'staff' });
    expect(once.ok).toBe(true);
    if (once.ok) expect(once.state.status).toBe('released');

    const second = transitionBrief(released, { type: 'release', actor: 'staff' });
    expect(second.ok).toBe(false);

    const buyer = transitionBrief(draft, { type: 'release', actor: 'buyer' });
    expect(buyer.ok).toBe(false);
  });

  it('loads an unknown stored status as draft', () => {
    expect(loadBriefStatus('released').status).toBe('released');
    expect(loadBriefStatus('draft').status).toBe('draft');
    expect(loadBriefStatus('nope').status).toBe('draft');
    expect(loadBriefStatus(null).status).toBe('draft');
  });
});
