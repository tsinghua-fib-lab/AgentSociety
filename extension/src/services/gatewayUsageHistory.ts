import { localDateKey } from '../shared/gatewayUsageSummary';
import { CROSS_SOURCE_MATCH_WINDOW_MS, sanitizeUsageRecords, type AccountingRecord, type TokenUsageRecord } from './gatewayUsageTracker';

export const DETAIL_LIMIT = 10_000;

// Claude 会话可能迟到或被更正。仅保留跨来源匹配、重新计价所需的字段。
type ClaudeCharge = [time: number, id: string, session: boolean, model: string, input: number,
  output: number, read: number, write: number, long: number, usd: number | null];
type Totals = Pick<TokenUsageRecord, 'model' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' |
  'cacheCreationTokens' | 'cacheCreationLongTokens' | 'reportedCostUsd'> & { day: string; count: number };

export interface UsageHistory {
  records: TokenUsageRecord[];
  claude: ClaudeCharge[];
  codex: Totals[];
  incompleteThrough?: string;
  clearedAt?: number;
}

// 旧版本只存明细数组，已被截断的部分无法从本地还原。
export type StoredUsage = unknown[] | UsageHistory;

export function readHistory(raw: StoredUsage): UsageHistory {
  if (!Array.isArray(raw)) { return raw; }
  return {
    records: sanitizeUsageRecords(raw), claude: [], codex: [],
    incompleteThrough: raw.length >= DETAIL_LIMIT ? localDateKey(new Date()) : undefined,
  };
}

function compact(record: TokenUsageRecord): ClaudeCharge {
  return [Date.parse(record.ts), record.requestId, record.source === 'session', record.model,
    record.inputTokens ?? 0, record.outputTokens ?? 0, record.cacheReadTokens ?? 0,
    record.cacheCreationTokens ?? 0, record.cacheCreationLongTokens ?? 0, record.reportedCostUsd ?? null];
}

export function accountingRecords(history: UsageHistory): AccountingRecord[] {
  const earlier = history.claude.map<AccountingRecord>(([time, requestId, session, model, inputTokens,
    outputTokens, cacheReadTokens, cacheCreationTokens, cacheCreationLongTokens, usd]) => ({
    app: 'claude', source: session ? 'session' : 'proxy', requestId, model, ts: time,
    inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cacheCreationLongTokens,
    reportedCostUsd: usd ?? undefined,
  }));
  return earlier.concat(history.records).filter(record => record.model !== 'models-list');
}

function groupKey(row: Totals): string {
  // 不同缓存费率可能独立缺失，不能将可计价和不可计价的请求合在一起。
  const long = row.cacheCreationLongTokens ?? 0;
  return JSON.stringify([row.day, row.model, row.reportedCostUsd !== undefined,
    row.cacheReadTokens > 0, row.cacheCreationTokens > long, long > 0,
    row.inputTokens + row.outputTokens > 0]);
}

/** 明细与本月结转一次写入，重试时从上次成功的快照重算。 */
export function appendUsage(raw: StoredUsage, incoming: TokenUsageRecord[], sessions = false): UsageHistory {
  const history = readHistory(raw);
  const records = history.records.filter(record => record.model !== 'models-list');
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
  } else {
    for (const record of incoming) { records.push(record); }
  }

  const totals = new Map(history.codex.filter(row => row.day >= month).map(row => [groupKey(row), { ...row }]));
  for (const record of records.splice(0, Math.max(0, records.length - DETAIL_LIMIT))) {
    if (record.model === 'models-list') { continue; }
    if (record.app === 'claude') {
      if (Date.parse(record.ts) >= cutoff) { claude.push(compact(record)); }
      continue;
    }
    const day = localDateKey(record.ts);
    if (day < month) { continue; }
    const row: Totals = {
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
  return { ...history, records, claude, codex: [...totals.values()] };
}
