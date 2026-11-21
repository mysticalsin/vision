/**
 * The browser runtime is the stable 1.31.1 release, not the dev build
 * transformers.js pins on its own.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('onnxruntime-web pin', () => {
  it('overrides the package to 1.31.1 in the lockfile', () => {
    const root = JSON.parse(readFileSync('package.json', 'utf8')) as {
      overrides?: { 'onnxruntime-web'?: string };
    };
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
      packages: Record<string, { version?: string }>;
    };
    expect(root.overrides?.['onnxruntime-web']).toBe('1.31.1');
    expect(lock.packages['node_modules/onnxruntime-web']?.version).toBe('1.31.1');
  });
});

describe('onnxruntime-node install', () => {
  it('skips the node runtime install script', () => {
    const npmrc = readFileSync('.npmrc', 'utf8');
    expect(npmrc).toMatch(/^onnxruntime-node-install=skip$/m);
  });
});
