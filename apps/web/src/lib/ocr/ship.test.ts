import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const webRoot = process.cwd();

function guardStatus(extra: Record<string, string | undefined>): number | null {
  const env = { ...process.env };
  delete env.VITE_OCR_BENCH;
  delete env.E2E_PORT;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const result = spawnSync(
    process.execPath,
    [join(webRoot, '../../scripts/check-ocr-bench-build.mjs')],
    {
      env,
      encoding: 'utf8',
    },
  );
  return result.status;
}

function javascriptUnder(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) files.push(...javascriptUnder(path));
    else if (name.name.endsWith('.js')) files.push(path);
  }
  return files;
}

describe('production build', () => {
  it('runs the recognition-check guard and treats an empty port as unset', () => {
    expect(guardStatus({})).toBe(0);
    expect(guardStatus({ VITE_OCR_BENCH: '1' })).toBe(1);
    expect(guardStatus({ VITE_OCR_BENCH: '1', E2E_PORT: '' })).toBe(1);
    expect(guardStatus({ VITE_OCR_BENCH: '1', E2E_PORT: '8788' })).toBe(0);
  });

  it('leaves the recognition check out of a production bundle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vision-bundle-'));
    const env = { ...process.env };
    delete env.VITE_OCR_BENCH;
    delete env.E2E_PORT;
    const result = spawnSync('npx', ['vite', 'build', '--outDir', dir, '--emptyOutDir'], {
      cwd: webRoot,
      env,
      encoding: 'utf8',
    });
    try {
      expect(result.status, result.stderr).toBe(0);
      const source = javascriptUnder(dir)
        .map((file) => readFileSync(file, 'utf8'))
        .join('\n');
      expect(source).not.toContain('attachOcrBench');
      expect(source).not.toContain('__ocrBench');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);

  it('keeps the upstream MIT licence text', () => {
    const notice = readFileSync(join(webRoot, 'src/lib/ocr/NOTICE'), 'utf8');
    expect(notice).toContain(
      'Source studied: Baidu Unlimited-OCR (github.com/baidu/Unlimited-OCR), MIT licence, ideas only.',
    );
    expect(notice).toContain('Copyright (c) 2026 Baidu');
    expect(notice).toContain('Permission is hereby granted, free of charge');
    expect(notice).toContain('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND');
  });
});
