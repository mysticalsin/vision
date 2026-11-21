import { describe, expect, it } from 'vitest';
import { readUpload } from './upload.js';

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const reviewed = {
  title: 'Scan',
  ocrText: 'Northwind keeps the regional proposal',
  ocrConfidence: '90',
  ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
  ocrLanguage: 'eng',
  ocrScript: 'Latin',
};

describe('upload raster guard', () => {
  it('refuses a huge declared image even when reviewed text is supplied', async () => {
    const file = new File([png(30_000, 30_000)], 'big.png', { type: 'image/png' });
    await expect(readUpload(file, reviewed, 'actor', 1)).rejects.toThrow('That file is too large');
  });

  it('refuses a JPEG that declares no size', async () => {
    const file = new File([Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)], 'scan.jpg', {
      type: 'image/jpeg',
    });
    await expect(readUpload(file, reviewed, 'actor', 1)).rejects.toThrow(
      "This image type isn't supported",
    );
  });

  it('refuses a WebP renamed as a png', async () => {
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const file = new File([webp], 'scan.png', { type: 'image/png' });
    await expect(readUpload(file, reviewed, 'actor', 1)).rejects.toThrow(
      'That file type is not supported',
    );
  });
});
