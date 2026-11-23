import { describe, expect, it } from 'vitest';
import { notesForShare } from './quiet-notes';

describe('notesForShare', () => {
  it('counts only the screening under test', () => {
    const items = [
      { payload: { shareId: 'this-screening' } },
      { payload: { shareId: 'someone-elses-screening' } },
      { payload: {} },
    ];
    expect(notesForShare(items, 'this-screening')).toEqual([
      { payload: { shareId: 'this-screening' } },
    ]);
  });
});
