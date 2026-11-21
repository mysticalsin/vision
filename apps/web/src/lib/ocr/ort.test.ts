/**
 * ONNX Runtime wasm and its loader stay on this origin. A remote host is a failure.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { configureOnnxWasm, ortAssetUrls } from './ort';

const ORIGIN = 'https://vision.test';
const REMOTE = /jsdelivr|unpkg|cdn\./i;

describe('onnx runtime assets', () => {
  it('replaces a remote runtime url with files on this origin', () => {
    const env = {
      backends: {
        onnx: {
          wasm: {
            wasmPaths: {
              mjs: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.jsep.mjs',
              wasm: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.jsep.wasm',
            },
          },
        },
      },
    };
    configureOnnxWasm(env, ORIGIN);
    const urls = ortAssetUrls(env);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url, url).not.toMatch(REMOTE);
      expect(new URL(url).origin).toBe(ORIGIN);
      expect(new URL(url).pathname.startsWith('/assets/ort/')).toBe(true);
    }
  });

  it('does not name a remote runtime host in the reader source', () => {
    const dir = join(process.cwd(), 'src/lib/ocr');
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
      expect(readFileSync(join(dir, name), 'utf8'), name).not.toMatch(REMOTE);
    }
  });
});
