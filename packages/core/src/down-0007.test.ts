import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('0007 down migration', () => {
  it('drops only the new tables and videos.synthetic', () => {
    const down = readFileSync(
      new URL('../../db/down/0007_problem_room.sql', import.meta.url),
      'utf8',
    );
    expect(down).toContain('DROP TABLE IF EXISTS `buyer_content_clock`');
    expect(down).toContain('DROP TABLE IF EXISTS `problem_templates`');
    expect(down).toContain('DROP TABLE IF EXISTS `proof_bindings`');
    expect(down).toContain('DROP TABLE IF EXISTS `assumption_entries`');
    expect(down).toContain('DROP TABLE IF EXISTS `calculator_opens`');
    expect(down).toContain('DROP TABLE IF EXISTS `champion_briefs`');
    expect(down).toContain('DROP COLUMN `synthetic`');
    expect(down).toContain('DROP INDEX IF EXISTS `idx_assumption_entries_viewer_id`');
    expect(down).toContain('DROP INDEX IF EXISTS `idx_calculator_opens_viewer_id`');
    expect(down).toContain('DROP INDEX IF EXISTS `idx_champion_briefs_viewer_id`');
    const up = readFileSync(
      new URL('../../db/migrations/0007_problem_room.sql', import.meta.url),
      'utf8',
    );
    expect(up).toContain('CREATE INDEX `idx_assumption_entries_viewer_id`');
    expect(up).toContain('CREATE INDEX `idx_calculator_opens_viewer_id`');
    expect(up).toContain('CREATE INDEX `idx_champion_briefs_viewer_id`');
    expect(up).toContain('CHECK (`synthetic` IN (0, 1))');
    expect(up).toContain("CHECK (`status` IN ('draft', 'approved'))");
    expect(up).toContain("CHECK (`status` IN ('draft', 'released'))");
    expect(up).toContain("CHECK (`kind` IN ('entry', 'open', 'brief', 'question'))");
    expect(down).not.toContain('share_questions');
    expect(down).not.toContain('viewer_consents');
    expect(down).not.toContain('video_rights');
    expect(down).not.toContain('search_fts');
  });
});
