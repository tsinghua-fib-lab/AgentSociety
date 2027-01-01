import type { TokenUsageRecord } from '../services/gatewayUsageTracker';
import { estimateTokenCost, getModelPrice, isFiblabUpstream, lookupPricing, type ModelPrice, type ModelPricingMap } from './gatewayModelPricing';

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

type Chargeable = Pick<TokenUsageRecord, 'model' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' |
  'cacheCreationTokens' | 'cacheCreationLongTokens' | 'reportedCostUsd'> & { upstream?: string };

// Keep hits and misses local to a single report. A price edit starts a fresh lookup.
export function usagePricer(pricing: ModelPricingMap, fiblab: ModelPricingMap = {}) {
  const usd = new Map<string, ModelPrice | null>();
  const cny = new Map<string, ModelPrice | null>();
  function rate(model: string, yuan: boolean) {
    const rates = yuan ? cny : usd;
    const cached = rates.get(model);
    if (cached !== undefined) { return cached; }
    // A missing CNY rate cannot be filled from the USD catalog, even for the same model.
    const price = yuan ? lookupPricing(model, fiblab) : getModelPrice(model, pricing);
    rates.set(model, price);
    return price;
  }
  return {
    rate,
    cost: (record: Chargeable) => costAtRate(record, rate(record.model, isFiblabUpstream(record.upstream))),
  };
}

export function requestCost(record: Chargeable, pricing: ModelPricingMap, fiblab: ModelPricingMap = {}) {
  const price = isFiblabUpstream(record.upstream) ? lookupPricing(record.model, fiblab) : getModelPrice(record.model, pricing);
  return costAtRate(record, price);
}

function costAtRate(record: Chargeable, price: ModelPrice | null) {
  const { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, reportedCostUsd } = record;
  if (reportedCostUsd !== undefined && Number.isFinite(reportedCostUsd) && reportedCostUsd >= 0) {
    return { amount: reportedCostUsd, source: 'reported' as const };
  }
  // A proxy with no usage data is not proof that the request was free.
  if (!(inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens > 0)) {
    return null;
  }
  const amount = estimateTokenCost(price, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens,
    record.cacheCreationLongTokens);
  return amount === null ? null : { amount, source: 'estimated' as const };
}

function totals() {
  return {
    byDay: new Map<string, number>(), byModel: new Map<string, number>(),
    total: 0, priced: 0, reported: 0, estimated: 0, reportedAmount: 0, estimatedAmount: 0, cacheSavings: 0,
  };
}

export function summarizeUsageCost(records: readonly TokenUsageRecord[], pricing: ModelPricingMap, fiblab?: ModelPricingMap) {
  const pricer = usagePricer(pricing, fiblab);
  const usd = totals();
  const cny = totals();
  let noUsage = 0;
  let missingPrice = 0;
  let missingCachePrice = 0;
  for (const record of records) {
    const yuan = isFiblabUpstream(record.upstream);
    const price = pricer.rate(record.model, yuan);
    const cost = costAtRate(record, price);
    if (!cost) {
      if (!(record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheCreationTokens > 0)) {
        noUsage++;
      } else if (price) {
        missingCachePrice++;
      } else {
        missingPrice++;
      }
      continue;
    }
    const bucket = yuan ? cny : usd;
    bucket.priced++;
    bucket[cost.source]++;
    if (cost.source === 'reported') { bucket.reportedAmount += cost.amount; }
    else { bucket.estimatedAmount += cost.amount; }
    const day = localDateKey(record.ts);
    const model = record.model || 'unknown';
    bucket.total += cost.amount;
    bucket.byDay.set(day, (bucket.byDay.get(day) ?? 0) + cost.amount);
    bucket.byModel.set(model, (bucket.byModel.get(model) ?? 0) + cost.amount);
    if (record.cacheReadTokens > 0 && price?.cacheReadPerMillion !== undefined) {
      bucket.cacheSavings += record.cacheReadTokens / 1_000_000 *
        Math.max(0, price.inputPerMillion - price.cacheReadPerMillion);
    }
  }
  const priced = usd.priced + cny.priced;
  const missing = records.length - priced;
  const mixed = usd.priced > 0 && cny.priced > 0;
  const average = priced && !mixed ? (usd.priced ? usd.total : cny.total) / priced : null;
  return {
    usd, cny, mixed, average, priced, missing, noUsage, missingPrice, missingCachePrice,
    reported: usd.reported + cny.reported, estimated: usd.estimated + cny.estimated,
  };
}
