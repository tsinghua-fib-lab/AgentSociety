export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const OFFICIAL_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const OFFICIAL_OPENAI_BASE_URL = 'https://api.openai.com/v1';

export type AiCliApiKind = 'anthropic' | 'openai';

export function normalizeProviderBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/** A vendor version prefix replaces the OpenAI /v1 prefix, including for model discovery. */
export function versionedProviderBaseUrl(baseUrl: string): string {
  const base = normalizeProviderBaseUrl(baseUrl);
  return base === GEMINI_BASE_URL || /\/v\d+(?:[a-z]+\d*)?$/i.test(base) ? base : `${base}/v1`;
}
