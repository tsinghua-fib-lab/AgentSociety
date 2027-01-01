import { StringDecoder } from 'node:string_decoder';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { createParser } from 'eventsource-parser';
import { extractRequestId, extractTokenUsage } from './gatewayUsageTracker';

type Chunk = Record<string, unknown>;

/** 增量解析 SSE，保留跨网络分块的 UTF-8 字符和多行 data。 */
export function readGatewayEvents(
  stream: Readable, consume: (chunk: Chunk, event: string) => void, observeOnly = false
): void {
  const decoder = new StringDecoder('utf8');
  const parser = createParser({
    maxBufferSize: 8 * 1024 * 1024,
    onError(error) {
      if (error.type !== 'max-buffer-size-exceeded') { return; }
      // 用量旁路失败不能阻断原文转发。协议转换则不能漏发半个事件。
      stream.off('data', feed);
      stream.off('end', finish);
      if (!observeOnly) { stream.destroy(error); }
    },
    onEvent({ data, event }) {
      if (deliver(data, event) || !data.includes('\n')) { return; }
      // 部分兼容端只用单个换行分隔 JSON。标准多行事件优先整段解析。
      for (const line of data.split('\n')) { deliver(line, event); }
    },
  });
  function deliver(data: string, event?: string): boolean {
    if (!data || data === '[DONE]') { return true; }
    let value: unknown;
    try { value = JSON.parse(data); } catch { return false; }
    if (value && typeof value === 'object' && !Array.isArray(value)) { consume(value as Chunk, event ?? ''); }
    return true;
  }
  function feed(chunk: Buffer) { parser.feed(decoder.write(chunk)); }
  function finish() { parser.feed(decoder.end() + '\n\n'); }
  stream.on('data', feed);
  stream.once('end', finish);
}

/** 用量通常在最后一个事件中，不能只检查流的前缀。 */
export function trackStreamUsage(stream: Readable, translate?: (chunk: Chunk, event: string) => void) {
  const result: { usage: ReturnType<typeof extractTokenUsage>; requestId: string; failure?: number } = { usage: null, requestId: '' };
  let anthropic: Chunk | undefined;
  readGatewayEvents(stream, (chunk, event) => {
    result.failure ??= streamErrorStatus(chunk, event);
    if (result.failure) { return; }
    let body = chunk;
    const kind = event || chunk.type;
    if (kind === 'message_start' && chunk.message && typeof chunk.message === 'object') {
      const { id, usage, model } = chunk.message as Chunk;
      anthropic = { id, usage, model };
      body = anthropic;
    } else if (kind === 'message_delta' && anthropic && chunk.usage) {
      // Anthropic 的输入在 message_start，输出是 message_delta 中的累计值。
      anthropic.usage = { ...anthropic.usage as Chunk, ...chunk.usage as Chunk };
      body = anthropic;
    }
    const next = extractTokenUsage(body);
    if (next) {
      // Token totals and the final bill may arrive in separate frames.
      const prior = result.usage;
      if (prior && !next.inputTokens && !next.outputTokens && !next.cacheReadTokens && !next.cacheCreationTokens) {
        prior.reportedCostUsd = next.reportedCostUsd;
      } else {
        if (prior?.reportedCostUsd !== undefined) { next.reportedCostUsd ??= prior.reportedCostUsd; }
        next.model ||= prior?.model ?? '';
        result.usage = next;
      }
    }
    result.requestId = extractRequestId(body) || result.requestId;
    translate?.(chunk, event);
  }, !translate);
  return result;
}

// Only retry errors that clearly indicate a temporary service failure. A bad
// prompt, permissions failure or an unknown event must never be replayed.
export function streamErrorStatus(chunk: Chunk, event: string): number | undefined {
  const kind = event || chunk.type;
  if (!chunk.error && kind !== 'error' && kind !== 'response.failed') { return undefined; }
  const error = (chunk.error ?? (chunk.response as Chunk | undefined)?.error ?? chunk) as Chunk;
  switch (error.code || error.type) {
    case 'rate_limit_error':
    case 'rate_limit_exceeded': return 429;
    case 'overloaded_error':
    case 'overloaded':
    case 'server_error':
    case 'service_unavailable': return 503;
    default: return 400;
  }
}

/** Delay committing HTTP 200 only until the first data event. The raw bytes
 * are replayed exactly once. A comment-only stream cannot stall indefinitely. */
export function inspectStreamStart(
  source: IncomingMessage, accept: (stream: UpstreamResponse) => void,
  reject: (status: number) => void
): void {
  if (source.statusCode !== 200 || !/text\/event-stream/i.test(source.headers['content-type'] ?? '')) {
    accept(source);
    return;
  }
  const decoder = new StringDecoder('utf8');
  const prefix: Buffer[] = [];
  let length = 0;
  let timer: NodeJS.Timeout | undefined;
  let verdict: number | undefined;
  const parser = createParser({
    onEvent({event, data}) {
      if (verdict !== undefined || event === 'ping' || !data) { return; }
      try {
        const value = JSON.parse(data);
        if (value?.type === 'ping') { return; }
        if (!value || typeof value !== 'object') { verdict = 200; return; }
        verdict = streamErrorStatus(value, event || '') ?? 200;
      } catch { verdict = 200; }
    },
  });
  function release() {
    clearTimeout(timer);
    source.off('data', inspect);
    source.off('end', finish);
    source.off('error', abort);
  }
  function abort() { release(); reject(502); }
  function finish() {
    release();
    if (source.readableEnded && verdict === undefined && length < 65536) {
      parser.feed(decoder.end() + '\n\n');
    }
    if (verdict === 503 || verdict === 429) {
      reject(verdict);
      source.destroy();
      return;
    }
    // If the stream ended without a blank separator we can no longer
    // unshift() into it. Use a short replacement stream for that case.
    if (source.readableEnded) {
      accept(Object.assign(Readable.from(prefix), { headers: source.headers, statusCode: source.statusCode }));
      return;
    }
    source.pause();
    if (length) { source.unshift(Buffer.concat(prefix, length)); }
    accept(source);
    source.resume();
  }
  function inspect(bytes: Buffer) {
    timer ??= setTimeout(finish, 250);
    prefix.push(bytes);
    length += bytes.length;
    if (length <= 65536) { parser.feed(decoder.write(bytes)); }
    if (verdict !== undefined || length >= 65536) { finish(); }
  }
  source.once('error', abort);
  source.once('end', finish);
  source.on('data', inspect);
}

export type UpstreamResponse = Readable & Pick<IncomingMessage, 'headers' | 'statusCode'>;
