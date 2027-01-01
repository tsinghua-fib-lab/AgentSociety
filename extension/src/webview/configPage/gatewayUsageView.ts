import type { ChartSeries as UsageChartSeries } from './GatewayUsageChart';
import type { TFunction } from 'i18next';
import type { VscodeThemePalette } from '../theme';
import {
  aggregateUsage,
  selectAccountingUsageRecords,
  sanitizeUsageRecords,
} from '../../services/gatewayUsageTracker';
import type { ModelPricingMap } from './modelPricing';
import { localDateKey, usagePricer } from '../../shared/gatewayUsageSummary';
import { formatCost, isFiblabUpstream } from './modelPricing';
import type { TokenUsageRecord, UsageAggregation, UsageProviderStats } from './gatewayUsageTypes';

export type UsageAppFilter = 'all' | TokenUsageRecord['app'];
export type UsageRangeFilter = 'today' | '7d' | '30d' | 'all';
export type UsageTrendMetric = 'requests' | 'tokens' | 'cost';

export function formatTokenCount(n: number): string {
  if (n >= 1_000_000_000) {
    return `${(n / 1_000_000_000).toFixed(1)}B`;
  }
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1)}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1)}K`;
  }
  return String(Math.round(n));
}

export function formatChartCost(cost: number, symbol = '$'): string {
  if (cost <= 0) {
    return symbol + '0';
  }
  if (cost < 0.01) {
    return cost < 0.000001 ? '<' + symbol + '0.000001' : symbol + Number(cost.toFixed(6));
  }
  return formatCost(cost, symbol);
}

export function formatCharges(usd?: number, cny?: number, format = formatChartCost): string {
  return [usd !== undefined && format(usd, '$'), cny !== undefined && format(cny, '¥')].filter(Boolean).join(' · ') || '—';
}

export function selectAccountingRecords(records: TokenUsageRecord[]): TokenUsageRecord[] {
  return selectAccountingUsageRecords(records.filter((record) => record.model !== 'models-list'));
}

export function filterRecordsByRange(
  records: TokenUsageRecord[],
  range: UsageRangeFilter
): TokenUsageRecord[] {
  if (range === 'all') {
    return records;
  }
  if (range === 'today') {
    const today = localDateKey(Date.now());
    return records.filter((record) => localDateKey(record.ts) === today);
  }
  const days = range === '7d' ? 7 : 30;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  return records.filter((record) => {
    const ts = Date.parse(record.ts);
    return Number.isFinite(ts) && ts >= cutoff;
  });
}

export function filterRecordsByApp(
  records: TokenUsageRecord[],
  app: UsageAppFilter
): TokenUsageRecord[] {
  if (app === 'all') {
    return records;
  }
  return records.filter((record) => record.app === app);
}

export function resolveGatewayUsageView(
  records: TokenUsageRecord[],
  options?: { range?: UsageRangeFilter; app?: UsageAppFilter }
): UsageAggregation | null {
  const range = options?.range ?? 'all';
  const app = options?.app ?? 'all';
  const clean = selectAccountingRecords(sanitizeUsageRecords(records));
  const ranged = filterRecordsByRange(clean, range);
  const filtered = filterRecordsByApp(ranged, app);
  return filtered.length ? aggregateUsage(filtered, localDateKey) : null;
}

export function resolveRecordProvider(record: TokenUsageRecord): string {
  return record.provider?.trim() || record.upstream || 'unknown';
}

export function computeUsageSuccessRate(records: TokenUsageRecord[]): number | null {
  const withStatus = records.filter((record) => typeof record.status === 'number');
  if (withStatus.length === 0) {
    return null;
  }
  const successes = withStatus.filter((record) => {
    const status = record.status ?? 0;
    return status >= 200 && status < 300;
  }).length;
  return Math.round((successes / withStatus.length) * 1000) / 10;
}

export function aggregateByProvider(records: TokenUsageRecord[], prices: ModelPricingMap, fiblab?: ModelPricingMap): UsageProviderStats[] {
  const pricer = usagePricer(prices, fiblab);
  const durations = new Map<string, number[]>();
  const map = new Map<string, UsageProviderStats>();
  for (const record of records) {
    const provider = resolveRecordProvider(record);
    const stats: UsageProviderStats = map.get(provider) ?? {
      provider,
      requests: 0,
      knownUsd: 0,
      missing: 0,
      successes: 0,
      failures: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheCreation: 0,
    };
    stats.requests += 1;
    const cost = pricer.cost(record);
    if (!cost) { stats.missing++; }
    else if (isFiblabUpstream(record.upstream)) {
      stats.knownCny = (stats.knownCny ?? 0) + cost.amount;
      stats.cnyCount = (stats.cnyCount ?? 0) + 1;
    } else { stats.knownUsd += cost.amount; }
    if (record.source !== 'session' && record.durationMs && record.durationMs > 0) {
      const samples = durations.get(provider) ?? [];
      samples.push(record.durationMs);
      durations.set(provider, samples);
    }
    const status = record.status;
    if (typeof status === 'number') {
      if (status >= 200 && status < 300) {
        stats.successes += 1;
      } else {
        stats.failures += 1;
      }
    }
    stats.input += record.inputTokens;
    stats.output += record.outputTokens;
    stats.cacheRead += record.cacheReadTokens;
    stats.cacheCreation += record.cacheCreationTokens;
    map.set(provider, stats);
  }
  for (const [provider, samples] of durations) {
    samples.sort((a, b) => a - b);
    map.get(provider)!.p95Ms = samples[Math.ceil(samples.length * 0.95) - 1];
  }
  return [...map.values()].sort((a, b) => b.knownUsd - a.knownUsd || b.requests - a.requests);
}

export function buildUsageChartSeries(
  aggregation: UsageAggregation,
  metric: UsageTrendMetric,
  t: TFunction,
  palette: VscodeThemePalette,
  costValues?: (number | null)[]
): { labels: string[]; series: UsageChartSeries[] } {
  const labels = aggregation.timeSeries.map((bucket) => bucket.label);
  if (metric === 'requests') {
    return {
      labels,
      series: [
        {
          id: 'requests',
          label: t('claudeCodeConfig.usageChartRequests'),
          color: palette.linkForeground,
          values: aggregation.timeSeries.map((bucket) => bucket.requests),
        },
      ],
    };
  }
  if (metric === 'cost' && costValues) {
    return {
      labels,
      series: [
        {
          id: 'cost',
          label: t('claudeCodeConfig.usageKnownCost'),
          color: 'var(--as-coral, #d45741)',
          values: costValues,
        },
      ],
    };
  }
  const tokenSeries: UsageChartSeries[] = [
    {
      id: 'input',
      label: t('claudeCodeConfig.usageColInput'),
      color: 'var(--as-chart-blue, #3277b8)',
      values: aggregation.timeSeries.map((bucket) => bucket.inputTokens),
    },
    {
      id: 'output',
      label: t('claudeCodeConfig.usageColOutput'),
      color: 'var(--as-teal, #007568)',
      values: aggregation.timeSeries.map((bucket) => bucket.outputTokens),
    },
    {
      id: 'cacheRead',
      label: t('claudeCodeConfig.usageCacheRead'),
      color: 'var(--as-coral, #d45741)',
      values: aggregation.timeSeries.map((bucket) => bucket.cacheReadTokens),
    },
    {
      id: 'cacheCreate',
      label: t('claudeCodeConfig.usageCacheCreation'),
      color: 'var(--as-plum, #95609c)',
      values: aggregation.timeSeries.map((bucket) => bucket.cacheCreationTokens),
    },
  ].filter((item) => item.values.some((value) => value > 0));
  return { labels, series: tokenSeries };
}

export function hasGatewayUsageData(aggregation: UsageAggregation | null): boolean {
  if (!aggregation) {
    return false;
  }
  return (
    aggregation.totalRequests > 0 ||
    aggregation.totalInputTokens > 0 ||
    aggregation.totalOutputTokens > 0 ||
    aggregation.totalCacheReadTokens > 0 ||
    aggregation.totalCacheCreationTokens > 0
  );
}
