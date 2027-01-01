import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { AgentTool } from '../aiCli/agentTools';
import { scanClaudeSessionUsage } from './claudeSessionUsage';
import { CODEX_GATEWAY_PROVIDER_ID, resolveCodexHome } from './codexSettings';
import type { TokenUsageRecord } from './gatewayUsageTracker';
import type { SessionPosition, SessionCursor } from './gatewayUsageHistory';
import { listJsonlFiles, mapSessionFiles, readSessionLines } from './sessionFiles';

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

// Codex repeats token_count when only quota changes. Antigravity's official
// status line also emits cumulative snapshots on unrelated UI updates.
function parseSnapshot(
  app: 'codex' | 'antigravity', line: string, session: string, state: SessionPosition
): TokenUsageRecord | undefined {
  if (app === 'codex' && !/"(?:session_meta|turn_context|token_count)"/.test(line)) { return; }
  let entry;
  try { entry = JSON.parse(line); } catch { return; }
  if (app === 'codex') {
    const data = entry?.payload;
    if (entry?.type === 'session_meta') {
      const id = data?.model_provider;
      state.provider = id === CODEX_GATEWAY_PROVIDER_ID || id === 'openai' ? id : undefined;
      return;
    }
    if (entry?.type === 'turn_context') {
      if (typeof data?.model === 'string') { state.model = data.model; }
      return;
    }
    if (entry?.type !== 'event_msg' || data?.type !== 'token_count' ||
        state.provider === CODEX_GATEWAY_PROVIDER_ID) { return; }
  } else if (typeof entry?.model === 'string') {
    state.model = entry.model;
  }
  const usage = app === 'codex' ? entry?.payload?.info?.total_token_usage : entry;
  const ts = entry?.timestamp;
  if (!usage || typeof ts !== 'string' || !Number.isFinite(Date.parse(ts))) { return; }
  const input = count(usage.input_tokens);
  const output = count(usage.output_tokens);
  const cached = Math.min(input, count(usage.cached_input_tokens));
  if (!input && !output) { return; }
  const prev = state.totals;
  // A resumed/forked thread may replay older snapshots.
  if (prev && input + output <= prev.input + prev.output) { return; }
  state.totals = { input, output, cached };
  const added = Math.max(0, input - (prev?.input ?? 0));
  const cacheReadTokens = Math.min(added, Math.max(0, cached - (prev?.cached ?? 0)));
  const provider = app === 'codex' ? (state.provider === 'openai' ? 'OpenAI' : 'Codex') : 'Antigravity';
  return {
    app, source: 'session', ts, model: state.model || 'unknown', provider,
    upstream: app + '-session', requestId: [app, session, input, output].join('-'),
    inputTokens: added - cacheReadTokens, outputTokens: Math.max(0, output - (prev?.output ?? 0)),
    cacheReadTokens, cacheCreationTokens: 0, serverToolUseTokens: 0,
  };
}

export async function scanSessionUsage(
  previous: SessionCursor, enabled: readonly AgentTool[], storage: string, codexHome = resolveCodexHome()
): Promise<{ records: TokenUsageRecord[]; cursor: SessionCursor }> {
  const cursor = { ...previous };
  const records: TokenUsageRecord[] = [];
  if (enabled.includes('claude')) {
    const result = await scanClaudeSessionUsage(previous.claude ?? {});
    cursor.claude = result.cursor;
    for (const record of result.records) { records.push(record); }
  }
  for (const app of ['codex', 'antigravity'] as const) {
    if (!enabled.includes(app)) { continue; }
    const folders = app === 'codex'
      ? [path.join(codexHome, 'sessions'), path.join(codexHome, 'archived_sessions')]
      : [path.join(storage, 'antigravity-usage')];
    const positions = { ...previous[app] };
    cursor[app] = positions;
    // A session can be copied or moved during archiving. Only one worker owns its cursor.
    const byName = new Map<string, string[]>();
    for (const files of await Promise.all(folders.map(listJsonlFiles))) {
      for (const file of files) {
        const name = path.basename(file);
        if (app === 'codex' && !name.startsWith('rollout-')) { continue; }
        const copies = byName.get(name);
        if (copies) { copies.push(file); }
        else { byName.set(name, [file]); }
      }
    }
    const batches = await mapSessionFiles([...byName.keys()], async name => {
      const id = createHash('sha256').update(name).digest('hex').slice(0, 24);
      const state = { ...(positions[id] ?? { offset: 0 }) };
      const rows: TokenUsageRecord[] = [];
      for (const file of byName.get(name)!) {
        state.offset = await readSessionLines(file, state.offset, line => {
          const record = parseSnapshot(app, line, id, state);
          if (record) { rows.push(record); }
        });
      }
      positions[id] = state;
      return rows;
    });
    for (const batch of batches) { for (const record of batch) { records.push(record); } }
  }
  return { records, cursor };
}
