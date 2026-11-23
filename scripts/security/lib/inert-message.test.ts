import { describe, expect, it } from 'vitest';
import { screeningMessageIsInert, screeningMessageWithheld } from './inert-message.ts';

const headers = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
};

describe('screeningMessageIsInert', () => {
  it('does not throw when the unverified landing withholds the message', () => {
    expect(
      screeningMessageIsInert({
        headers,
        json: { state: 'active', title: '<img src=x onerror="window.__xss=1">' },
      }),
    ).toBe(false);
  });

  it('passes only when the message string still contains the payload, as JSON with nosniff', () => {
    expect(
      screeningMessageIsInert({
        headers,
        json: { message: '<img src=x onerror="window.__xss=1">\nrest' },
      }),
    ).toBe(true);
    expect(screeningMessageIsInert({ headers, json: { message: 'hello' } })).toBe(false);
    expect(
      screeningMessageIsInert({
        headers: { ...headers, 'content-type': 'text/html' },
        json: { message: '<img src=x onerror="window.__xss=1">' },
      }),
    ).toBe(false);
    expect(
      screeningMessageIsInert({
        headers: { ...headers, 'x-content-type-options': undefined },
        json: { message: '<img src=x onerror="window.__xss=1">' },
      }),
    ).toBe(false);
    expect(screeningMessageIsInert({ headers, json: null })).toBe(false);
  });

  it('treats an absent message field as withheld', () => {
    expect(screeningMessageWithheld({ state: 'active', title: 'x' })).toBe(true);
    expect(screeningMessageWithheld({ message: '<img src=x' })).toBe(false);
    expect(screeningMessageWithheld(null)).toBe(false);
  });
});
