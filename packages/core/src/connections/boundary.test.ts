import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = dirname(fileURLToPath(import.meta.url));

describe('connections stay free of the fetch adapter', () => {
  it('the transport port does not call fetch and core does not import the Cloudflare adapter', () => {
    const transport = readFileSync(join(dir, 'transport.ts'), 'utf8');
    expect(transport).toMatch(/export interface McpTransport/);
    expect(transport).not.toMatch(/\bfetch\s*\(/);
    expect(transport).not.toMatch(/@vision\/cf/);
    const status = readFileSync(join(dir, 'status.ts'), 'utf8');
    expect(status).not.toMatch(/@vision\/cf/);
    expect(status).not.toMatch(/\bfetch\s*\(/);
  });
});
