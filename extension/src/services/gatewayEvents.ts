import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';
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
  const result: { usage: ReturnType<typeof extractTokenUsage>; requestId: string } = { usage: null, requestId: '' };
  let anthropic: Chunk | undefined;
  readGatewayEvents(stream, (chunk, event) => {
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
    result.usage = extractTokenUsage(body) ?? result.usage;
    result.requestId = extractRequestId(body) || result.requestId;
    translate?.(chunk, event);
  }, !translate);
  return result;
}
