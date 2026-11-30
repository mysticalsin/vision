/**
 * Providers a bid pipeline can keep a key for.
 * Anthropic and Gemini are the ones staff can pick. Another LLM is added by
 * appending to this list. This module does not choose a host, and it does not
 * store a key.
 */

export const LLM_PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'gemini', label: 'Gemini' },
] as const;

export type LlmProviderId = (typeof LLM_PROVIDERS)[number]['id'];

export interface LlmProvider {
  id: LlmProviderId;
  label: string;
}

export function llmProvider(id: string): LlmProvider | null {
  return LLM_PROVIDERS.find((item) => item.id === id) ?? null;
}

/** The sentence under the key field. A saved key is named. An empty one is not. */
export function modelKeyStatus(provider: LlmProviderId | null): string {
  const known = provider ? llmProvider(provider) : null;
  if (!known) return 'No model key is saved.';
  const article = /^[AEIOU]/i.test(known.label) ? 'An' : 'A';
  return `${article} ${known.label} key is saved.`;
}
