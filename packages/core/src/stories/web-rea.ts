import { playableVideoSrc } from './landing.js';
import { publicLandingDocuments } from './landing-share.js';

/** What a shared page offers: the films it can play, the files the sender turned on, and the watermark. */
export interface ShareOffer {
  films: readonly string[];
  documents: readonly { label: string; href: string }[];
  /** The viewer's address when the sender turned the watermark on. Null when it is off. */
  watermark: string | null;
}

/**
 * The offer a visitor should see. A library id is not a film the page can play.
 * Download off means no file links.
 */
export function shareOffer(input: {
  token: string;
  download: boolean;
  videos: readonly { src: string }[];
  /** The viewer's address when the sender turned the watermark on. */
  watermark?: string | null;
}): ShareOffer {
  const films = input.videos.flatMap((video) => {
    const src = playableVideoSrc(video.src);
    return src ? [src] : [];
  });
  const watermark = input.watermark?.trim() ? input.watermark.trim() : null;
  return { films, documents: publicLandingDocuments(input.token, input.download), watermark };
}

/** A browser reading of our own share page against the offer. */
export function reconShareOffer(
  expected: ShareOffer,
  reading: ShareOffer,
): { passed: boolean; findings: readonly string[] } {
  const findings: string[] = [];
  const sameFilms =
    expected.films.length === reading.films.length &&
    expected.films.every((src, index) => reading.films[index] === src);
  if (!sameFilms) findings.push('The film on the page does not match the share.');
  const expectedHrefs = expected.documents.map((item) => item.href);
  const readHrefs = reading.documents.map((item) => item.href);
  const sameDocuments =
    expectedHrefs.length === readHrefs.length &&
    expectedHrefs.every((href, index) => readHrefs[index] === href);
  if (!sameDocuments) findings.push('The document links do not match the share.');
  const expectedNames = expected.documents.map((item) => item.label);
  const readNames = reading.documents.map((item) => item.label);
  const sameNames =
    expectedNames.length === readNames.length &&
    expectedNames.every((label, index) => readNames[index] === label);
  if (!sameNames) findings.push('The document names do not match the share.');
  if (expected.watermark !== reading.watermark) {
    findings.push('The watermark does not match the share.');
  }
  return { passed: findings.length === 0, findings };
}
