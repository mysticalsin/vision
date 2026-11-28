import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { feedKnowledge, uploadKnowledgeSource, type Provenance } from './source.js';

const PLANTED = 'planted-secret-value';

const valid = (): Provenance => ({
  adapter: 'upload',
  tenantId: 'local',
  sourceId: 'upload',
  locator: {
    adapter: 'upload',
    filename: 'northwind.txt',
    mediaType: 'text/plain',
    byteSize: 12,
  },
  title: 'Northwind proposal',
  webUrl: null,
  author: null,
  sourceModifiedAt: null,
  retrievedAt: 1_700_000_000_000,
  retrievedBy: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  contentSha256: 'ab'.repeat(32),
  rights: {
    status: 'unreviewed',
    audience: null,
    channels: [],
    expiresAt: null,
    reviewDueAt: null,
  },
  confidentiality: 'internal',
  region: 'EU',
});

const item = (provenance: unknown) => ({
  provenance,
  text: 'Northwind keeps invoices in the EU.',
  kind: 'proposal',
  label: 'sales_knowledge',
  client: null,
  sector: null,
  year: 2026,
});

describe('knowledge port', () => {
  it('refuses a web address that carries a password or a token', () => {
    const source = uploadKnowledgeSource();
    for (const webUrl of [
      'https://user:secret@example.com/doc',
      'https://example.com/doc?token=secret',
    ]) {
      const provenance = valid();
      provenance.webUrl = webUrl;
      let caught: unknown;
      try {
        feedKnowledge(source, item(provenance));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).message).not.toContain('secret');
    }
    const plain = valid();
    plain.webUrl = 'https://example.com/doc?page=1';
    expect(feedKnowledge(source, item(plain)).provenance.webUrl).toBe(
      'https://example.com/doc?page=1',
    );
  });

  it('rejects invalid provenance at the port', () => {
    const source = uploadKnowledgeSource();
    const accepted = feedKnowledge(source, item(valid()));
    expect(accepted.provenance.contentSha256).toBe('ab'.repeat(32));
    expect(accepted.provenance.sourceId).toBe(source.sourceId);
    expect(accepted.provenance.tenantId).toBe('local');

    const cases: unknown[] = [
      { ...valid(), sourceId: '' },
      { ...valid(), sourceId: '   ' },
      { ...valid(), locator: null },
      { ...valid(), retrievedAt: null },
      { ...valid(), contentSha256: '' },
      { ...valid(), contentSha256: PLANTED },
    ];
    for (const provenance of cases) {
      let caught: unknown;
      try {
        feedKnowledge(source, item(provenance));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).code).toBe('validation');
      expect((caught as AppError).message).not.toContain(PLANTED);
      expect((caught as AppError).message).not.toContain('Northwind');
    }
  });

  it('keeps OCR facts and marks a low page even when the caller does not', () => {
    const source = uploadKnowledgeSource();
    const provenance = valid();
    provenance.locator = {
      adapter: 'upload',
      filename: 'scan.png',
      mediaType: 'image/png',
      byteSize: 69,
      ocr: {
        derived: true,
        confidence: 90,
        corrected: false,
        low: false,
        language: null,
        script: null,
        pages: [{ page: 1, confidence: 40 }],
      },
    };
    const accepted = feedKnowledge(source, item(provenance));
    if (accepted.provenance.locator.adapter !== 'upload') throw new Error('locator');
    expect(accepted.provenance.locator.ocr).toEqual({
      derived: true,
      confidence: 90,
      corrected: false,
      low: true,
      language: null,
      script: null,
      pages: [{ page: 1, confidence: 40 }],
    });
  });
});
