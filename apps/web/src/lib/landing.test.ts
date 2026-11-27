import { describe, expect, it } from 'vitest';
import { landingEmail, viewEventRequest } from './landing';

describe('viewEventRequest', () => {
  it('sends a view only after an allow', () => {
    expect(viewEventRequest(null)).toBeNull();
    expect(viewEventRequest(false)).toBeNull();
    expect(viewEventRequest(true)).toEqual({ type: 'view' });
  });
});

describe('landingEmail', () => {
  it('names an empty or unusable address and keeps a real one', () => {
    expect(landingEmail('  ')).toEqual({ message: 'Enter an email address.' });
    expect(landingEmail('not-an-email')).toEqual({ message: 'Enter a valid email address.' });
    expect(landingEmail('a@b')).toEqual({ message: 'Enter a valid email address.' });
    expect(landingEmail('  Ada@Example.com ')).toEqual({ email: 'ada@example.com' });
  });
});
