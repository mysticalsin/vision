import { describe, expect, it } from 'vitest';
import {
  championBriefText,
  estimate,
  formatAmount,
  formatRange,
  mergeAssumptions,
  PROBLEM_TEMPLATES,
  templateOf,
  UNVALIDATED_LABEL,
  type Assumptions,
} from './brief.js';
import { assumptionIssues, PutBriefBody, ViewerBriefBody } from './schemas/brief.js';

// Synthetic figures only: invented for the arithmetic, not taken from any client.
const template = PROBLEM_TEMPLATES[0];
const full: Assumptions = {
  people: { low: 2, high: 4, by: 'buyer' },
  hoursPerWeek: { low: 5, high: 10, by: 'buyer' },
  weeksPerYear: { low: 46, high: 46, by: 'seller' },
  hourlyCost: { low: 50, high: 80, by: 'seller' },
  reductionPct: { low: 20, high: 50, by: 'seller' },
  annualPrice: { low: 10_000, high: 20_000, by: 'seller' },
};
const byKey = (a: Assumptions) => Object.fromEntries(estimate(template, a).map((e) => [e.key, e]));

describe('problem templates', () => {
  it('ships one template, unvalidated, with every input bounded', () => {
    expect(PROBLEM_TEMPLATES).toHaveLength(1);
    expect(template.validated).toBe(false);
    expect(templateOf('manual-reporting')).toBe(template);
    expect(templateOf('nope')).toBeNull();
    for (const input of template.inputs) expect(input.max).toBeGreaterThan(0);
  });
});

describe('estimate', () => {
  it('computes every figure as a range from the low and high ends', () => {
    const e = byKey(full);
    expect(e['annualHours']?.range).toEqual({ low: 460, high: 1840 });
    expect(e['annualCost']?.range).toEqual({ low: 23_000, high: 147_200 });
    expect(e['annualSaving']?.range).toEqual({ low: 4600, high: 73_600 });
    // Net pairs the lowest saving with the highest price and the other way round.
    expect(e['netAnnual']?.range).toEqual({ low: -15_400, high: 63_600 });
    expect(e['roiPct']?.range).toEqual({ low: -77, high: 636 });
    for (const figure of Object.values(e)) expect(figure.missing).toEqual([]);
  });

  it('leaves every figure blank when nothing is known, naming what each needs', () => {
    const e = byKey({});
    for (const figure of Object.values(e)) expect(figure.range).toBeNull();
    expect(e['annualHours']?.missing).toEqual([
      'People who assemble the reports',
      'Hours each of them spends on it per week',
      'Working weeks per year',
    ]);
  });

  it('never fills an unknown with zero: without a price, net and return stay blank', () => {
    const noPrice = { ...full };
    delete noPrice.annualPrice;
    const e = byKey(noPrice);
    expect(e['annualSaving']?.range).not.toBeNull();
    expect(e['netAnnual']?.range).toBeNull();
    expect(e['roiPct']?.range).toBeNull();
    expect(e['roiPct']?.missing).toEqual(['Annual price of the change']);
  });

  it('leaves the return blank when the price range starts at zero', () => {
    const e = byKey({ ...full, annualPrice: { low: 0, high: 5000, by: 'seller' } });
    expect(e['netAnnual']?.range).toEqual({ low: -400, high: 73_600 });
    expect(e['roiPct']?.range).toBeNull();
    expect(e['roiPct']?.note).toMatch(/starts at zero/);
  });
});

describe('mergeAssumptions', () => {
  it('attributes changed and new ranges to the editor and keeps the author of unchanged ones', () => {
    const before: Assumptions = {
      people: { low: 2, high: 4, by: 'seller' },
      hourlyCost: { low: 50, high: 80, by: 'seller' },
    };
    const merged = mergeAssumptions(
      template,
      before,
      {
        people: { low: 2, high: 4 },
        hourlyCost: { low: 60, high: 90 },
        weeksPerYear: { low: 44, high: 46 },
        notAnInput: { low: 1, high: 1 },
      },
      'buyer',
    );
    expect(merged).toEqual({
      people: { low: 2, high: 4, by: 'seller' },
      hourlyCost: { low: 60, high: 90, by: 'buyer' },
      weeksPerYear: { low: 44, high: 46, by: 'buyer' },
    });
  });

  it('drops a range the editor removed: it becomes unknown again', () => {
    expect(mergeAssumptions(template, { people: { low: 1, high: 1, by: 'seller' } }, {}, 'buyer')).toEqual(
      {},
    );
  });
});

describe('brief bodies', () => {
  const body = {
    templateId: 'manual-reporting',
    revision: 0,
    assumptions: { people: { low: 2, high: 4 } },
    problem: '  Reports are rebuilt by hand every month.  ',
    impact: '',
    nextStep: null,
  };

  it('trims text and stores an empty field as null', () => {
    expect(PutBriefBody.parse(body)).toMatchObject({
      problem: 'Reports are rebuilt by hand every month.',
      impact: null,
      nextStep: null,
    });
  });

  it('refuses a reversed or negative range, an unknown key, a value above the input maximum and an unknown template', () => {
    const bad = [
      { ...body, assumptions: { people: { low: 5, high: 2 } } },
      { ...body, assumptions: { people: { low: -1, high: 2 } } },
      { ...body, assumptions: { headcount: { low: 1, high: 2 } } },
      { ...body, assumptions: { hoursPerWeek: { low: 10, high: 200 } } },
      { ...body, templateId: 'roi-magic' },
      { ...body, revision: -1 },
    ];
    for (const b of bad) expect(PutBriefBody.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });

  it('checks a viewer edit against the template the seller chose', () => {
    expect(ViewerBriefBody.safeParse({ ...body, templateId: undefined }).success).toBe(true);
    expect(assumptionIssues('manual-reporting', { reductionPct: { low: 10, high: 120 } })).toEqual([
      { key: 'reductionPct', message: 'At most 100 for “Share of that time the change could remove”' },
    ]);
    expect(assumptionIssues('manual-reporting', { people: { low: 1, high: 3 } })).toEqual([]);
  });
});

describe('championBriefText', () => {
  const base = {
    title: 'Synthetic screening',
    status: 'with_buyer' as const,
    template,
    assumptions: {},
    problem: null,
    impact: 'Month-end slips by two days.',
    nextStep: null,
    proof: [],
    illustrations: 0,
    releasedAt: null,
  };

  it('labels the template and its figures UNVALIDATED and writes unknowns as unknown', () => {
    const text = championBriefText(base);
    expect(text).toContain('Draft, not released');
    expect(text).toContain(`${UNVALIDATED_LABEL}: the "Manual reporting effort" template (v1) has not been validated.`);
    expect(text).toContain(`Estimate (${UNVALIDATED_LABEL})`);
    expect(text).toContain('- Return on the price: unknown (needs: ');
    expect(text).toContain('- People who assemble the reports: unknown');
    expect(text).toContain('The problem\n(not written yet)');
    expect(text).not.toMatch(/: 0\b/);
  });

  it('cites only cleared stories, counts illustrations, and says who stated each assumption', () => {
    const text = championBriefText({
      ...base,
      status: 'released',
      releasedAt: Date.UTC(2026, 10, 9),
      assumptions: full,
      proof: [{ title: 'Synthetic cleared story' }],
      illustrations: 2,
    });
    expect(text).toContain('Released 2026-11-09');
    expect(text).toContain('- Synthetic cleared story (sharing rights cleared)');
    expect(text).toContain('- 2 illustrative stories are not cited as evidence.');
    expect(text).toContain('- People who assemble the reports: 2 to 4 people, stated by the buyer');
    expect(text).toContain("- Net per year after the price: −15,400 to 63,600 (buyer's currency)");
  });

  it('says plainly when no cleared proof is attached', () => {
    expect(championBriefText(base)).toContain('- No story with cleared sharing rights is attached yet.');
  });
});

describe('formatting', () => {
  it('groups thousands without depending on the locale', () => {
    expect(formatAmount(1234567)).toBe('1,234,567');
    expect(formatAmount(-1000)).toBe('−1,000');
    expect(formatAmount(999)).toBe('999');
    expect(formatRange({ low: 20, high: 20 }, 'percent')).toBe('20%');
  });
});
