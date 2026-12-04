import { describe, expect, it } from 'vitest';
import { ProblemTemplateBody } from './rooms.js';

const assumption = {
  id: 'days',
  name: 'Days',
  unit: 'days',
  min: 0,
  max: 90,
};

function template(min: number, max: number) {
  return {
    name: 'Harbour delay',
    statement: 'A shipment waits at the dock.',
    assumptions: [{ ...assumption, min, max }],
  };
}

describe('problem template assumptions', () => {
  it('requires an inclusive range, so the minimum is less than or equal to the maximum', () => {
    expect(ProblemTemplateBody.safeParse(template(0, 90)).success).toBe(true);
    expect(ProblemTemplateBody.safeParse(template(12, 12)).success).toBe(true);

    const inverted = ProblemTemplateBody.safeParse(template(90, 0));
    expect(inverted.success).toBe(false);
    if (!inverted.success) {
      expect(inverted.error.issues.some((issue) => issue.path.includes('min'))).toBe(true);
      expect(inverted.error.issues.map((issue) => issue.message).join(' ')).toMatch(/minimum/i);
    }
  });
});
