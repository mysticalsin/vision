/**
 * The upload script checks a digest and builds a wrangler r2 object put.
 * It does not download or upload in this test.
 */
import { describe, expect, it } from 'vitest';
import { objectKey, verifyBytes, wranglerCommand, wranglerPutArgs } from './upload-ocr-models.mjs';

const FILE = {
  repo: 'onnx-community/GLM-OCR-ONNX',
  revision: 'aea46198f09e3aa2b63422dd234f1cc66afffe52',
  path: 'config.json',
  bytes: 4,
  sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
};

describe('upload-ocr-models', () => {
  it('puts the object under the models prefix of the named bucket', () => {
    expect(objectKey(FILE)).toBe(
      'models/onnx-community/GLM-OCR-ONNX/aea46198f09e3aa2b63422dd234f1cc66afffe52/config.json',
    );
    expect(
      wranglerPutArgs({ bucket: 'vision-media', key: objectKey(FILE), file: 'tmp.bin' }),
    ).toEqual([
      'r2',
      'object',
      'put',
      'vision-media/models/onnx-community/GLM-OCR-ONNX/aea46198f09e3aa2b63422dd234f1cc66afffe52/config.json',
      '--file=tmp.bin',
      '--content-type=application/octet-stream',
    ]);
  });

  it('invokes wrangler 4.156.0', () => {
    expect(wranglerCommand()).toEqual(['npx', '--no-install', 'wrangler@4.156.0']);
  });

  it('refuses bytes that do not match the pinned sha256', () => {
    expect(verifyBytes(FILE, Buffer.from('test'))).toBe(true);
    expect(() => verifyBytes(FILE, Buffer.from('nope'))).toThrow(/sha256/);
  });
});
