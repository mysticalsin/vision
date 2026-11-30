import { describe, expect, it } from 'vitest';
import { LLM_PROVIDERS, llmProvider, modelKeyStatus } from './provider.js';

describe('bid model providers', () => {
  it('offers Anthropic and Gemini, and leaves room to add another LLM by name', () => {
    expect(LLM_PROVIDERS.map((item) => item.id)).toEqual(['anthropic', 'gemini']);
    expect(llmProvider('anthropic')?.label).toBe('Anthropic');
    expect(llmProvider('gemini')?.label).toBe('Gemini');
    expect(llmProvider('other')).toBeNull();
    expect(llmProvider('')).toBeNull();
  });

  it('names a saved provider and stays quiet when no key is saved', () => {
    expect(modelKeyStatus(null)).toBe('No model key is saved.');
    expect(modelKeyStatus('anthropic')).toBe('An Anthropic key is saved.');
    expect(modelKeyStatus('gemini')).toBe('A Gemini key is saved.');
  });
});
