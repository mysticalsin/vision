import { describe, expect, it } from 'vitest';
import { forwardBufferSeconds, resumeSeekReady, resumeStep, type ResumeSeek } from './resume-seek';

/** The first fixture segment covers 0.2s–6s after hls.js shifts its 1.6s timestamps. */
const covered: ResumeSeek = {
  startSeconds: 2,
  readyState: 1,
  seeking: false,
  inflight: 0,
  buffered: [[0.2, 6]],
  currentTime: 0,
};

describe('resumeSeekReady', () => {
  it('waits while a segment request is still in flight', () => {
    expect(resumeSeekReady({ ...covered, inflight: 1 })).toBe(false);
  });

  it('waits until the start time is inside a buffered range', () => {
    expect(resumeSeekReady({ ...covered, buffered: [[0.2, 1.5]] })).toBe(false);
  });

  it('seeks once metadata is in, nothing is downloading, and the start time is buffered', () => {
    expect(resumeSeekReady(covered)).toBe(true);
  });

  it('does not seek again once the playhead is already there', () => {
    expect(resumeSeekReady({ ...covered, currentTime: 2.05 })).toBe(false);
  });

  it('does not seek when playback starts at the beginning', () => {
    expect(resumeSeekReady({ ...covered, startSeconds: 0 })).toBe(false);
  });
});

describe('resumeStep', () => {
  it('points the loader at a start past the forward buffer instead of waiting', () => {
    // 1080p at 5 Mbps: hls.js stops filling about 96s ahead of a paused playhead.
    const cap = forwardBufferSeconds(5_000_000);
    expect(cap).toBe(96);
    expect(
      resumeStep({
        startSeconds: 10 * 60,
        readyState: 1,
        seeking: false,
        inflight: 0,
        buffered: [[0, cap]],
        currentTime: 0,
        cancelled: false,
        directed: false,
        forwardSeconds: cap,
      }),
    ).toBe('direct');
  });

  it('does not direct the loader while a segment request is in flight', () => {
    const cap = forwardBufferSeconds(5_000_000);
    expect(
      resumeStep({
        startSeconds: 10 * 60,
        readyState: 1,
        seeking: false,
        inflight: 1,
        buffered: [[0, cap]],
        currentTime: 0,
        cancelled: false,
        directed: false,
        forwardSeconds: cap,
      }),
    ).toBe('wait');
  });

  it('waits for a start the forward buffer will fetch, instead of seeking onto the in-flight segment', () => {
    // The 480p fixture is ~226 kbps, so the horizon is the 600s cap. 7s is inside seg_00001.
    const horizon = forwardBufferSeconds(225_600);
    expect(horizon).toBe(600);
    expect(
      resumeStep({
        startSeconds: 7,
        readyState: 1,
        seeking: false,
        inflight: 0,
        buffered: [[0.2, 6]],
        currentTime: 0,
        cancelled: false,
        directed: false,
        forwardSeconds: horizon,
      }),
    ).toBe('wait');
  });

  it('seeks once the segment that contains the start has buffered and nothing is in flight', () => {
    expect(
      resumeStep({
        startSeconds: 7,
        readyState: 1,
        seeking: false,
        inflight: 0,
        buffered: [[0.2, 9.9]],
        currentTime: 0,
        cancelled: false,
        directed: false,
        forwardSeconds: 600,
      }),
    ).toBe('seek');
  });

  it('reads the live buffer settings when hls.js is not on its defaults', () => {
    expect(forwardBufferSeconds(50_000_000)).toBe(30);
    expect(forwardBufferSeconds(50_000_000, { maxBufferLength: 10 })).toBe(10);
  });

  it('seeks to the end of a 45s video when the start is 60s and still inside the horizon', () => {
    // 60s is inside a 96s forward buffer, so it never becomes `direct`, and no range covers 60s.
    const horizon = forwardBufferSeconds(5_000_000);
    expect(horizon).toBe(96);
    expect(
      resumeStep({
        startSeconds: 60,
        durationSeconds: 45,
        readyState: 1,
        seeking: false,
        inflight: 0,
        buffered: [[0, 44.8]],
        currentTime: 0,
        cancelled: false,
        directed: false,
        forwardSeconds: horizon,
      }),
    ).toBe('seek');
  });

  it('a viewer seek cancels the pending resume even after the original start is buffered', () => {
    expect(
      resumeStep({
        ...covered,
        startSeconds: 120,
        currentTime: 40,
        buffered: [[0, 130]],
        cancelled: true,
        directed: true,
        forwardSeconds: 96,
      }),
    ).toBe('done');
  });
});
