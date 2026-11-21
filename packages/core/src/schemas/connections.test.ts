import { describe, expect, it } from 'vitest';
import { CreateConnectionBody, ReplaceCredentialBody } from './connections.js';

const ID = '01ARYZ6S41TSV4RRFFQ69G5FAV';

function connection(token: string) {
  return {
    name: 'Example wiki',
    description: 'Synthetic wiki for tests',
    serverType: 'outline',
    serverUrl: 'https://wiki.example.com/mcp',
    authMethod: 'token',
    token,
    permission: 'read_only',
    clientFacingAllowed: false,
    dataSources: ['case_studies'],
    allowedUses: ['meeting_prep'],
    responsibleUserId: ID,
    active: true,
  };
}

describe('MCP connection tokens', () => {
  it('trims a token and refuses one that is only spaces', () => {
    expect(CreateConnectionBody.parse(connection('  synthetic-token  ')).token).toBe(
      'synthetic-token',
    );
    expect(CreateConnectionBody.safeParse(connection(' ')).success).toBe(false);
    expect(CreateConnectionBody.safeParse(connection('   ')).success).toBe(false);
    expect(CreateConnectionBody.safeParse(connection('')).success).toBe(false);
    expect(CreateConnectionBody.safeParse(connection('x'.repeat(4096))).success).toBe(true);
    expect(CreateConnectionBody.safeParse(connection('x'.repeat(4097))).success).toBe(false);

    expect(ReplaceCredentialBody.parse({ token: '  synthetic-token  ' }).token).toBe(
      'synthetic-token',
    );
    expect(ReplaceCredentialBody.safeParse({ token: '   ' }).success).toBe(false);
    expect(ReplaceCredentialBody.safeParse({ token: 'x'.repeat(4096) }).success).toBe(true);
    expect(ReplaceCredentialBody.safeParse({ token: ` ${'x'.repeat(4096)} ` }).success).toBe(true);
    expect(ReplaceCredentialBody.safeParse({ token: 'x'.repeat(4097) }).success).toBe(false);
  });
});
