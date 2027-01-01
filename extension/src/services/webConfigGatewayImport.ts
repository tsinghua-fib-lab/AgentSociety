import { parseBaseUrl } from '../aiCli/officialEndpoints';
import { versionedProviderBaseUrl } from '../aiCli/providerBaseUrl';
import { isFiblabUpstream } from '../shared/gatewayModelPricing';
import type {
  ImportedModelDefaults,
  ImportedModelOptions,
} from '../webview/configPage/types';

export type WebImportGatewayProviderDraft = {
  name: string;
  baseUrl: string;
  apiKey: string;
  webAccountRef?: string;
  apiKind: 'openai';
  model?: string;
  codexModel?: string;
  sonnetModel?: string;
  opusModel?: string;
  fableModel?: string;
  haikuModel?: string;
  codexEnable1m?: boolean;
  codexContextWindow?: number;
};

/** Compare the effective OpenAI endpoint without rewriting the user's saved address. */
export function webGatewayEndpoint(baseUrl: string): string | undefined {
  const url = parseBaseUrl(baseUrl);
  if (!url || url.username || url.password || url.search || url.hash) { return undefined; }
  return versionedProviderBaseUrl(url.href);
}

/** Only select models in this account's capability-filtered catalog. */
export function selectModel(choices: string[], ...preferred: (string | undefined)[]): string {
  return preferred.find(name => name && choices.includes(name)) ?? choices[0] ?? '';
}

export function buildGatewayProviderFromWebImport(
  apiKey: string, baseUrl: string, models: ImportedModelOptions, defaults: Partial<ImportedModelDefaults>
): WebImportGatewayProviderDraft {
  const claude = models.claudeCode;
  const model = selectModel(claude, defaults.claudeCode, defaults.simulation);
  const opus = selectModel(claude, defaults.claudeCodeOpus, model);
  const codexModel = selectModel(models.openaiCompatible, defaults.codex, defaults.coder, defaults.simulation);
  const window = codexModel === defaults.codex ? defaults.codexContextWindow : null;
  const context = window && Number.isInteger(window) && window >= 1024 && window <= 10_000_000 ? window : undefined;
  return {
    name: isFiblabUpstream(baseUrl) ? 'Fiblab' : 'AgentSociety Web',
    baseUrl, apiKey, apiKind: 'openai', model, codexModel,
    sonnetModel: selectModel(claude, defaults.claudeCodeSonnet, model),
    opusModel: opus,
    fableModel: selectModel(claude, defaults.claudeCodeFable, opus),
    haikuModel: selectModel(claude, defaults.claudeCodeHaiku, model),
    codexEnable1m: !!context && context >= 1_000_000,
    codexContextWindow: context,
  };
}
