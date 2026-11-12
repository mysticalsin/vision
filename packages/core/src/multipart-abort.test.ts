import { describe, expect, it } from 'vitest';
import { retryUploadAborts, type UploadAbortMemory } from './multipart-abort.js';

const NOW = 1_800_000_000_000;

/**
 * Two runs at once. The memory leases with a compare-and-set the production store also has to provide.
 * The current retry lists every row for every run, so both aborts proceed and this fails.
 */
describe('pending abort lease', () => {
  it('lets two overlapping runs abort a row once and count one attempt', async () => {
    const row = {
      id: 'row',
      key: 'videos/v/versions/ver/source/Talk-to-Data.mp4',
      r2UploadId: 'upload-1',
      createdAt: NOW,
      attempts: 0,
    };
    let attempts = 0;
    let claimedAt: number | null = null;
    let releaseGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const memory = {
      remember: () => Promise.resolve(),
      rememberMany: () => Promise.resolve(),
      list: () => Promise.resolve([row]),
      forget: () => Promise.resolve(),
      dropCapped: () => Promise.resolve([]),
      lease: () => {
        if (claimedAt !== null) return Promise.resolve([]);
        attempts += 1;
        claimedAt = NOW;
        return Promise.resolve([{ ...row, attempts, claimedAt: NOW }]);
      },
      forgetLeased: () => {
        claimedAt = null;
        return Promise.resolve();
      },
      releaseLeased: () => {
        claimedAt = null;
        return Promise.resolve();
      },
      dropLeased: () => {
        claimedAt = null;
        return Promise.resolve();
      },
    };
    let aborts = 0;
    const storage = {
      abortMultipart: () => {
        aborts += 1;
        return gate;
      },
    };
    const first = retryUploadAborts(
      { storage, memory: memory as UploadAbortMemory, now: NOW },
      10,
    );
    const second = retryUploadAborts(
      { storage, memory: memory as UploadAbortMemory, now: NOW },
      10,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(aborts).toBe(1);
    expect(attempts).toBe(1);
    releaseGate();
    await Promise.all([first, second]);
    expect(aborts).toBe(1);
    expect(attempts).toBe(1);
  });
});
