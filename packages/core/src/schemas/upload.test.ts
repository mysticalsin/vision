import { describe, expect, it } from 'vitest';
import {
  CompleteUploadBody,
  CreateUploadBody,
  FINAL_CUT_CONTENT_TYPES,
  MAX_PRESIGN_BATCH,
  MAX_UPLOAD_BYTES,
  PartUrlsBody,
  UPLOAD_PART_SIZE,
} from './upload.js';

const ID = '01ARYZ6S41TSV4RRFFQ69G5FAV';
const final = (over: Record<string, unknown> = {}) => ({
  kind: 'final',
  filename: 'talk.mp4',
  size: 1000,
  contentType: 'video/mp4',
  ...over,
});

describe('upload constants', () => {
  it('match the global constraints', () => {
    expect(UPLOAD_PART_SIZE).toBe(8_388_608);
    expect(MAX_UPLOAD_BYTES).toBe(10 * 1024 ** 3);
    expect(MAX_UPLOAD_BYTES / UPLOAD_PART_SIZE).toBeLessThanOrEqual(10_000);
    expect([...FINAL_CUT_CONTENT_TYPES]).toEqual([
      'video/mp4',
      'video/quicktime',
      'video/webm',
      'video/x-matroska',
    ]);
  });
});

describe('PartUrlsBody & CompleteUploadBody', () => {
  it('validates presigned part URL batches and client-reported ETags', () => {
    expect(PartUrlsBody.parse({ partNumbers: [1, 2, 3] })).toEqual({ partNumbers: [1, 2, 3] });
    expect(PartUrlsBody.safeParse({ partNumbers: [] }).success).toBe(false);
    expect(
      PartUrlsBody.safeParse({
        partNumbers: Array.from({ length: MAX_PRESIGN_BATCH + 1 }, (_, i) => i + 1),
      }).success,
    ).toBe(false);
    expect(CompleteUploadBody.parse({ parts: [{ partNumber: 1, etag: '"abc123"' }] })).toEqual({
      parts: [{ partNumber: 1, etag: '"abc123"' }],
    });
    expect(CompleteUploadBody.parse({})).toEqual({});
  });
});

describe('CreateUploadBody', () => {
  it('accepts a final cut and normalises the content type', () => {
    expect(CreateUploadBody.parse(final({ contentType: ' Video/MP4; codecs=avc1 ' }))).toEqual({
      kind: 'final',
      filename: 'talk.mp4',
      size: 1000,
      contentType: 'video/mp4',
      synthetic: false,
    });
  });

  it('accepts a replacement for an existing video', () => {
    expect(CreateUploadBody.parse(final({ videoId: ID })).videoId).toBe(ID);
  });

  it('accepts exactly 10 GiB and rejects one byte more, zero and fractions', () => {
    expect(CreateUploadBody.safeParse(final({ size: MAX_UPLOAD_BYTES })).success).toBe(true);
    for (const size of [MAX_UPLOAD_BYTES + 1, 0, -1, 1.5]) {
      expect(CreateUploadBody.safeParse(final({ size })).success, String(size)).toBe(false);
    }
  });

  it('limits final cuts to the allowed video types', () => {
    for (const contentType of ['application/pdf', 'video/avi', '', 'text/html']) {
      expect(CreateUploadBody.safeParse(final({ contentType })).success, contentType).toBe(false);
    }
    for (const contentType of FINAL_CUT_CONTENT_TYPES) {
      expect(CreateUploadBody.safeParse(final({ contentType })).success, contentType).toBe(true);
    }
  });

  it('allows any content type for a source file, which needs a videoId', () => {
    const source = { kind: 'source', filename: 'raw.braw', size: 5, videoId: ID };
    expect(CreateUploadBody.parse({ ...source, contentType: 'application/zip' }).contentType).toBe(
      'application/zip',
    );
    expect(CreateUploadBody.parse({ ...source, contentType: '' }).contentType).toBe(
      'application/octet-stream',
    );
    expect(
      CreateUploadBody.safeParse({ kind: 'source', filename: 'raw', size: 5, contentType: 'x/y' })
        .success,
    ).toBe(false);
  });

  it('rejects bad kinds, empty filenames and malformed video ids', () => {
    expect(CreateUploadBody.safeParse(final({ kind: 'other' })).success).toBe(false);
    expect(CreateUploadBody.safeParse(final({ filename: '   ' })).success).toBe(false);
    expect(CreateUploadBody.safeParse(final({ filename: 'x'.repeat(256) })).success).toBe(false);
    expect(CreateUploadBody.safeParse(final({ videoId: 'nope' })).success).toBe(false);
  });

  it('keeps a synthetic boolean on a new story and defaults it off', () => {
    expect(CreateUploadBody.parse(final({ synthetic: true })).synthetic).toBe(true);
    expect(CreateUploadBody.parse(final()).synthetic).toBe(false);
  });
});
