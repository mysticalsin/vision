import { landingSourceNote, playableVideoSrc, type ComposedPage } from './landing.js';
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

/** Film, work, and story as read from our own page. */
export interface LandingSurfaceReading {
  films: readonly string[];
  work: readonly string[];
  story: { title: string; summary: string; outcome: string };
}

function sameLines(expected: readonly string[], read: readonly string[]): boolean {
  return expected.length === read.length && expected.every((line, index) => line === read[index]);
}

function line(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * The film, the work, and the story on our own page, against the page that was composed.
 * A region name with nothing inside it does not match.
 */
export function reconLandingSurfaces(
  page: ComposedPage,
  reading: LandingSurfaceReading,
): { passed: boolean; findings: readonly string[] } {
  const findings: string[] = [];
  const films = page.videos.flatMap((video) => {
    const src = playableVideoSrc(video.src);
    return src ? [src] : [];
  });
  if (
    !sameLines(
      films,
      reading.films.map((src) => src.trim()),
    )
  ) {
    findings.push('The film on the page does not match the landing.');
  }
  const work = page.sections
    .filter((section) => section.kind === 'work')
    .map((section) => line(section.body));
  if (
    !sameLines(
      work,
      reading.work.map((item) => line(item)),
    )
  ) {
    findings.push('The work on the page does not match the landing.');
  }
  const story = page.sections.find((section) => section.kind === 'story');
  const outcome = page.sections.find((section) => section.kind === 'outcome');
  const read = reading.story;
  if (
    line(read.title) !== line(story?.heading ?? '') ||
    line(read.summary) !== line(story?.body ?? '') ||
    line(read.outcome) !== line(outcome?.body ?? '')
  ) {
    findings.push('The story on the page does not match the landing.');
  }
  return { passed: findings.length === 0, findings };
}

/** Headline, lede, and hero kicker as read from our own page. */
export interface LandingHeroReading {
  headline: string;
  lede: string;
  kicker: string;
}

/**
 * The hero copy on our own page, against the page that was composed.
 * The film, the work, and the story are a separate reading.
 */
export function reconLandingHero(
  page: ComposedPage,
  reading: LandingHeroReading,
): { passed: boolean; findings: readonly string[] } {
  const findings: string[] = [];
  if (line(reading.headline) !== line(page.headline)) {
    findings.push('The headline on the page does not match the landing.');
  }
  if (line(reading.lede) !== line(page.lede)) {
    findings.push('The lede on the page does not match the landing.');
  }
  const kicker = page.name.trim() === '' ? '' : `Work with ${page.name.trim()}`;
  if (line(reading.kicker) !== kicker) {
    findings.push('The kicker on the page does not match the landing.');
  }
  return { passed: findings.length === 0, findings };
}

/** Flag, prepared line, and source note as read from our own page. */
export interface LandingIdentityReading {
  flag: string;
  prepared: string;
  source: string;
}

/**
 * The identity lines on our own page, against the page that was composed.
 * The hero, the film, the work, and the story are separate readings.
 */
export function reconLandingIdentity(
  page: ComposedPage,
  reading: LandingIdentityReading,
): { passed: boolean; findings: readonly string[] } {
  const findings: string[] = [];
  const flag = page.anonymized ? 'Anonymized' : 'Not anonymized';
  if (line(reading.flag) !== flag)
    findings.push('The flag on the page does not match the landing.');
  if (line(reading.prepared) !== 'Prepared with Vision') {
    findings.push('The prepared line on the page does not match the landing.');
  }
  if (line(reading.source) !== line(landingSourceNote(page.origin))) {
    findings.push('The source on the page does not match the landing.');
  }
  return { passed: findings.length === 0, findings };
}
