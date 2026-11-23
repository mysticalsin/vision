import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  new URL('../../../../packages/db/migrations/0006_mcp_connections.sql', import.meta.url),
  'utf8',
);

describe('0006_mcp_connections', () => {
  it('checks status and server type and documents the manual rollback', () => {
    expect(sql).toContain(
      "CHECK (`status` IN ('not_connected', 'connected', 'connection_error', 'expired_credentials', 'disabled'))",
    );
    expect(sql).toContain("CHECK (`server_type` IN ('outline', 'http', 'other'))");
    expect(sql).toContain("CHECK (`auth_method` IN ('token'))");
    expect(sql).toContain("CHECK (`permission` IN ('read_only'))");
    expect(sql).toContain('DROP TABLE IF EXISTS mcp_test_results;');
    expect(sql).toContain('DROP TABLE IF EXISTS mcp_connections;');
    expect(sql).toContain('DROP TABLE IF EXISTS mcp_allowlist;');
  });
});
