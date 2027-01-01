import type { IncomingMessage } from 'http';
import type { Readable } from 'stream';
import { applyUpstreamAuthHeaders } from '../aiCli/upstreamAuthHeaders';
import type { AiCliGatewayUpstream } from './aiCliGatewayUpstream';

const MAX_BODY_BYTES = 64 * 1024 * 1024;

export function summarizeUpstreamErrorBody(body: Buffer, status: number): string {
  if (body.length === 0) {
    return `upstream HTTP ${status}`;
  }
  const text = body.toString('utf-8').trim();
  if (text.length > 500) {
    return `${text.slice(0, 500)}…`;
  }
  return text;
}

export function normalizeGatewayErrorPayload(status: number, payload: unknown): Record<string, unknown> {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const obj = payload as Record<string, unknown>;
    if (obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error)) {
      const nested = obj.error as Record<string, unknown>;
      if (typeof nested.message === 'string' && nested.message.trim()) {
        const out: Record<string, unknown> = {
          error: {
            message: nested.message,
            type:
              typeof nested.type === 'string' && nested.type.trim()
                ? nested.type
                : 'agentsociety_gateway_error',
            code:
              typeof nested.code === 'string' && nested.code.trim()
                ? nested.code
                : 'gateway_error',
          },
        };
        if (typeof nested.hint === 'string' && nested.hint.trim()) {
          (out.error as Record<string, unknown>).hint = nested.hint;
        } else if (typeof obj.hint === 'string' && obj.hint.trim()) {
          (out.error as Record<string, unknown>).hint = obj.hint;
        }
        return out;
      }
    }
    const code = typeof obj.error === 'string' ? obj.error : 'gateway_error';
    const message =
      typeof obj.message === 'string' && obj.message.trim()
        ? obj.message
        : typeof obj.error === 'string'
          ? obj.error
          : `HTTP ${status}`;
    const out: Record<string, unknown> = {
      error: {
        message,
        type: 'agentsociety_gateway_error',
        code,
      },
    };
    if (typeof obj.hint === 'string' && obj.hint.trim()) {
      (out.error as Record<string, unknown>).hint = obj.hint;
    }
    return out;
  }
  return {
    error: {
      message: typeof payload === 'string' && payload.trim() ? payload : `HTTP ${status}`,
      type: 'agentsociety_gateway_error',
      code: 'gateway_error',
    },
  };
}

export function shouldRecordGatewayRequest(method: string, urlPath: string): boolean {
  const path = urlPath.split('?')[0];
  if (path.includes('/health') || path === '/v1/usage' || path === '/usage') {
    return false;
  }
  if (method === 'GET' && path.includes('/models')) {
    return false;
  }
  if (
    method === 'POST' &&
    (path.includes('/messages') ||
      path.includes('/responses') ||
      path.includes('/chat/completions'))
  ) {
    return true;
  }
  return false;
}

export function normalizeGatewayRequestPath(urlPath: string): string {
  const anthropicPrefix = '/api/anthropic';
  if (urlPath === anthropicPrefix) {
    return '/';
  }
  if (urlPath.startsWith(`${anthropicPrefix}/`)) {
    return urlPath.slice(anthropicPrefix.length);
  }
  return urlPath;
}

/** Bound buffering for incoming requests and protocol conversion. Iteration rejects on premature close. */
export async function readGatewayBody(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) { throw new Error('body_too_large'); }
    chunks.push(chunk);
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
}

// Keep client cookies, account identifiers, local keys and forwarding headers on this host.
const UPSTREAM_HEADERS = [
  'accept', 'content-type', 'content-encoding', 'anthropic-version', 'anthropic-beta', 'openai-beta', 'idempotency-key',
];

export function filterForwardHeaders(
  headers: IncomingMessage['headers'],
  upstreamHost: string
): Record<string, string> {
  const out: Record<string, string> = { host: upstreamHost };
  for (const key of UPSTREAM_HEADERS) {
    const value = headers[key];
    if (value) { out[key] = Array.isArray(value) ? value.join(', ') : value; }
  }
  return out;
}

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'set-cookie',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export function filterProxyResponseHeaders(
  headers: IncomingMessage['headers']
): Record<string, string | string[]> {
  const connectionTokens = new Set(
    String(headers.connection ?? '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean)
  );
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    const normalized = key.toLowerCase();
    if (
      value === undefined ||
      HOP_BY_HOP_RESPONSE_HEADERS.has(normalized) ||
      connectionTokens.has(normalized)
    ) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

export function reportedCostFromHeaders(headers: IncomingMessage['headers']): number | undefined {
  const raw = headers['x-litellm-response-cost'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

export function applyUpstreamAuth(
  headers: Record<string, string>,
  apiKey: string,
  upstreamBaseUrl: string,
  authHeaderMode?: AiCliGatewayUpstream['authHeaderMode']
): void {
  applyUpstreamAuthHeaders(headers, apiKey, {
    upstreamBaseUrl,
    mode: authHeaderMode,
  });
}
