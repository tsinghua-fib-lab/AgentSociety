import { accountingRecords, readHistory, type StoredUsage } from '../services/gatewayUsageHistory';
import { selectAccountingUsageRecords, usageTime } from '../services/gatewayUsageTracker';
import { isFiblabUpstream, type ModelPricingMap } from './gatewayModelPricing';
import { localDateKey, usagePricer } from './gatewayUsageSummary';

export type UsageBudget = { period: 'day' | 'month'; limitUsd: number };
export type BudgetStatus = UsageBudget & {
  cycle: string;
  spent: number;
  missing: number;
  historyFull: boolean;
  level: 0 | 80 | 100;
};

export function isUsageBudget(input: unknown): input is UsageBudget {
  const value = input as Partial<UsageBudget> | null;
  return (value?.period === 'day' || value?.period === 'month') &&
    typeof value.limitUsd === 'number' && value.limitUsd >= 0.01 &&
    Number.isSafeInteger(Math.round(value.limitUsd * 100)) &&
    Math.round(value.limitUsd * 100) / 100 === value.limitUsd;
}

/** Use the extension host's calendar even when the editor is in another time zone. */
export function budgetStatus(
  budget: UsageBudget, records: StoredUsage, prices: ModelPricingMap, now = new Date()
): BudgetStatus {
  const start = new Date(now.getFullYear(), now.getMonth(), budget.period === 'day' ? now.getDate() : 1);
  const cycle = localDateKey(start);
  const history = readHistory(records);
  const pricer = usagePricer(prices);
  let spent = 0;
  let missing = 0;
  // Match sessions before filtering, including requests spanning midnight.
  for (const record of selectAccountingUsageRecords(accountingRecords(history))) {
    if (isFiblabUpstream(record.upstream)) { continue; }
    const time = usageTime(record.ts);
    if (!(time >= start.getTime() && time <= now.getTime())) { continue; }
    const cost = pricer.cost(record);
    if (cost) { spent += cost.amount; } else { missing++; }
  }
  const today = localDateKey(now);
  for (const row of history.totals) {
    if (row.day < cycle || row.day > today || isFiblabUpstream(row.upstream)) { continue; }
    const cost = pricer.cost(row);
    if (cost) { spent += cost.amount; } else { missing += row.count; }
  }
  // Avoid missing the exact threshold due to floating point summation.
  spent = Number(spent.toFixed(10));
  const near = Number((budget.limitUsd * 0.8).toFixed(3));
  const level = spent >= budget.limitUsd ? 100 : spent >= near ? 80 : 0;
  return { period: budget.period, limitUsd: budget.limitUsd, cycle, spent, missing,
    historyFull: (history.incompleteThrough ?? '') >= cycle, level };
}
