import { GEMINI_BASE_URL, normalizeProviderBaseUrl } from './providerBaseUrl';
import { inferProviderAuthMode, type AiCliProviderAuthFields } from './providerAuth';

export const agentTools = ['claude', 'codex', 'antigravity'] as const;
export type AgentTool = (typeof agentTools)[number];
export function enabledAgents(state: import('vscode').Memento): readonly AgentTool[] {
  return state.get<readonly AgentTool[]>('enabledAgents') ?? agentTools;
}

export const agents = {
  claude: { name: 'Claude Code', command: 'claude', brand: 'claudecode', guide: 'https://code.claude.com/docs/en/setup' },
  codex: { name: 'Codex', command: 'codex', brand: 'codex', guide: 'https://developers.openai.com/codex/cli/' },
  antigravity: {
    name: 'Antigravity CLI', command: 'agy', brand: 'antigravity',
    guide: 'https://antigravity.google/docs/getting-started/?tab=cli',
  },
} as const;
export type AgentAction = 'install' | 'update';
export type AgentProblem = 'offline' | 'unsupported' | 'version' | 'npm' | 'installFailed' | 'verification' | 'busy' | 'stale';
export interface AgentStatus {
  path?: string;
  version?: string;
  latest?: string;
  action?: AgentAction;
  problem?: AgentProblem;
  busy?: AgentAction;
}
export function isGeminiProvider(p: AiCliProviderAuthFields): boolean {
  return normalizeProviderBaseUrl(p.baseUrl) === GEMINI_BASE_URL && inferProviderAuthMode(p) === 'api';
}

export const CODEX_ACCOUNT_ID = '__codex_account__';

// Links are fixed and resolved again on the extension host, never supplied by the webview.
export const accountLinks = {
  codex: 'https://chatgpt.com/codex/settings/usage',
  openai: 'https://platform.openai.com/settings/organization/billing/overview',
  claude: 'https://claude.ai/settings/usage',
  anthropic: 'https://platform.claude.com/settings/billing',
  deepseek: 'https://platform.deepseek.com/',
  gemini: 'https://aistudio.google.com/billing',
  openrouter: 'https://openrouter.ai/credits',
} as const;
export type AccountSite = keyof typeof accountLinks;
export function accountSite(p: AiCliProviderAuthFields): AccountSite | undefined {
  try {
    const u = new URL(p.baseUrl);
    if (u.protocol !== 'https:' || u.port || u.username || u.password) {
      return;
    }
    const subscription = inferProviderAuthMode(p) === 'subscription';
    switch (u.hostname) {
      case 'api.openai.com':
        return subscription ? 'codex' : 'openai';
      case 'api.anthropic.com':
        return subscription ? 'claude' : 'anthropic';
      case 'api.deepseek.com':
        return 'deepseek';
      case 'generativelanguage.googleapis.com':
        return 'gemini';
      case 'openrouter.ai':
        return 'openrouter';
    }
  } catch {
    return;
  }
}
