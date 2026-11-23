import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, users, type Db } from '../src/index.js';
import { insertConnection, listConnections } from '../src/repos/connections.js';

const db: Db = createDb(env.DB);
const TOKEN = 'synthetic-token-never-shown-0123456789';
const CIPHERTEXT = 'sealed.not-the-token';

beforeEach(async () => {
  await env.DB.batch(
    ['mcp_test_results', 'mcp_connections', 'mcp_allowlist', 'users'].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
});

describe('connection repository', () => {
  it('stores the ciphertext and the public row does not contain it or the token', async () => {
    const admin = await users.create(db, {
      email: 'ada@mantu.com',
      name: 'Ada Admin',
      role: 'admin',
      createdAt: 1_700_000_000_000,
    });
    const saved = await insertConnection(db, {
      name: 'Example wiki',
      description: 'Synthetic wiki for tests',
      serverType: 'outline',
      serverUrl: 'https://wiki.example.com/mcp',
      status: 'not_connected',
      dataSources: ['case_studies'],
      allowedUses: ['meeting_prep'],
      responsibleUserId: admin.id,
      credentialCiphertext: CIPHERTEXT,
      actorId: admin.id,
      at: 1_700_000_000_000,
    });
    expect(JSON.stringify(saved)).not.toContain(TOKEN);
    expect(JSON.stringify(saved)).not.toContain(CIPHERTEXT);
    expect(saved.credential).toEqual({ set: true, setAt: 1_700_000_000_000 });
    expect(saved.status).toBe('not_connected');
    expect(saved.clientFacingAllowed).toBe(false);
    expect(saved.responsible).toEqual({ id: admin.id, name: 'Ada Admin' });

    const listed = await listConnections(db);
    expect(listed).toEqual([saved]);
    expect(JSON.stringify(listed)).not.toContain(CIPHERTEXT);

    const raw = await env.DB.prepare(
      'SELECT credential_ciphertext FROM mcp_connections WHERE id = ?',
    )
      .bind(saved.id)
      .first<{ credential_ciphertext: string }>();
    expect(raw?.credential_ciphertext).toBe(CIPHERTEXT);
    expect(raw?.credential_ciphertext).not.toContain(TOKEN);
  });
});
