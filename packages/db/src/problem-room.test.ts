import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

describe('0007_problem_room', () => {
  it('creates the room tables and the content-free clock, and adds videos.synthetic defaulting to 0', async () => {
    const tables = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (
         'problem_templates','proof_bindings','assumption_entries','calculator_opens','champion_briefs','buyer_content_clock'
       ) ORDER BY name`,
    ).all<{ name: string }>();
    expect(tables.results.map((r) => r.name)).toEqual([
      'assumption_entries',
      'buyer_content_clock',
      'calculator_opens',
      'champion_briefs',
      'problem_templates',
      'proof_bindings',
    ]);

    const clock = await env.DB.prepare(`PRAGMA table_info(buyer_content_clock)`).all<{
      name: string;
    }>();
    const clockCols = clock.results.map((r) => r.name);
    expect(clockCols).toContain('first_stored_at');
    expect(clockCols).not.toContain('value');
    expect(clockCols).not.toContain('body');
    expect(clockCols).not.toContain('unit');

    const videos = await env.DB.prepare(`PRAGMA table_info(videos)`).all<{
      name: string;
      dflt_value: string | null;
    }>();
    const synthetic = videos.results.find((c) => c.name === 'synthetic');
    expect(synthetic?.dflt_value).toBe('0');

    const questions = await env.DB.prepare(`PRAGMA table_info(share_questions)`).all<{
      name: string;
    }>();
    const indexes = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (
         'idx_assumption_entries_viewer_id',
         'idx_calculator_opens_viewer_id',
         'idx_champion_briefs_viewer_id'
       ) ORDER BY name`,
    ).all<{ name: string }>();
    expect(indexes.results.map((row) => row.name)).toEqual([
      'idx_assumption_entries_viewer_id',
      'idx_calculator_opens_viewer_id',
      'idx_champion_briefs_viewer_id',
    ]);

    const created = await env.DB.prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN (
         'problem_templates', 'champion_briefs', 'buyer_content_clock', 'videos'
       )`,
    ).all<{ name: string; sql: string }>();
    const sqlOf = (name: string) => created.results.find((row) => row.name === name)?.sql ?? '';
    expect(sqlOf('problem_templates')).toContain('CHECK (`synthetic` IN (0, 1))');
    expect(sqlOf('problem_templates')).toContain("CHECK (`status` IN ('draft', 'approved'))");
    expect(sqlOf('champion_briefs')).toContain("CHECK (`status` IN ('draft', 'released'))");
    expect(sqlOf('buyer_content_clock')).toContain(
      "CHECK (`kind` IN ('entry', 'open', 'brief', 'question'))",
    );
    expect(sqlOf('videos')).toContain('CHECK (`synthetic` IN (0, 1))');

    expect(questions.results.map((c) => c.name)).toEqual([
      'id',
      'share_id',
      'viewer_id',
      'video_id',
      'body',
      'status',
      'answer',
      'answered_by',
      'answered_at',
      'resolved_at',
      'created_at',
    ]);
  });
});
