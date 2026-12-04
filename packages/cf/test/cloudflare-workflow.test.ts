import { describe, expect, it } from 'vitest';
import { CloudflareWorkflow, STEP_CONFIG, type ProcessVideoParams } from '../src/index.js';

const VERSION = '01ARYZ6S41TSV4RRFFQ69G5FAV';
const INSTANCE = `${VERSION}-01ARYZ6S41TSV4RRFFQ69G5FAV`;

function binding() {
  const created: { id?: string; params?: ProcessVideoParams }[] = [];
  const stub = {
    async create(options: { id?: string; params?: ProcessVideoParams }) {
      created.push(options);
      return { id: options.id ?? 'generated' };
    },
  } as unknown as Workflow<ProcessVideoParams>;
  return { stub, created };
}

describe('CloudflareWorkflow', () => {
  it('creates an instance with the id the caller already stored', async () => {
    const { stub, created } = binding();
    const id = await new CloudflareWorkflow(stub).start(VERSION, INSTANCE);

    expect(created).toEqual([{ id: INSTANCE, params: { versionId: VERSION } }]);
    expect(id).toBe(INSTANCE);
  });

  it('rejects an instance id the platform would not accept, without creating one', async () => {
    const { stub, created } = binding();
    await expect(new CloudflareWorkflow(stub).start(VERSION, 'x'.repeat(101))).rejects.toThrow(
      'too long',
    );
    expect(created).toEqual([]);
  });

  it('lets a failing create reject (the upload then marks the version failed)', async () => {
    const stub = {
      create: async () => {
        throw new Error('workflows unavailable');
      },
    } as unknown as Workflow<ProcessVideoParams>;
    await expect(new CloudflareWorkflow(stub).start(VERSION, INSTANCE)).rejects.toThrow(
      'unavailable',
    );
  });
});

describe('STEP_CONFIG', () => {
  it('retries 3 times with exponential backoff from 10 seconds and a 15 minute timeout', () => {
    expect(STEP_CONFIG).toEqual({
      retries: { limit: 3, delay: '10 seconds', backoff: 'exponential' },
      timeout: '15 minutes',
    });
  });
});
