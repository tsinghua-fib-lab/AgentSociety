import { listJsonlFiles, mapSessionFiles, readSessionLines } from './sessionFiles';
import { CLAUDE_SETTINGS_DIR } from './claudeCodeSettings';
import * as path from 'path';
import type { TokenUsageRecord } from './gatewayUsageTracker';

type SessionUsage = {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  cache_creation?: {
    ephemeral_1h_input_tokens?: unknown;
  };
};

type SessionMessage = {
  id?: unknown;
  role?: unknown;
  model?: unknown;
  usage?: SessionUsage;
};

type SessionEntry = {
  type?: unknown;
  timestamp?: unknown;
  message?: SessionMessage;
};

type ClaudeSessionUsageCursor = Record<string, number>;

type ClaudeSessionUsageScanResult = {
  records: TokenUsageRecord[];
  cursor: ClaudeSessionUsageCursor;
};

function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

function parseClaudeSessionUsageLine(line: string): TokenUsageRecord | null {
  if (!line.includes('"assistant"')) { return null; }
  let entry: SessionEntry;
  try {
    entry = JSON.parse(line) as SessionEntry;
  } catch {
    return null;
  }
  if (entry.type !== 'assistant' || entry.message?.role !== 'assistant') {
    return null;
  }
  const messageId =
    typeof entry.message.id === 'string' ? entry.message.id.trim() : '';
  const model =
    typeof entry.message.model === 'string' ? entry.message.model.trim() : '';
  const timestamp =
    typeof entry.timestamp === 'string' ? entry.timestamp.trim() : '';
  const usage = entry.message.usage;
  if (!messageId || !model || !timestamp || !usage) {
    return null;
  }
  const inputTokens = tokenCount(usage.input_tokens);
  const outputTokens = tokenCount(usage.output_tokens);
  const cacheReadTokens = tokenCount(usage.cache_read_input_tokens);
  const cacheCreationTokens = tokenCount(usage.cache_creation_input_tokens);
  const cacheCreationLongTokens = tokenCount(
    usage.cache_creation?.ephemeral_1h_input_tokens
  );
  if (
    inputTokens === 0 &&
    outputTokens === 0 &&
    cacheReadTokens === 0 &&
    cacheCreationTokens === 0
  ) {
    return null;
  }
  return {
    app: 'claude',
    source: 'session',
    model,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    ...(cacheCreationLongTokens > 0 ? { cacheCreationLongTokens } : {}),
    serverToolUseTokens: 0,
    requestId: messageId,
    upstream: 'claude-session',
    provider: 'Claude Code',
    status: 200,
    ts: timestamp,
  };
}

export async function scanClaudeSessionUsage(
  cursor: ClaudeSessionUsageCursor,
  projectsDirectory = path.join(CLAUDE_SETTINGS_DIR, 'projects')
): Promise<ClaudeSessionUsageScanResult> {
  const files = await listJsonlFiles(projectsDirectory);
  const nextCursor = { ...cursor };
  const recordsByRequestId = new Map<string, TokenUsageRecord>();
  const batches = await mapSessionFiles(files, async filePath => {
    const rows: TokenUsageRecord[] = [];
    nextCursor[filePath] = await readSessionLines(filePath, cursor[filePath] ?? 0, line => {
      const record = parseClaudeSessionUsageLine(line);
      if (record) { rows.push(record); }
    });
    return rows;
  });
  for (const rows of batches) {
    for (const record of rows) {
      const previous = recordsByRequestId.get(record.requestId);
      const previousTotal = previous
        ? previous.inputTokens +
          previous.outputTokens +
          previous.cacheReadTokens +
          previous.cacheCreationTokens
        : -1;
      const currentTotal =
        record.inputTokens +
        record.outputTokens +
        record.cacheReadTokens +
        record.cacheCreationTokens;
      if (!previous || currentTotal >= previousTotal) {
        recordsByRequestId.set(record.requestId, record);
      }
    }
  }
  return { records: [...recordsByRequestId.values()], cursor: nextCursor };
}
