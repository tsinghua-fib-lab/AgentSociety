import {
  findPresetByUrl,
  inferCodexWireFromBaseUrl,
  CLAUDE_PROVIDER_PRESETS,
  CODEX_PROVIDER_PRESETS,
  type AiCliProviderPreset,
} from './providerPresets';
import {
  inferProviderAuthMode,
  providerSupportsRole,
  providerHasConfiguredCredentials,
} from './providerAuth';
import { inferApiKindFromBaseUrl, OFFICIAL_ANTHROPIC_BASE_URL, OFFICIAL_OPENAI_BASE_URL } from './officialEndpoints';
import type { AiCliProviderRecord } from '../webview/configPage/aiCliProviderTypes';
import { isFiblabUpstream } from '../shared/gatewayModelPricing';

export type SetupClient = 'claude' | 'codex';
export type SetupChoice = {
  id: string;
  name: string;
  endpoints: AiCliProviderPreset[];
  remote?: 'magpie' | 'litellm';
};

export type ProviderGroup = 'subscription' | 'plan' | 'api' | 'remote' | 'custom';
const groupOrder: ProviderGroup[] = ['subscription', 'plan', 'api', 'remote', 'custom'];

export function presetGroup(preset: AiCliProviderPreset): 'remote' | 'plan' | 'api' {
  const id = preset.brand ?? preset.id;
  if (['openrouter', 'vercel', 'siliconflow'].includes(id)) { return 'remote'; }
  return preset.planKind ? 'plan' : 'api';
}

/** A Web import can be grouped as a gateway even when its usage API is unknown. */
export function remoteGatewayBrand(p: AiCliProviderRecord) {
  const mode = p.usageQuery?.mode;
  if (mode === 'litellm' || mode === 'magpie') { return mode; }
  if (isFiblabUpstream(p.baseUrl.trim()) ||
      (p.source === 'web' && !findPresetByUrl(p.baseUrl, p.apiKind))) { return 'litellm'; }
}

// Classify by connection metadata. User-defined names never confer an official brand.
export function providerIdentity(p: AiCliProviderRecord): { group: ProviderGroup; brand: string } {
  if (inferProviderAuthMode(p) === 'subscription') {
    if (providerSupportsRole(p, 'codex')) {
      return { group: 'subscription', brand: 'openai' };
    }
    if (providerSupportsRole(p, 'claude')) {
      return { group: 'subscription', brand: 'anthropic' };
    }
    return { group: 'custom', brand: 'custom' };
  }
  const remote = remoteGatewayBrand(p);
  if (remote) { return { group: 'remote', brand: remote }; }
  const preset = findPresetByUrl(p.baseUrl, p.apiKind);
  if (!preset) {
    return { group: 'custom', brand: 'custom' };
  }
  return { group: presetGroup(preset), brand: preset.brand ?? preset.id };
}

export function groupProviders(providers: readonly AiCliProviderRecord[]) {
  const groups = new Map(groupOrder.map(id => [id, [] as { provider: AiCliProviderRecord; brand: string }[]]));
  for (const provider of providers) {
    const { group, brand } = providerIdentity(provider);
    groups.get(group)!.push({ provider, brand });
  }
  return Array.from(groups, ([id, items]) => ({ id, items })).filter(group => group.items.length);
}

// Paired entries share one name. Protocol-specific labels stay searchable.
const brandNames: Record<string, string> = {
  openai: 'OpenAI API',
  anthropic: 'Anthropic API',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
  vercel: 'Vercel AI Gateway',
  siliconflow: 'SiliconFlow',
};
// The same catalog backs both views. Pin common choices within each category.
const featured = ['openai', 'anthropic', 'deepseek', 'gemini', 'bailian', 'moonshot',
  'openrouter', 'vercel', 'magpie', 'litellm',
  'kimi', 'bigmodel', 'minimax', 'volcengine'];

export function featuredProvider(id: string): boolean {
  return featured.includes(id);
}

export const remoteChoices: SetupChoice[] = [
  { id: 'magpie', name: 'Magpie', remote: 'magpie', endpoints: [] },
  { id: 'litellm', name: 'LiteLLM', remote: 'litellm', endpoints: [] },
];

export function apiChoices(label: (id: string) => string): SetupChoice[] {
  const groups = new Map<string, SetupChoice>();
  for (const preset of [...CLAUDE_PROVIDER_PRESETS, ...CODEX_PROVIDER_PRESETS]) {
    const id = preset.brand ?? preset.id;
    const name = brandNames[id] ?? label(id);
    const group = groups.get(id) ?? {
      id,
      name,
      endpoints: [] as AiCliProviderPreset[],
    };
    group.endpoints.push(preset);
    groups.set(id, group);
  }
  const rank = (id: string) => (featured.includes(id) ? featured.indexOf(id) : featured.length);
  return [...groups.values()].sort((a, b) => rank(a.id) - rank(b.id));
}

export function availableChoices(label: (id: string) => string, clients: SetupClient[]) {
  return apiChoices(label)
    .map(choice => ({
      ...choice,
      endpoints: choice.endpoints.filter(p => p.apiKind === 'openai'
        ? clients.includes('codex') || choice.endpoints.length === 1 : clients.includes('claude')),
    }))
    .filter(choice => choice.endpoints.length);
}

export function setupConnection(choice: SetupChoice, client: SetupClient) {
  const endpoint = choice.endpoints.find((preset) => preset.roles.includes(client)) ?? choice.endpoints[0];
  return {
    name: choice.name,
    baseUrl: endpoint?.url ?? '',
    apiKind: endpoint?.apiKind ?? 'openai',
    // Official API keys are billed separately from the login choices.
    authMode: 'api' as const,
    ...(choice.remote && {
      authHeaderMode: 'bearer' as const,
      codexWire: 'openai_responses' as const,
      usageQuery: { mode: choice.remote },
    }),
  };
}

export function validProviderUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !/\s/.test(value.trim())
    );
  } catch {
    return false;
  }
}

export function needsTranslation(
  provider: Pick<AiCliProviderRecord, 'apiKind' | 'baseUrl' | 'codexWire' | 'authMode' | 'apiKey'>,
  role: SetupClient
) {
  if (inferProviderAuthMode(provider) !== 'api') {
    return false;
  }
  if (role === 'claude') {
    return (provider.apiKind ?? inferApiKindFromBaseUrl(provider.baseUrl)) === 'openai';
  }
  return (provider.codexWire ?? inferCodexWireFromBaseUrl(provider.baseUrl)) === 'openai_chat';
}

export function subscriptionTarget(providers: readonly AiCliProviderRecord[], role: SetupClient) {
  const matches = providers.filter(
    (p) => inferProviderAuthMode(p) === 'subscription' && providerSupportsRole(p, role)
  );
  const existing = matches.find((p) => (role === 'claude' ? p.activeClaude : p.activeCodex)) ?? matches[0];
  if (existing) {
    return { existingId: existing.id };
  }
  const claude = role === 'claude';
  return {
    draft: {
      name: claude ? 'Claude' : 'ChatGPT',
      apiKey: '',
      baseUrl: claude ? OFFICIAL_ANTHROPIC_BASE_URL : OFFICIAL_OPENAI_BASE_URL,
      apiKind: claude ? ('anthropic' as const) : ('openai' as const),
      authMode: 'subscription' as const,
      activeClaude: claude,
      activeCodex: !claude,
      failoverClaude: 0,
      failoverCodex: 0,
    },
  };
}

/** Native quick pick rows must never carry a provider object or a credential. */
export function switchChoices(
  providers: readonly AiCliProviderRecord[],
  routes: Record<SetupClient, boolean>
) {
  return (['claude', 'codex'] as const).flatMap((role) =>
    providers
      .filter(
        (p) =>
          providerSupportsRole(p, role) &&
          providerHasConfiguredCredentials(p) &&
          (role !== 'codex' ||
            inferProviderAuthMode(p) === 'subscription' ||
            p.codexModel?.trim() ||
            p.model?.trim())
      )
      .map((p) => {
        const subscription = inferProviderAuthMode(p) === 'subscription';
        const active =
          (role === 'claude' ? p.activeClaude : p.activeCodex) && !(subscription && routes[role]);
        let domain = '';
        try {
          domain = new URL(p.baseUrl).hostname;
        } catch {
          /* The provider may have a default URL. */
        }
        const label = !p.name || p.name === p.baseUrl ? domain : p.name;
        return {
          id: p.id,
          role,
          active,
          label,
          subscription,
          model: subscription
            ? ''
            : (role === 'codex' && p.codexModel) || p.model || (role === 'claude' && p.sonnetModel) || '',
          requiresProxy: !routes[role] && needsTranslation(p, role),
        };
      })
  );
}
