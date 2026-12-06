import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId, type OtpChallenge } from '@vision/core';
import {
  createDb,
  createDocumentOtpStore,
  createOtpStore,
  documents,
  isForeignKeyViolation,
  shares,
  users,
} from '../src/index.js';

const db = createDb(env.DB);
const screeningStore = createOtpStore(db);
const documentStore = createDocumentOtpStore(db);

const time = { now: 1_700_000_000_000 };

beforeEach(async () => {
  time.now = 1_700_000_000_000;
  await env.DB.batch(
    [
      'document_otp_challenges',
      'document_viewer_sessions',
      'document_viewers',
      'document_shares',
      'documents',
      'otp_challenges',
      'shares',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

async function seedScreeningShare(): Promise<string> {
  const owner = await users.create(db, {
    email: 'owner@mantu.com',
    role: 'member',
    createdAt: time.now,
  });
  const share = await shares.create(db, {
    tokenHash: `hash-${Math.random()}`,
    createdBy: owner.id,
    expiresAt: null,
    createdAt: time.now,
  });
  return share.id;
}

async function seedDocumentShare(): Promise<string> {
  const owner = await users.create(db, {
    email: 'docs@mantu.com',
    role: 'member',
    createdAt: time.now,
  });
  const documentId = newId(time.now);
  const shareId = newId(time.now + 1);
  await documents.create(db, {
    id: documentId,
    createdBy: owner.id,
    title: 'Brief',
    filename: 'brief.pdf',
    contentType: 'application/pdf',
    sizeBytes: 12,
    r2Key: `documents/${documentId}/original/brief.pdf`,
    r2UploadId: 'upload-1',
    partSize: 8_388_608,
    accessMode: 'email',
    expiresAt: null,
    message: null,
    createdAt: time.now,
  });
  await documents.insertShare(db, {
    id: shareId,
    documentId,
    createdBy: owner.id,
    tokenHash: `doc-hash-${shareId}`,
    tokenEnc: 'enc',
    accessMode: 'email',
    expiresAt: null,
    message: null,
    createdAt: time.now,
  });
  return shareId;
}

let seq = 0;
function challenge(overrides: Partial<OtpChallenge> = {}): OtpChallenge {
  seq += 1;
  return {
    id: `01DOCCHALLENGE${String(seq).padStart(12, '0')}`,
    purpose: 'viewer',
    email: 'ada@client.com',
    shareId: null,
    codeHash: 'b'.repeat(64),
    attempts: 0,
    expiresAt: time.now + 600_000,
    consumedAt: null,
    createdAt: time.now,
    ...overrides,
  };
}

describe('createDocumentOtpStore', () => {
  it('keeps document codes off the screening OTP table', async () => {
    const screeningShareId = await seedScreeningShare();
    const documentShareId = await seedDocumentShare();

    await screeningStore.create(
      challenge({ id: '01SCREENOTP000000000000001', shareId: screeningShareId }),
    );
    await documentStore.create(
      challenge({ id: '01DOCOTP000000000000000001', shareId: documentShareId }),
    );

    expect(
      await screeningStore.findLatestActive({
        purpose: 'viewer',
        email: 'ada@client.com',
        shareId: screeningShareId,
      }),
    ).toMatchObject({ id: '01SCREENOTP000000000000001', shareId: screeningShareId });
    expect(
      await documentStore.findLatestActive({
        purpose: 'viewer',
        email: 'ada@client.com',
        shareId: documentShareId,
      }),
    ).toMatchObject({ id: '01DOCOTP000000000000000001', shareId: documentShareId });
    expect(
      await screeningStore.findLatestActive({
        purpose: 'viewer',
        email: 'ada@client.com',
        shareId: documentShareId,
      }),
    ).toBeNull();
    expect(
      await documentStore.findLatestActive({
        purpose: 'viewer',
        email: 'ada@client.com',
        shareId: screeningShareId,
      }),
    ).toBeNull();
  });

  it('rejects a document share id on the screening table and the reverse', async () => {
    const screeningShareId = await seedScreeningShare();
    const documentShareId = await seedDocumentShare();

    const screeningErr = await screeningStore
      .create(challenge({ shareId: documentShareId }))
      .catch((e: unknown) => e);
    expect(isForeignKeyViolation(screeningErr)).toBe(true);

    const documentErr = await documentStore
      .create(challenge({ shareId: screeningShareId }))
      .catch((e: unknown) => e);
    expect(isForeignKeyViolation(documentErr)).toBe(true);
  });
});
