import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const webRoot = process.cwd();

describe('production build', () => {
  it('does not enable the recognition check', () => {
    const web = JSON.parse(readFileSync(join(webRoot, 'package.json'), 'utf8')) as {
      scripts: { build: string };
    };
    expect(web.scripts.build).toContain('check-ocr-bench-build');
    const root = JSON.parse(readFileSync(join(webRoot, '../../package.json'), 'utf8')) as {
      scripts: { build: string; deploy: string };
    };
    expect(root.scripts.build).not.toContain('VITE_OCR_BENCH');
    expect(root.scripts.deploy).not.toContain('VITE_OCR_BENCH');
  });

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
