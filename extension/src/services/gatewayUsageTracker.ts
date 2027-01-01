export type TokenUsageRecord = {
  app: 'claude' | 'codex' | 'antigravity';
  source?: 'proxy' | 'session';
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheCreationLongTokens?: number;
  serverToolUseTokens: number;
  requestId: string;
  upstream: string;
  provider?: string;
  status?: number;
  durationMs?: number;
  streaming?: boolean;
  /** Raw upstream amount. The historical field name predates non-USD gateways. */
  reportedCostUsd?: number;
  ts: string;
};

export type UsageApp = TokenUsageRecord['app'];

export function isUsageApp(value: unknown): value is UsageApp {
  return value === 'claude' || value === 'codex' || value === 'antigravity';
}

/** Keep only records that already carry an explicit app tag. */
export function sanitizeUsageRecords(records: readonly unknown[]): TokenUsageRecord[] {
  const kept: TokenUsageRecord[] = [];
  for (const raw of records) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const record = raw as TokenUsageRecord;
    if (!isUsageApp(record.app)) {
      continue;
    }
    kept.push(record);
  }
  return kept;
}

export type UsageRecordContext = {
  status?: number;
  durationMs?: number;
  streaming?: boolean;
  providerName?: string;
  reportedCostUsd?: number;
};

export type UsageModelStats = {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  requests: number;
};

export type UsageTimeBucket = {
  key: string;
  label: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
};

export type UsageAggregation = {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheCreationTokens: number;
  totalRequests: number;
  totalTokens: number;
  cacheHitRate: number;
  byModel: Record<string, UsageModelStats>;
  byDay: Record<string, UsageModelStats>;
  byApp: Record<UsageApp, UsageModelStats>;
  timeSeries: UsageTimeBucket[];
};

export type UsageListener = (record: TokenUsageRecord) => void;

export const CROSS_SOURCE_MATCH_WINDOW_MS = 10 * 60 * 1000;

// 月内结转已使用毫秒时间戳，不必再逐条转成 ISO 字符串重新解析。
export type AccountingRecord = Omit<TokenUsageRecord, 'ts' | 'upstream' | 'serverToolUseTokens'> & {
  upstream?: string;
  ts: string | number;
};

export function usageTime(ts: string | number): number {
  return typeof ts === 'number' ? ts : Date.parse(ts);
}

// Parse each timestamp once. Equal instants retain input order in both directions.
export function orderUsageByTime(records: readonly TokenUsageRecord[], order: 'asc' | 'desc'): TokenUsageRecord[] {
  const sign = order === 'asc' ? 1 : -1;
  return records.map(record => ({ record, time: Date.parse(record.ts) }))
    .sort((a, b) => sign * (a.time - b.time))
    .map(entry => entry.record);
}

function usageFingerprint(record: AccountingRecord): string {
  return JSON.stringify([
    record.model, record.inputTokens, record.outputTokens,
    record.cacheReadTokens, record.cacheCreationTokens,
  ]);
}

function usageIsEmpty(record: AccountingRecord): boolean {
  return (
    record.inputTokens === 0 &&
    record.outputTokens === 0 &&
    record.cacheReadTokens === 0 &&
    record.cacheCreationTokens === 0
  );
}

export function selectAccountingUsageRecords<T extends AccountingRecord>(records: T[]): T[] {
  const sessions = records.filter((r) => r.app === 'claude' && r.source === 'session');
  if (!sessions.length) {
    return records;
  }

  type Candidate = { record: T; index: number; time: number };
  type Index = Map<string, Set<Candidate>>;
  const ids: Index = new Map();
  const fingerprints: Index = new Map();
  const empty: Index = new Map();
  const add = (map: Index, key: string, item: Candidate) => {
    let bucket = map.get(key);
    if (!bucket) {
      bucket = new Set();
      map.set(key, bucket);
    }
    bucket.add(item);
  };
  records.forEach((record, index) => {
    if (record.app !== 'claude' || record.source === 'session') {
      return;
    }
    const item = { record, index, time: usageTime(record.ts) };
    if (record.requestId) {
      add(ids, record.requestId, item);
    }
    add(fingerprints, usageFingerprint(record), item);
    if (usageIsEmpty(record) && (record.status === undefined || (record.status >= 200 && record.status < 300))) {
      add(empty, record.model, item);
    }
  });

  if (!fingerprints.size) { return records; }
  // Build a time index only for repeated fingerprints or empty proxy responses.
  // IDs are matched separately because delayed corrections can span billing days.
  type Bucket = Set<Candidate>;
  const slots = new Map<Bucket, Map<number, Bucket>>();
  const slotOf = (time: number) => Math.floor(time / CROSS_SOURCE_MATCH_WINDOW_MS);
  const remove = (bucket: Bucket | undefined, item: Candidate) => {
    if (bucket?.delete(item)) { slots.get(bucket)?.get(slotOf(item.time))?.delete(item); }
  };
  const nearby = (bucket: Bucket | undefined, time: number) => {
    if (!bucket?.size) { return; }
    if (bucket.size === 1) {
      const item = bucket.values().next().value!;
      return Math.abs(item.time - time) <= CROSS_SOURCE_MATCH_WINDOW_MS ? item : undefined;
    }
    let byTime = slots.get(bucket);
    if (!byTime) {
      byTime = new Map();
      for (const item of bucket) {
        const key = slotOf(item.time);
        const group = byTime.get(key);
        if (group) { group.add(item); }
        else { byTime.set(key, new Set([item])); }
      }
      slots.set(bucket, byTime);
    }
    // Preserve history order across all three slots, including both time boundaries.
    const center = slotOf(time);
    let first: Candidate | undefined;
    for (const offset of [-1, 0, 1]) {
      const group = byTime.get(center + offset);
      if (!group) { continue; }
      for (const item of group) {
        if (first && first.index <= item.index) { break; }
        if (Math.abs(item.time - time) <= CROSS_SOURCE_MATCH_WINDOW_MS) {
          first = item;
          break;
        }
      }
    }
    return first;
  };
  const excluded = new Set<T>();
  const combined = new Map<T, T>();
  for (const session of sessions) {
    const time = usageTime(session.ts);
    const id = ids.get(session.requestId)?.values().next().value;
    const match = nearby(fingerprints.get(usageFingerprint(session)), time);
    const exact = id && (!match || id.index < match.index) ? id : match;
    const item = exact ?? nearby(empty.get(session.model), time);
    if (item) {
      const proxy = item.record;
      ids.get(proxy.requestId)?.delete(item);
      remove(fingerprints.get(usageFingerprint(proxy)), item);
      remove(empty.get(proxy.model), item);
      if (usageIsEmpty(proxy) && !usageIsEmpty(session)) {
        // A late session supplies tokens, but the proxy fixes the billing date and charge.
        const filled = { ...session, ts: proxy.ts, upstream: proxy.upstream ?? session.upstream };
        if (proxy.reportedCostUsd !== undefined) {filled.reportedCostUsd = proxy.reportedCostUsd;}
        combined.set(session, filled);
        excluded.add(proxy);
      } else {
        excluded.add(session);
      }
    }
  }
  if (!excluded.size) { return records; }
  const kept = records.filter(record => !excluded.has(record));
  return combined.size ? kept.map(record => combined.get(record) ?? record) : kept;
}

type ParsedTokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheCreationLongTokens?: number;
  serverToolUseTokens: number;
  reportedCostUsd?: number;
};

function validReportedCost(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function tryParseAnthropicUsage(obj: unknown): ParsedTokenUsage | null {
  if (!obj || typeof obj !== 'object') {
    return null;
  }
  const o = obj as Record<string, unknown>;
  const u = (o.usage ?? o.token_usage ?? o.count_tokens) as Record<string, unknown> | undefined;
  if (!u) {
    return null;
  }
  const hasAnthropicUsage =
    typeof u.input_tokens === 'number' ||
    typeof u.output_tokens === 'number' ||
    typeof u.cache_read_input_tokens === 'number' ||
    typeof u.cache_creation_input_tokens === 'number' ||
    typeof u.cache_creation === 'object' ||
    typeof u.server_tool_use_input_tokens === 'number';
  if (!hasAnthropicUsage) {
    return null;
  }
  const cacheCreation =
    typeof u.cache_creation === 'object' && u.cache_creation !== null
      ? u.cache_creation as Record<string, unknown>
      : {};
  const cacheCreation5m =
    typeof cacheCreation.ephemeral_5m_input_tokens === 'number'
      ? cacheCreation.ephemeral_5m_input_tokens
      : 0;
  const cacheCreation1h =
    typeof cacheCreation.ephemeral_1h_input_tokens === 'number'
      ? cacheCreation.ephemeral_1h_input_tokens
      : 0;
  return {
    inputTokens: typeof u.input_tokens === 'number' ? u.input_tokens : 0,
    outputTokens: typeof u.output_tokens === 'number' ? u.output_tokens : 0,
    cacheReadTokens:
      typeof u.cache_read_input_tokens === 'number'
        ? u.cache_read_input_tokens
        : typeof u.cache_read_tokens === 'number'
          ? u.cache_read_tokens
          : 0,
    cacheCreationTokens:
      typeof u.cache_creation_input_tokens === 'number'
        ? u.cache_creation_input_tokens
        : typeof u.cache_creation_tokens === 'number'
          ? u.cache_creation_tokens
          : cacheCreation5m + cacheCreation1h,
    ...(cacheCreation1h > 0 ? { cacheCreationLongTokens: cacheCreation1h } : {}),
    serverToolUseTokens:
      typeof u.server_tool_use_input_tokens === 'number'
        ? u.server_tool_use_input_tokens
        : 0,
    ...(validReportedCost(u.cost) !== undefined
      ? { reportedCostUsd: validReportedCost(u.cost) }
      : {}),
  };
}

function tryParseOpenAIUsage(obj: unknown): ParsedTokenUsage | null {
  if (!obj || typeof obj !== 'object') {
    return null;
  }
  const o = obj as Record<string, unknown>;
  const u = o.usage as Record<string, unknown> | undefined;
  if (!u) {
    return null;
  }
  const promptDetails =
    typeof u.prompt_tokens_details === 'object' && u.prompt_tokens_details !== null
      ? u.prompt_tokens_details as Record<string, unknown>
      : {};
  const inputDetails =
    typeof u.input_tokens_details === 'object' && u.input_tokens_details !== null
      ? u.input_tokens_details as Record<string, unknown>
      : {};
  const promptTokens =
    typeof u.prompt_tokens === 'number'
      ? u.prompt_tokens
      : typeof u.input_tokens === 'number'
        ? u.input_tokens
        : 0;
  const cachedTokens =
    typeof promptDetails.cached_tokens === 'number'
      ? promptDetails.cached_tokens
      : typeof inputDetails.cached_tokens === 'number'
        ? inputDetails.cached_tokens
        : typeof u.prompt_cache_hit_tokens === 'number' ? u.prompt_cache_hit_tokens : 0;
  const cacheWriteTokens =
    typeof inputDetails.cache_write_tokens === 'number'
      ? inputDetails.cache_write_tokens
      : typeof promptDetails.cache_write_tokens === 'number'
        ? promptDetails.cache_write_tokens
        : 0;
  const cacheWriteDetailsRaw =
    typeof inputDetails.cache_write_tokens_details === 'object' &&
    inputDetails.cache_write_tokens_details !== null
      ? inputDetails.cache_write_tokens_details as Record<string, unknown>
      : typeof promptDetails.cache_write_tokens_details === 'object' &&
          promptDetails.cache_write_tokens_details !== null
        ? promptDetails.cache_write_tokens_details as Record<string, unknown>
        : {};
  const longCacheWriteTokens =
    typeof cacheWriteDetailsRaw.ttl_12h_tokens === 'number'
      ? cacheWriteDetailsRaw.ttl_12h_tokens
      : 0;
  return {
    // OpenAI includes cache reads and writes in the input total. Store mutually
    // exclusive buckets so pricing never bills either bucket twice.
    inputTokens: Math.max(0, promptTokens - cachedTokens - cacheWriteTokens),
    outputTokens:
      typeof u.completion_tokens === 'number'
        ? u.completion_tokens
        : typeof u.output_tokens === 'number'
          ? u.output_tokens
          : 0,
    cacheReadTokens: cachedTokens,
    cacheCreationTokens: cacheWriteTokens,
    ...(longCacheWriteTokens > 0 ? { cacheCreationLongTokens: longCacheWriteTokens } : {}),
    serverToolUseTokens: 0,
    ...(validReportedCost(u.cost) !== undefined
      ? { reportedCostUsd: validReportedCost(u.cost) }
      : {}),
  };
}

export function extractTokenUsage(body: unknown): (ParsedTokenUsage & { model: string }) | null {
  if (!body || typeof body !== 'object') {
    return null;
  }
  const o = body as Record<string, unknown>;

  const nestedResponse = o.response;
  if (nestedResponse && typeof nestedResponse === 'object') {
    const fromResponse = extractTokenUsage(nestedResponse);
    if (fromResponse) {
      return fromResponse;
    }
  }

  const model =
    typeof o.model === 'string' && o.model
      ? o.model
      : typeof nestedResponse === 'object' &&
        nestedResponse &&
        typeof (nestedResponse as Record<string, unknown>).model === 'string'
        ? String((nestedResponse as Record<string, unknown>).model)
        : '';

  const usage = o.usage && typeof o.usage === 'object'
    ? o.usage as Record<string, unknown>
    : {};
  const hasAnthropicUsage =
    typeof usage.cache_read_input_tokens === 'number' ||
    typeof usage.cache_creation_input_tokens === 'number' ||
    typeof usage.cache_creation === 'object' ||
    typeof usage.server_tool_use_input_tokens === 'number';
  const hasOpenAiUsage =
    !hasAnthropicUsage &&
    (typeof usage.prompt_tokens === 'number' ||
      typeof usage.completion_tokens === 'number' ||
      typeof usage.input_tokens === 'number' ||
      typeof usage.output_tokens === 'number' ||
      typeof usage.prompt_tokens_details === 'object' ||
      typeof usage.completion_tokens_details === 'object' ||
      typeof usage.input_tokens_details === 'object');

  let parsed = hasOpenAiUsage ? tryParseOpenAIUsage(o) : tryParseAnthropicUsage(o);
  if (!parsed) {
    parsed = hasOpenAiUsage ? tryParseAnthropicUsage(o) : tryParseOpenAIUsage(o);
  }
  if (!parsed) {
    return null;
  }
  if (
    parsed.inputTokens === 0 &&
    parsed.outputTokens === 0 &&
    parsed.cacheReadTokens === 0 &&
    parsed.cacheCreationTokens === 0 &&
    parsed.reportedCostUsd === undefined
  ) {
    return null;
  }
  for (const value of [parsed.inputTokens, parsed.outputTokens, parsed.cacheReadTokens,
    parsed.cacheCreationTokens, parsed.serverToolUseTokens, parsed.cacheCreationLongTokens ?? 0]) {
    if (!Number.isSafeInteger(value) || value < 0) { return null; }
  }
  return { ...parsed, model };
}

export function extractModelFromRequest(body: unknown): string {
  if (!body || typeof body !== 'object') {
    return '';
  }
  const o = body as Record<string, unknown>;
  return typeof o.model === 'string' && o.model ? o.model : '';
}

export function extractRequestId(body: unknown): string {
  if (!body || typeof body !== 'object') {
    return '';
  }
  const o = body as Record<string, unknown>;
  const id = o.id ?? (o.response as Record<string, unknown> | undefined)?.id;
  return typeof id === 'string' ? id : '';
}

function emptyModelStats(): UsageModelStats {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, requests: 0 };
}

function addRecordToStats(stats: UsageModelStats, r: TokenUsageRecord): void {
  stats.input += r.inputTokens;
  stats.output += r.outputTokens;
  stats.cacheRead += r.cacheReadTokens;
  stats.cacheCreation += r.cacheCreationTokens;
  stats.requests += 1;
}

export function computeCacheHitRate(
  inputTokens: number,
  cacheReadTokens: number
): number {
  const cacheable = inputTokens + cacheReadTokens;
  if (cacheable <= 0) {
    return 0;
  }
  return Math.min(100, (cacheReadTokens / cacheable) * 100);
}

export function aggregateUsage(
  records: TokenUsageRecord[],
  dayKey: (ts: string) => string = (ts) => ts.slice(0, 10),
): UsageAggregation {
  const usable = sanitizeUsageRecords(records);
  const agg: UsageAggregation = {
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheCreationTokens: 0,
    totalRequests: usable.length,
    totalTokens: 0,
    cacheHitRate: 0,
    byModel: Object.create(null),
    byDay: Object.create(null),
    byApp: {
      claude: emptyModelStats(),
      codex: emptyModelStats(),
      antigravity: emptyModelStats(),
    },
    timeSeries: [],
  };
  for (const r of usable) {
    agg.totalInputTokens += r.inputTokens;
    agg.totalOutputTokens += r.outputTokens;
    agg.totalCacheReadTokens += r.cacheReadTokens;
    agg.totalCacheCreationTokens += r.cacheCreationTokens;
    const modelKey = r.model || 'unknown';
    const m = agg.byModel[modelKey] ?? emptyModelStats();
    addRecordToStats(m, r);
    agg.byModel[modelKey] = m;
    const day = dayKey(r.ts);
    const d = agg.byDay[day] ?? emptyModelStats();
    addRecordToStats(d, r);
    agg.byDay[day] = d;
    addRecordToStats(agg.byApp[r.app], r);
  }
  agg.totalTokens =
    agg.totalInputTokens +
    agg.totalOutputTokens +
    agg.totalCacheReadTokens +
    agg.totalCacheCreationTokens;
  agg.cacheHitRate = computeCacheHitRate(agg.totalInputTokens, agg.totalCacheReadTokens);
  agg.timeSeries = Object.keys(agg.byDay).sort().slice(-30).map((key) => {
    const day = agg.byDay[key];
    return {
      key, label: key.slice(5), requests: day.requests,
      inputTokens: day.input, outputTokens: day.output,
      cacheReadTokens: day.cacheRead, cacheCreationTokens: day.cacheCreation,
    };
  });
  return agg;
}
