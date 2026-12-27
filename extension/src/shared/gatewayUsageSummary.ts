import type { TokenUsageRecord } from '../services/gatewayUsageTracker';
import { calculateCost, getModelPrice, type ModelPricingMap } from './gatewayModelPricing';

export function localDateKey(value: string | number | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function requestCost(record: Pick<TokenUsageRecord, 'model' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheCreationTokens' | 'cacheCreationLongTokens' | 'reportedCostUsd'>, pricing: ModelPricingMap) {
  const { model, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, reportedCostUsd } = record;
  if (reportedCostUsd !== undefined && Number.isFinite(reportedCostUsd) && reportedCostUsd >= 0) {
    return { amount: reportedCostUsd, source: 'reported' as const };
  }
  // A proxy with no usage data is not proof that the request was free.
  if (!(inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens > 0)) {
    return null;
  }
  const cost = calculateCost(model, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens,
    pricing, { cacheCreationLongTokens: record.cacheCreationLongTokens });
  return cost ? { amount: cost.total, source: 'estimated' as const } : null;
}

export function summarizeUsageCost(records: readonly TokenUsageRecord[], pricing: ModelPricingMap) {
  const byDay = new Map<string, number>();
  const byModel = new Map<string, number>();
  let noUsage = 0;
  let missingPrice = 0;
  let missingCachePrice = 0;
  let reported = 0;
  let estimated = 0;
  let total = 0;
  let cacheSavings = 0;
  for (const record of records) {
    const cost = requestCost(record, pricing);
    if (!cost) {
      if (!(record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheCreationTokens > 0)) {
        noUsage++;
      } else if (getModelPrice(record.model, pricing)) {
        missingCachePrice++;
      } else {
        missingPrice++;
      }
      continue;
    }
    if (cost.source === 'reported') {
      reported++;
    } else {
      estimated++;
    }
    const day = localDateKey(record.ts);
    total += cost.amount;
    byDay.set(day, (byDay.get(day) ?? 0) + cost.amount);
    const model = record.model || 'unknown';
    byModel.set(model, (byModel.get(model) ?? 0) + cost.amount);
    if (record.cacheReadTokens > 0 && cost.source === 'estimated') {
      const price = getModelPrice(model, pricing);
      if (price?.cacheReadPerMillion !== undefined) {
        cacheSavings += record.cacheReadTokens / 1_000_000 *
          Math.max(0, price.inputPerMillion - price.cacheReadPerMillion);
      }
    }
  }
  const priced = reported + estimated;
  const missing = records.length - priced;
  // Unknown charges contribute neither a zero nor a sample to the plan.
  const average = priced ? total / priced : null;
  return { byDay, byModel, reported, estimated, priced, missing, noUsage, missingPrice, missingCachePrice, total, average, cacheSavings };
}
