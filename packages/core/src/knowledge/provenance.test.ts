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
  it('drops bidi and control characters from the stored title', () => {
    const source = uploadKnowledgeSource();
    const provenance = valid();
    provenance.title = `Harbour${'\u202E'}${'\u007F'} note`;
    expect(feedKnowledge(source, item(provenance)).provenance.title).toBe('Harbour note');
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

  it('keeps a user-supplied reading and does not flag it from the page score', () => {
    const source = uploadKnowledgeSource();
    const provenance = valid();
    provenance.locator = {
      adapter: 'upload',
      filename: 'scan.png',
      mediaType: 'image/png',
      byteSize: 69,
      ocr: {
        derived: true,
        source: 'user',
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
      source: 'user',
      confidence: 0.9,
      corrected: false,
      low: false,
      language: null,
      script: null,
      pages: [{ page: 1, confidence: 0.4 }],
    });
  });

  it('stores an author without bidi or other format marks', () => {
    const source = uploadKnowledgeSource();
    const provenance = valid();
    provenance.author = 'Ada\u202e Lovelace';
    const accepted = feedKnowledge(source, item(provenance));
    expect(accepted.provenance.author).toBe('Ada Lovelace');
  });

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

  it('stores region, client and sector without bidi marks', () => {
    const source = uploadKnowledgeSource();
    const provenance = valid();
    provenance.region = 'EU\u202e';
    const accepted = feedKnowledge(source, {
      ...item(provenance),
      client: 'Acme\u202e',
      sector: 'Trade\u202e',
    });
    expect(accepted.provenance.region).toBe('EU');
    expect(accepted.client).toBe('Acme');
    expect(accepted.sector).toBe('Trade');
  });
});
