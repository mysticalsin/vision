import { containsControlChar, PDF_LIB_STAMP_BYTES, stampPdfIncremental } from '@vision/core';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

/** Stamps a PDF with the viewer address. Null means the file cannot be stamped, so it is not sent. */
export async function stampPdf(bytes: Uint8Array, email: string): Promise<Uint8Array | null> {
  if (email.length === 0 || email.length > 320 || containsControlChar(email)) return null;
  if (bytes.byteLength > PDF_LIB_STAMP_BYTES) return stampPdfIncremental(bytes, email);
  try {
    const document = await PDFDocument.load(bytes);
    const font = await document.embedFont(StandardFonts.Helvetica);
    for (const page of document.getPages()) {
      const { height } = page.getSize();
      page.drawText(email, {
        x: 36,
        y: Math.max(36, height / 2),
        size: 16,
        font,
        color: rgb(0.55, 0.12, 0.12),
        opacity: 0.55,
        rotate: degrees(-28),
      });
    }
    document.setSubject(email);
    return document.save({ useObjectStreams: false });
  } catch {
    return null;
  }
}
