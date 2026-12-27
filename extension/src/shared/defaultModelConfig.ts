import type { ConfigValues } from '../webview/configPage/types';

/** Includes the API key. For transient comparisons only, never persist this string. */
export function modelValidationInput(values: Partial<ConfigValues>): string {
  return JSON.stringify([
    values.llmApiKey, values.llmApiBase, values.llmModel, values.llmApiType || 'openai',
    values.llmThinking || '', values.llmThinkingFormat || '', values.llmTemperature || '',
  ]);
}
