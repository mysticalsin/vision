import { describe, expect, it } from 'vitest';
import {
  CLEAN_P95_FACTOR,
  CLEAN_P95_SLACK_MS,
  DEGRADED_P95_FACTOR,
  DEGRADED_P95_SLACK_MS,
  cer,
  normalizeOcrText,
  percentile,
  wer,
  withinLatencyBudget,
} from './score';

describe('error rates', () => {
  it('counts a substitution and ignores a line break', () => {
    expect(cer('cat', 'car')).toBeCloseTo(1 / 3);
    expect(cer('a\nb', 'a b')).toBe(0);
    expect(cer('', '')).toBe(0);
    expect(cer('x', '')).toBe(1);
    expect(normalizeOcrText('a  \n b')).toBe('a b');
  });

  it('counts words after the same whitespace fold', () => {
    expect(wer('the cat sat', 'the dog sat')).toBeCloseTo(1 / 3);
    expect(wer('a b', 'a  b')).toBe(0);
  });
});

describe('latency budget', () => {
  it('uses nearest rank for p50 and p95', () => {
    expect(percentile([10, 20, 30, 40, 50], 0.5)).toBe(30);
    expect(percentile([10, 20, 30, 40, 50], 0.95)).toBe(50);
    expect(percentile([], 0.5)).toBe(0);
  });

  it('allows a small clean-page slack and one degraded retry', () => {
    expect(CLEAN_P95_FACTOR).toBe(1.15);
    expect(CLEAN_P95_SLACK_MS).toBe(750);
    expect(DEGRADED_P95_FACTOR).toBe(3);
    expect(DEGRADED_P95_SLACK_MS).toBe(1000);
    expect(withinLatencyBudget('clean', 1000, 1200)).toBe(true);
    expect(withinLatencyBudget('clean', 1000, 2000)).toBe(false);
    expect(withinLatencyBudget('degraded', 1000, 4000)).toBe(true);
    expect(withinLatencyBudget('degraded', 1000, 4001)).toBe(false);
  });
});
