import { describe, expect, it } from 'vitest';
import {
  analysisKey,
  audioKey,
  frameKey,
  hlsPrefix,
  parseUploadKey,
  posterKey,
  uploadKeyPrefix,
  keyHoldsAddress,
  safeFilename,
  sourceFileKey,
  titleFromFilename,
  versionSourceKey,
} from './storage-keys.js';

const V = '01ARYZ6S41TSV4RRFFQ69G5FAV';
const VER = '01ARYZ6S41TSV4RRFFQ69G5FAW';
const SRC = '01ARYZ6S41TSV4RRFFQ69G5FAX';

describe('safeFilename', () => {
  it.each([
    ['talk.mp4', 'talk.mp4'],
    ['My Talk (final v2).mp4', 'My-Talk-final-v2-.mp4'],
    ['a/b\\c:d*e?.mov', 'a-b-c-d-e-.mov'],
    ['résumé 日本語.mp4', 'r-sum-.mp4'],
    ['a   b---c.mp4', 'a-b-c.mp4'],
    ['a....b.mp4', 'a.b.mp4'],
    ['.hidden.mp4', 'hidden.mp4'],
    ['...', 'file'],
    ['', 'file'],
    ['..', 'file'],
    ['../../etc/passwd', '-.-etc-passwd'],
  ])('%j -> %j', (input, expected) => {
    expect(safeFilename(input)).toBe(expected);
  });

  it('never returns an empty name or one starting with a dot', () => {
    for (const name of ['', '.', '..', '.env', '. .', '\u0000', '\n.a']) {
      const out = safeFilename(name);
      expect(out.length).toBeGreaterThan(0);
      expect(out.startsWith('.')).toBe(false);
      expect(out).toMatch(/^[A-Za-z0-9._-]+$/);
    }
  });

  it('caps the name at 120 characters and keeps a short extension', () => {
    const long = `${'x'.repeat(300)}.mp4`;
    const out = safeFilename(long);
    expect(out).toHaveLength(120);
    expect(out.endsWith('.mp4')).toBe(true);
    expect(safeFilename('y'.repeat(300))).toHaveLength(120);
  });
});

describe('titleFromFilename', () => {
  it.each([
    ['Talk to Data.mp4', 'Talk to Data'],
    ['  spaced name .mov ', 'spaced name'],
    ['archive.tar.gz', 'archive.tar'],
    ['noext', 'noext'],
    ['.mp4', '.mp4'],
    ['', 'Untitled'],
    ['   ', 'Untitled'],
  ])('%j -> %j', (input, expected) => {
    expect(titleFromFilename(input)).toBe(expected);
  });

  it('is at most 200 characters', () => {
    expect(titleFromFilename(`${'t'.repeat(500)}.mp4`)).toHaveLength(200);
  });
});

describe('storage keys', () => {
  it('builds the layout the spec fixes', () => {
    expect(versionSourceKey(V, VER, 'My Talk.mp4')).toBe(
      `videos/${V}/versions/${VER}/source/My-Talk.mp4`,
    );
    expect(hlsPrefix(V, VER, '720p')).toBe(`videos/${V}/versions/${VER}/hls/720p`);
    expect(posterKey(V, VER)).toBe(`videos/${V}/versions/${VER}/poster.jpg`);
    expect(frameKey(V, VER, 3)).toBe(`videos/${V}/versions/${VER}/frames/3.jpg`);
    expect(audioKey(V, VER, 2)).toBe(`videos/${V}/versions/${VER}/audio/2.mp3`);
    expect(analysisKey(V, VER)).toBe(`videos/${V}/versions/${VER}/analysis/media.json`);
    expect(sourceFileKey(V, SRC, 'raw take 1.braw')).toBe(`sources/${V}/${SRC}/raw-take-1.braw`);
  });

  it('parses upload keys back into their ids', () => {
    expect(parseUploadKey(versionSourceKey(V, VER, 'a.mp4'))).toEqual({
      kind: 'final',
      videoId: V,
      versionId: VER,
    });
    expect(parseUploadKey(sourceFileKey(V, SRC, 'a.zip'))).toEqual({
      kind: 'source',
      videoId: V,
      sourceId: SRC,
    });
    expect(parseUploadKey('videos/x/versions/y/hls/720p/a.ts')).toBeNull();
    expect(parseUploadKey('garbage')).toBeNull();
  });

  it('drops the filename segment from an upload key and nothing else', () => {
    const finalName = 'My-Talk.mp4';
    const sourceName = 'raw-take-1.braw';
    const finalKey = versionSourceKey(V, VER, 'My Talk.mp4');
    const sourceKey = sourceFileKey(V, SRC, 'raw take 1.braw');
    expect(uploadKeyPrefix(finalKey)).toBe(`videos/${V}/versions/${VER}/source`);
    expect(uploadKeyPrefix(sourceKey)).toBe(`sources/${V}/${SRC}`);
    expect(uploadKeyPrefix(finalKey)).not.toContain(finalName);
    expect(uploadKeyPrefix(sourceKey)).not.toContain(sourceName);
    expect(uploadKeyPrefix('videos/x/versions/y/hls/720p/a.ts')).toBeNull();
    expect(uploadKeyPrefix('garbage')).toBeNull();
  });

  it('matches the safe form of an address in the filename segment', () => {
    const email = 'buyer@client.test';
    expect(keyHoldsAddress(versionSourceKey('v', 'ver', `${email}.mp4`), email)).toBe(true);
    expect(keyHoldsAddress(versionSourceKey('v', 'ver', `notes ${email}.mp4`), email)).toBe(true);
    expect(keyHoldsAddress(versionSourceKey('v', 'ver', `${email}.mp4`), 'other@client.test')).toBe(
      false,
    );
    expect(keyHoldsAddress(versionSourceKey('v', 'ver', 'joann@x.com.mp4'), 'ann@x.com')).toBe(
      false,
    );
    expect(keyHoldsAddress(versionSourceKey('v', 'ver', 'ann@x.com.au.mp4'), 'ann@x.com')).toBe(
      false,
    );
    expect(keyHoldsAddress(versionSourceKey('v', 'ver', 'x.ann@x.com.mp4'), 'ann@x.com')).toBe(
      false,
    );
  });
});
