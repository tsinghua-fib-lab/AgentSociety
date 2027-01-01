import type { ProviderUsagePlan, ProviderUsageResult } from './providerUsage';

type Json = Record<string, unknown>;
type Remote = 'magpie' | 'litellm';

export function remoteUsageUrl(baseUrl: string, mode: Remote): string {
  const url = new URL(baseUrl);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  ) {
    throw new Error('invalid_usage_config');
  }
  // Preserve reverse-proxy prefixes. Credentials only travel in the header.
  const prefix = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  url.pathname = prefix + (mode === 'magpie' ? '/v1/magpie/limit' : '/key/info');
  return url.href;
}

function object(data: unknown): Json {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('invalid_usage_response');
  }
  return data as Json;
}

function amount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('invalid_usage_response');
  }
  return value;
}

function limit(
  name: string,
  unit: string,
  used: number,
  total: number,
  reset: unknown,
  left?: number
): ProviderUsagePlan {
  const remaining = left ?? Math.max(0, total - used);
  const format = (n: number) => String(Number(n.toFixed(8)));
  return {
    name,
    unit,
    remaining: format(remaining),
    total: format(total),
    used: format(used),
    remainingPercent: total === 0 ? 0 : Math.min(100, (remaining / total) * 100),
    resetsAt:
      typeof reset === 'string' && Number.isFinite(Date.parse(reset))
        ? new Date(reset).toISOString()
        : undefined,
  };
}

// Key-only summaries. Never copy a remote key, user identity or provider metadata into the webview.
export function parseRemoteUsage(mode: Remote, body: unknown, currency: 'USD' | 'CNY' = 'USD'): ProviderUsageResult {
  const data = object(body);
  const plans: ProviderUsagePlan[] = [];
  const result: ProviderUsageResult = { ok: true, template: mode, scope: 'key', plans };
  if (mode === 'litellm') {
    const info = object(data.info);
    const spent = amount(info.spend);
    if (info.max_budget === null || info.max_budget === undefined) {
      plans.push({ name: 'LiteLLM', remaining: '—', used: String(spent), unit: currency });
    } else {
      plans.push(limit('LiteLLM', currency, spent, amount(info.max_budget), info.budget_reset_at));
    }
    if (info.blocked === true) {
      result.available = false;
    }
    return result;
  }
  const windows =
    Array.isArray(data.limits) && data.limits.length ? [...data.limits] : data.limit ? [data.limit] : [];
  if (Array.isArray(data.issuerLimits)) {
    windows.push(...data.issuerLimits.map((w) => ({ ...object(w), issuer: true })));
  }
  if (!windows.length && data.limited === false) {
    plans.push({ name: 'Magpie', remaining: '∞' });
    return result;
  }
  for (const raw of windows.slice(0, 32)) {
    const w = object(raw);
    if (w.unread) {
      throw new Error('invalid_usage_response');
    }
    const period = ['day', 'week', 'month', 'total', 'hours', 'days', 'account'].find((p) => p === w.period);
    const label = [
      'Magpie',
      period,
      w.issuer ? 'issuer' : '',
      Array.isArray(w.models) && w.models.length ? 'model' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const reset = period === 'total' || String(w.reset).startsWith('0001-') ? undefined : w.reset;
    if (w.spent === true && !(Array.isArray(w.models) && w.models.length)) {
      result.available = false;
    }
    for (const [unit, used, cap, left] of [
      ['tokens', w.tokens, w.tokenLimit, w.tokensLeft],
      ['USD', w.cost, w.costLimit, w.costLeft],
    ] as const) {
      if (cap !== undefined && amount(cap) > 0) {
        const plan = limit(
          label,
          unit,
          amount(used ?? 0),
          amount(cap),
          reset,
          left === undefined ? undefined : amount(left)
        );
        if (unit === 'USD' && typeof w.unpriced === 'number' && w.unpriced > 0) {
          plan.details = [{ label: 'unpriced', value: String(amount(w.unpriced)) }];
        }
        plans.push(plan);
      }
    }
    if (w.usedPct && !w.accountUsedUnknown) {
      plans.push(limit(label, '%', amount(w.accountUsed ?? 0), amount(w.usedPct), reset));
    }
  }
  if (!plans.length) {
    throw new Error('invalid_usage_response');
  }
  return result;
}
