import { describe, expect, it } from 'vitest';
import { openCredential, sealCredential } from './seal.js';

const KEY = 'synthetic-mcp-credential-key-0123456789abcd';
const TOKEN = 'synthetic-token-never-shown-0123456789';

describe('credential seal', () => {
  it('round-trips and the ciphertext does not contain the token', async () => {
    const sealed = await sealCredential(KEY, 'row', TOKEN);
    expect(sealed).not.toContain(TOKEN);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed.split('.')).toHaveLength(3);
    expect(await openCredential(KEY, 'row', sealed)).toBe(TOKEN);
  });

  it('seals the same token to a different value each time', async () => {
    const first = await sealCredential(KEY, 'row', TOKEN);
    const second = await sealCredential(KEY, 'row', TOKEN);
    expect(first).not.toBe(second);
    expect(first).not.toContain(TOKEN);
    expect(second).not.toContain(TOKEN);
  });

  it('fails closed when the key is missing or short, without echoing the token', async () => {
    await expect(sealCredential('', 'row', TOKEN)).rejects.toThrow(/MCP_CREDENTIAL_KEY/);
    await expect(sealCredential('short', 'row', TOKEN)).rejects.toThrow(/MCP_CREDENTIAL_KEY/);
    await expect(openCredential('', 'row', 'sealed')).rejects.toThrow(/MCP_CREDENTIAL_KEY/);
    try {
      await sealCredential('short', 'row', TOKEN);
    } catch (err) {
      expect(String(err)).not.toContain(TOKEN);
      expect(String(err)).not.toContain('short');
    }
  });

  it('binds the row id, tags the version, and does not open under another id', async () => {
    const sealed = await sealCredential(KEY, 'row-1', TOKEN);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain(TOKEN);
    expect(await openCredential(KEY, 'row-1', sealed)).toBe(TOKEN);
    await expect(openCredential(KEY, 'row-2', sealed)).rejects.toThrow(/could not be opened/);
  });

  it('fails closed when the ciphertext was sealed with another key', async () => {
    const sealed = await sealCredential(KEY, 'row', TOKEN);
    await expect(openCredential(`${KEY}-other-key-pad`, 'row', sealed)).rejects.toThrow(
      /could not be opened/,
    );
    try {
      await openCredential(`${KEY}-other-key-pad`, 'row', sealed);
    } catch (err) {
      expect(String(err)).not.toContain(TOKEN);
    }
  });
});
