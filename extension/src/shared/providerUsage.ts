import { isOfficialOpenAiBaseUrl } from '../aiCli/officialEndpoints';
import { FIBLAB_ORIGIN } from './gatewayModelPricing';

export type ProviderUsageConfig = {
  mode: 'auto' | 'off' | 'custom' | 'magpie' | 'litellm';
  /** A GET endpoint on the provider's own origin. */
  path?: string;
  remainingPath?: string;
  usedPath?: string;
  totalPath?: string;
  unit?: string;
  divisor?: number;
};

export type ProviderUsagePlan = {
  name: string;
  remaining: string;
  used?: string;
  total?: string;
  unit?: string;
  remainingPercent?: number;
  resetsAt?: string;
  window?: 'primary' | 'secondary';
  windowMins?: number;
  details?: Array<{ label: string; value: string }>;
};

export type ProviderUsageResult = {
  ok: boolean;
  template?: string;
  summary?: string;
  plans?: ProviderUsagePlan[];
  scope?: 'balance' | 'quota' | 'key';
  available?: boolean;
  fetchedAt?: string;
  error?: string;
  unsupported?: boolean;
};

export type ProviderUsageOptions = {
  authMode?: 'subscription' | 'api';
  apiKind?: 'anthropic' | 'openai';
  usageQuery?: ProviderUsageConfig;
};

const PROVIDER_HOSTS: Record<string, string> = {
  'bigmodel.cn': 'zhipu',
  'open.bigmodel.cn': 'zhipu',
  'deepseek.com': 'deepseek',
  'api.deepseek.com': 'deepseek',
  'openrouter.ai': 'openrouter',
  'ai-gateway.vercel.sh': 'vercel',
  'siliconflow.cn': 'siliconflow',
  'api.siliconflow.cn': 'siliconflow',
};

export function detectUsageTemplate(baseUrl: string, options?: ProviderUsageOptions): string | null {
  const mode = options?.usageQuery?.mode;
  if (mode === 'off') { return null; }
  if (options?.authMode === 'subscription') {
    return options.apiKind === 'openai' && isOfficialOpenAiBaseUrl(baseUrl) ? 'codex_subscription' : null;
  }
  if (mode === 'magpie' || mode === 'litellm' || mode === 'custom') { return mode; }
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) { return null; }
    if (url.origin === FIBLAB_ORIGIN) {
      return url.search || url.hash ? null : 'litellm';
    }
    return PROVIDER_HOSTS[url.hostname.toLowerCase()] ?? null;
  } catch { return null; }
}

export function supportsProviderUsageQuery(baseUrl: string, options?: ProviderUsageOptions): boolean {
  return detectUsageTemplate(baseUrl, options) !== null;
}

export function customUsageUrl(baseUrl: string, config: ProviderUsageConfig): string {
  const base = new URL(baseUrl);
  const path = config.path?.trim() ?? '';
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new Error('invalid_usage_config');
  }
  const url = new URL(path, base.origin);
  if (url.origin !== base.origin || url.hash) { throw new Error('invalid_usage_config'); }
  return url.href;
}

export function readUsageNumber(body: unknown, path: string): number {
  let value = body;
  for (const part of path.split('.')) {
    if (!part || !value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, part)) {
      throw new Error('invalid_usage_response');
    }
    value = (value as Record<string, unknown>)[part];
  }
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '' || !Number.isFinite(Number(value))) {
    throw new Error('invalid_usage_response');
  }
  return Number(value);
}

export function parseCustomUsage(body: unknown, config: ProviderUsageConfig): ProviderUsageResult {
  const divisor = config.divisor ?? 1;
  if (!config.remainingPath?.trim() || !Number.isFinite(divisor) || divisor <= 0) {
    throw new Error('invalid_usage_config');
  }
  const remaining = readUsageNumber(body, config.remainingPath.trim()) / divisor;
  const used = config.usedPath?.trim() ? readUsageNumber(body, config.usedPath.trim()) / divisor : undefined;
  const total = config.totalPath?.trim() ? readUsageNumber(body, config.totalPath.trim()) / divisor
    : used === undefined ? undefined : remaining + used;
  if (![remaining, used, total].every((value) => value === undefined || Number.isFinite(value))) {
    throw new Error('invalid_usage_response');
  }
  return {
    ok: true, template: 'custom', scope: 'balance',
    plans: [{
      name: '', remaining: String(remaining), used: used === undefined ? undefined : String(used),
      total: total === undefined ? undefined : String(total), unit: config.unit?.trim(),
      remainingPercent: total !== undefined && total > 0 ? Math.max(0, Math.min(100, remaining / total * 100)) : undefined,
    }],
  };
}
