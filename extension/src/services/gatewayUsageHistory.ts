import { FIBLAB_ORIGIN, isFiblabUpstream } from '../shared/gatewayModelPricing';
import { localDateKey } from '../shared/gatewayUsageSummary';
import { CROSS_SOURCE_MATCH_WINDOW_MS, orderUsageByTime, sanitizeUsageRecords, type AccountingRecord, type TokenUsageRecord } from './gatewayUsageTracker';

export const DETAIL_LIMIT = 10_000;

// Claude 会话可能迟到或被更正。仅保留跨来源匹配、重新计价所需的字段。
type ClaudeCharge = [time: number, id: string, session: boolean, model: string, input: number,
  output: number, read: number, write: number, long: number, usd: number | null, fiblab?: boolean, status?: number | null];
type Totals = Pick<TokenUsageRecord, 'model' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' |
  'cacheCreationTokens' | 'cacheCreationLongTokens' | 'reportedCostUsd'> & { day: string; count: number; upstream?: string };

type Counter = { input: number; output: number; cached: number };
export type SessionPosition = { offset: number; model?: string; provider?: string; totals?: Counter };
export type SessionCursor = {
  claude?: Record<string, number>;
  codex?: Record<string, SessionPosition>;
  antigravity?: Record<string, SessionPosition>;
};

export interface UsageHistory {
  cursor?: SessionCursor;
  records: TokenUsageRecord[];
  claude: ClaudeCharge[];
  // Daily carry-over for sessions without Claude's late cross-source corrections.
  totals: Totals[];
  incompleteThrough?: string;
  clearedAt?: number;
}

// 旧版本只存明细数组，已被截断的部分无法从本地还原。
type PreviousLedger = Omit<UsageHistory, 'totals'> & { codex: Totals[] };
export type StoredUsage = unknown[] | UsageHistory | PreviousLedger;

export function readHistory(raw: StoredUsage): UsageHistory {
  if (!Array.isArray(raw)) {
    if ('totals' in raw) { return raw; }
    const { codex, ...ledger } = raw;
    return { ...ledger, totals: codex };
  }
  return {
    records: sanitizeUsageRecords(raw), claude: [], totals: [],
    incompleteThrough: raw.length >= DETAIL_LIMIT ? localDateKey(new Date()) : undefined,
  };
}

// Keep only the billing origin, never a request path or query string.
function compact(record: TokenUsageRecord): ClaudeCharge {
  return [Date.parse(record.ts), record.requestId, record.source === 'session', record.model,
    record.inputTokens ?? 0, record.outputTokens ?? 0, record.cacheReadTokens ?? 0,
    record.cacheCreationTokens ?? 0, record.cacheCreationLongTokens ?? 0, record.reportedCostUsd ?? null,
    isFiblabUpstream(record.upstream), record.status ?? null];
}

export function accountingRecords(history: UsageHistory): AccountingRecord[] {
  const earlier = history.claude.map<AccountingRecord>(([time, requestId, session, model, inputTokens,
    outputTokens, cacheReadTokens, cacheCreationTokens, cacheCreationLongTokens, usd, fiblab, status]) => ({
    app: 'claude', source: session ? 'session' : 'proxy', requestId, model, ts: time,
    inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cacheCreationLongTokens,
    ...(fiblab && { upstream: FIBLAB_ORIGIN }), reportedCostUsd: usd ?? undefined, status: status ?? undefined,
  }));
  return earlier.concat(history.records).filter(record => record.model !== 'models-list');
}

function groupKey(row: Totals): string {
  // 不同缓存费率可能独立缺失，不能将可计价和不可计价的请求合在一起。
  const long = row.cacheCreationLongTokens ?? 0;
  return JSON.stringify([row.day, row.model, row.upstream, row.reportedCostUsd !== undefined,
    row.cacheReadTokens > 0, row.cacheCreationTokens > long, long > 0,
    row.inputTokens + row.outputTokens > 0]);
}

/** 明细与本月结转一次写入，重试时从上次成功的快照重算。 */
export function appendUsage(raw: StoredUsage, incoming: TokenUsageRecord[], sessions = false): UsageHistory {
  const history = readHistory(raw);
  let records = history.records.filter(record => record.model !== 'models-list');
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const month = localDateKey(start);
  const cutoff = start.getTime() - CROSS_SOURCE_MATCH_WINDOW_MS;
  const claude = history.claude.filter(([time]) => time >= cutoff);
  if (sessions) {
    const pending = new Map(incoming.map(record => [record.requestId, record]));
    for (const [index, [, id, session]] of claude.entries()) {
      if (!pending.size) { break; }
      const updated = session && pending.get(id);
      if (updated) {
        claude[index] = compact(updated);
        pending.delete(id);
      }
    }
    for (const [index, existing] of records.entries()) {
      if (!pending.size) { break; }
      const updated = existing.source === 'session' && pending.get(existing.requestId);
      if (updated) {
        records[index] = updated;
        pending.delete(existing.requestId);
      }
    }
    for (const record of pending.values()) { records.push(record); }
    // Backfilling a large archive must not evict newer live requests.
    if (records.length > DETAIL_LIMIT) { records = orderUsageByTime(records, 'asc'); }
  } else {
    for (const record of incoming) { records.push(record); }
  }

  const totals = new Map(history.totals.filter(row => row.day >= month).map(row => [groupKey(row), { ...row }]));
  for (const record of records.splice(0, Math.max(0, records.length - DETAIL_LIMIT))) {
    if (record.model === 'models-list') { continue; }
    if (record.app === 'claude') {
      if (Date.parse(record.ts) >= cutoff) { claude.push(compact(record)); }
      continue;
    }
    const day = localDateKey(record.ts);
    if (day < month) { continue; }
    const row: Totals = {
      ...(isFiblabUpstream(record.upstream) && { upstream: FIBLAB_ORIGIN }),
      day, model: record.model, count: 1, reportedCostUsd: record.reportedCostUsd,
      inputTokens: record.inputTokens ?? 0, outputTokens: record.outputTokens ?? 0,
      cacheReadTokens: record.cacheReadTokens ?? 0, cacheCreationTokens: record.cacheCreationTokens ?? 0,
      cacheCreationLongTokens: record.cacheCreationLongTokens ?? 0,
    };
    const key = groupKey(row);
    const existing = totals.get(key);
    if (!existing) {
      totals.set(key, row);
    } else {
      existing.count++;
      existing.inputTokens += row.inputTokens;
      existing.outputTokens += row.outputTokens;
      existing.cacheReadTokens += row.cacheReadTokens;
      existing.cacheCreationTokens += row.cacheCreationTokens;
      existing.cacheCreationLongTokens = (existing.cacheCreationLongTokens ?? 0) + (row.cacheCreationLongTokens ?? 0);
      if (existing.reportedCostUsd !== undefined) {existing.reportedCostUsd += row.reportedCostUsd ?? 0;}
    }
  }
  return { ...history, records, claude, totals: [...totals.values()] };
}
