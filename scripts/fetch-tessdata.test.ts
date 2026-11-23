import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchTessdata, sha256Hex } from './fetch-tessdata.mjs';

const GOOD = Buffer.from('good');
const ENTRY = {
  name: 'eng.traineddata.gz',
  size: GOOD.length,
  sha256: sha256Hex(GOOD),
};

function manifest() {
  return {
    source: { repo: 'example/tessdata', commit: 'a'.repeat(40), path: '4.0.0_best_int' },
    files: [ENTRY],
  };
}

function okFetch(body: Buffer): typeof fetch {
  return (async () => new Response(body)) as typeof fetch;
}

const dirs: string[] = [];

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tessdata-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('fetchTessdata', () => {
  it('writes a file that matches the manifest and does not call the network again', async () => {
    const cacheDir = temp();
    const outDir = temp();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(GOOD);
    }) as typeof fetch;
    await fetchTessdata({ manifest: manifest(), cacheDir, outDir, fetchImpl });
    await fetchTessdata({ manifest: manifest(), cacheDir, outDir, fetchImpl });
    expect(readFileSync(join(outDir, ENTRY.name))).toEqual(GOOD);
    expect(calls).toBe(1);
  });

  it('fails closed on a sha256 mismatch and does not publish the file', async () => {
    const cacheDir = temp();
    const outDir = temp();
    await expect(
      fetchTessdata({
        manifest: manifest(),
        cacheDir,
        outDir,
        fetchImpl: okFetch(Buffer.from('bad!')),
      }),
    ).rejects.toThrow(/sha256/);
    expect(existsSync(join(outDir, ENTRY.name))).toBe(false);
    expect(existsSync(join(cacheDir, ENTRY.name))).toBe(false);
  });

  it('fails closed on a size mismatch', async () => {
    await expect(
      fetchTessdata({
        manifest: manifest(),
        cacheDir: temp(),
        outDir: temp(),
        fetchImpl: okFetch(Buffer.from('no')),
      }),
    ).rejects.toThrow(/size/);
  });

  it('fails closed when the download is refused', async () => {
    const fetchImpl = (async () => new Response('no', { status: 404 })) as typeof fetch;
    await expect(
      fetchTessdata({ manifest: manifest(), cacheDir: temp(), outDir: temp(), fetchImpl }),
    ).rejects.toThrow(/404/);
  });

  it('the committed manifest names every hosted language and no network', () => {
    const file = new URL('./tessdata.manifest.json', import.meta.url);
    const body = JSON.parse(readFileSync(file, 'utf8')) as {
      source: { repo: string; commit: string; path: string };
      files: { name: string; size: number; sha256: string }[];
    };
    expect(body.source.repo).toBe('naptha/tessdata');
    expect(body.source.commit).toBe('806cd9adc8c6e8abc11c782db1818c990576bebc');
    expect(body.source.path).toBe('4.0.0_best_int');
    expect(body.files.length).toBe(124);
    const names = new Set(body.files.map((entry) => entry.name));
    expect(names.has('eng.traineddata.gz')).toBe(true);
    expect(names.has('fra.traineddata.gz')).toBe(true);
    expect(names.has('por.traineddata.gz')).toBe(true);
    expect(names.has('jpn.traineddata.gz')).toBe(true);
    expect(names.has('osd.traineddata.gz')).toBe(true);
    for (const entry of body.files) {
      expect(entry.size).toBeGreaterThan(0);
      expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });
});
