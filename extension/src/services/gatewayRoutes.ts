import { randomBytes } from 'node:crypto';
import { gatewayCacheKey } from './gatewayIdentity';
import type { IncomingHttpHeaders } from 'http';
import type { AiCliGatewayUpstream } from './aiCliGatewayUpstream';
import { inferCodexWireFromBaseUrl } from '../aiCli/providerPresets';
import { normalizeProviderBaseUrl } from '../aiCli/providerBaseUrl';

export type GatewayWire = 'messages' | 'responses' | 'chat' | 'direct';
export type GatewayRoute = {
  time: number;
  app: 'claude' | 'codex';
  elapsedMs: number;
  attempts: { provider: string; wire: GatewayWire; status: number; ms: number; retryAfterMs?: number }[];
};

// Keys stay process-local. Do not use raw credentials, session ids or URLs in public diagnostics.
const secret = randomBytes(32);

export function upstreamId(u: AiCliGatewayUpstream): string {
  return gatewayCacheKey(secret, u.apiKey.trim(), [
    normalizeProviderBaseUrl(u.baseUrl),
    u.apiKind,
    u.codexApiFormat,
    u.providerId,
  ]);
}

export function sessionKey(headers: IncomingHttpHeaders, path: string, model: string): string | undefined {
  const value =
    headers['x-claude-code-session-id'] ||
    headers['session_id'] ||
    headers['session-id'] ||
    headers['x-session-id'] ||
    headers['x-conversation-id'];
  return typeof value === 'string' && value.trim() ? gatewayCacheKey(secret, value, [path.split('?')[0], model]) : undefined;
}

export function isCodexResponsesPath(urlPath: string): boolean {
  const path = urlPath.split('?')[0];
  return path.endsWith('/responses') || path.endsWith('/responses/compact');
}

export function routeWire(method: string, path: string, u: AiCliGatewayUpstream): GatewayWire {
  if (method !== 'POST') {
    return 'direct';
  }
  if (isCodexResponsesPath(path)) {
    if (u.apiKind === 'anthropic') {
      return 'messages';
    }
    return (u.codexApiFormat ?? inferCodexWireFromBaseUrl(u.baseUrl)) === 'openai_chat' ? 'chat' : 'responses';
  }
  if (path.split('?')[0].endsWith('/messages')) {
    return u.apiKind === 'openai' || u.codexApiFormat ? 'chat' : 'messages';
  }
  return 'direct';
}

export function retryAfterMs(value: string | undefined, now = Date.now()): number | undefined {
  if (!value?.trim()) {
    return undefined;
  }
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 86_400_000) : undefined;
}

/** Only bind the session which needed a fallback. No configuration writes. */
export class GatewaySessions {
  private readonly choices = new Map<string, { id: string; until: number }>();

  get(session?: string) {
    const choice = session && this.choices.get(session);
    return choice && choice.until > Date.now() ? choice.id : undefined;
  }

  remember(session: string | undefined, id: string, primary: string) {
    if (!session) {
      return;
    }
    this.choices.delete(session);
    if (id === primary) {
      return;
    }
    if (this.choices.size >= 512) {
      this.choices.delete(this.choices.keys().next().value!);
    }
    this.choices.set(session, { id, until: Date.now() + 300_000 });
  }

  clear() {
    this.choices.clear();
  }
}
