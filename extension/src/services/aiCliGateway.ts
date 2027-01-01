import { isDeepStrictEqual } from 'node:util';
import * as http from 'http';
import type { ClientRequest, IncomingMessage, ServerResponse } from 'http';
import * as https from 'https';
import { URL } from 'url';
import { once } from 'events';
import { inferCodexWireFromBaseUrl } from '../aiCli/providerPresets';
import {
  CodexChatStreamTranslator,
  formatResponsesSseEvent,
  translateChatCompletionToResponses,
  translateResponsesRequestToChat,
} from './codexResponsesBridge';
import { readCodexModelCatalogDocument } from './codexModelCatalog';
import {
  buildLocalGatewayBaseUrl,
  resolveUpstreamTargetUrl,
  upstreamTargetsLocalGateway,
  type AiCliGatewayUpstream,
} from './aiCliGatewayUpstream';
import {
  applyUpstreamAuth, filterForwardHeaders, filterProxyResponseHeaders, normalizeGatewayErrorPayload,
  normalizeGatewayRequestPath, readGatewayBody, reportedCostFromHeaders, shouldRecordGatewayRequest,
  summarizeUpstreamErrorBody,
} from './gatewayHttp';
import { inspectStreamStart, trackStreamUsage, type UpstreamResponse } from './gatewayEvents';
import { GatewaySessions, isCodexResponsesPath, retryAfterMs, routeWire, sessionKey, upstreamId, type GatewayRoute } from './gatewayRoutes';
export { filterProxyResponseHeaders, normalizeGatewayRequestPath, shouldRecordGatewayRequest } from './gatewayHttp';
import { isValidGatewayAuthToken } from './aiCliGatewayUpstream';
import { applyAnthropicModelMapping } from './anthropicModelMapping';
import { buildAnthropicGatewayModelsResponse } from './anthropicGatewayModels';
import {
  OpenAiChatToAnthropicStreamTranslator,
  translateAnthropicMessagesToOpenAiChat,
  translateOpenAiChatToAnthropicMessage,
} from './anthropicOpenAiBridge';
import {
  AnthropicMessagesToResponsesStreamTranslator,
  formatResponsesSseEvent as formatAnthropicResponsesSseEvent,
  translateAnthropicMessageToResponses,
  translateResponsesRequestToAnthropicMessages,
} from './responsesAnthropicBridge';
import {
  buildFailoverUpstreamOrder,
  FAILOVER_MAX_ATTEMPTS,
  isCircuitOpen,
  isHalfOpen,
  recordUpstreamFailure,
  recordUpstreamSuccess,
  shouldFailoverHttpStatus,
  upstreamHealth,
  type CircuitBreakerHealth,
  type CircuitBreakerState,
} from './gatewayFailover';
import {
  applyPreflightRectifiers,
  applyRectifierRetryFix,
  classifyRectifierRetry,
  DEFAULT_GATEWAY_RECTIFIER_SETTINGS,
  rectifierFixChanged,
  type GatewayRectifierSettings,
  type RectifierRetryKind,
} from './gatewayRequestRectifier';
import {
  applyBedrockRequestOptimizer,
  DEFAULT_GATEWAY_OPTIMIZER_SETTINGS,
  type GatewayOptimizerSettings,
} from './bedrockRequestOptimizer';
import { createOutboundProxyAgent, type OutboundProxyConfig } from './gatewayOutboundProxy';
import { GatewayRuntimeStatsTracker, type GatewayRuntimeStats } from './gatewayRuntimeStats';
import {
  extractTokenUsage,
  extractModelFromRequest,
  extractRequestId,
  type UsageListener,
  type UsageRecordContext,
} from './gatewayUsageTracker';

const DEFAULT_GATEWAY_PORT_START = 15721;
const DEFAULT_GATEWAY_PORT_END = 15820;
const DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

export type AiCliGatewayStatus = {
  running: boolean;
  port?: number;
  baseUrl?: string;
  upstreamBaseUrl?: string;
  error?: string;
  stats?: GatewayRuntimeStats;
  recentRoutes?: GatewayRoute[];
  failoverHealth?: Record<GatewayClient, Record<string, CircuitBreakerHealth>>;
};

export type GatewayLogEntry = {
  ts: string;
  method: string;
  path: string;
  upstream: string;
  status: number;
  ms: number;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  failoverFrom?: string;
};

export type AiCliGatewayLogListener = (entry: GatewayLogEntry) => void;
type GatewayClient = 'claude' | 'codex';
export type GatewayUpstreams = Record<GatewayClient, AiCliGatewayUpstream[]>;

type ProxyAttemptResult = {
  ok: boolean;
  status: number;
  canRetry: boolean;
  detail?: string;
  retryAfterMs?: number;
  usageRecorded?: boolean;
  reportedCostUsd?: number;
};

function isAnthropicMessagesPath(urlPath: string): boolean {
  return urlPath.split('?')[0].includes('/messages');
}

function parseRequest(body: Buffer): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(body.toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function applyAnthropicRequestMapping(
  upstream: AiCliGatewayUpstream,
  urlPath: string,
  body: Buffer,
  parsed: Record<string, unknown> | undefined,
  rectifier: GatewayRectifierSettings = DEFAULT_GATEWAY_RECTIFIER_SETTINGS,
  optimizer: GatewayOptimizerSettings = DEFAULT_GATEWAY_OPTIMIZER_SETTINGS
): { body: Buffer; model: string } {
  if (!isAnthropicMessagesPath(urlPath) || !parsed) {
    return { body, model: '' };
  }
  try {
    const mapped = applyAnthropicModelMapping(parsed, upstream);
    const model =
      mapped.mappedModel ??
      mapped.originalModel ??
      extractModelFromRequest(parsed);
    let next = applyPreflightRectifiers(mapped.body, rectifier, model);
    next = applyBedrockRequestOptimizer(next, optimizer, upstream.baseUrl);
    if (!mapped.mappedModel && next === mapped.body) {
      return { body, model };
    }
    return { body: Buffer.from(JSON.stringify(next), 'utf-8'), model };
  } catch {
    return { body, model: '' };
  }
}

/**
 * Local HTTP proxy server that intercepts Claude Code / Codex API requests
 * and forwards them to configured upstream providers with format translation.
 *
 * ## Architecture
 *
 * The gateway runs on `127.0.0.1:{port}` and handles two primary request paths:
 *
 * - **Anthropic Messages** (`/v1/messages`): May be forwarded directly
 *   (passthrough) or translated to OpenAI Chat if the upstream provider
 *   has `codexApiFormat` set.
 * - **OpenAI Responses** (`/v1/responses`): May be forwarded directly or
 *   translated to OpenAI Chat via the Codex bridge.
 *
 * ## Format Translation
 *
 * When the upstream provider's API format differs from the client's request
 * format, the gateway uses bridges:
 *
 * - `proxyAnthropicMessagesViaOpenAiChat()` — Anthropic Messages → OpenAI Chat
 * - `proxyCodexResponsesViaChat()` — OpenAI Responses → OpenAI Chat
 *
 * ## Failover
 *
 * Each client has its own list of providers in
 * priority order. Circuit breakers prevent hammering failed providers.
 * A fallback is scoped to the current session. User defaults remain intact.
 *
 * @see AiCliGatewayManager for provider lifecycle management
 * @see anthropicOpenAiBridge for Anthropic↔OpenAI format translation
 * @see codexResponsesBridge for Codex Responses↔Chat format translation
 */
export class AiCliGateway {
  private server: http.Server | null = null;
  private starting?: Promise<void>;
  private port: number | null = null;
  // An empty queue means this protocol is disabled. Never borrow another client's primary.
  private readonly routes: GatewayUpstreams = { claude: [], codex: [] };
  private readonly limitedUntil = new Map<string, number>();
  private readonly circuit = new Map<string, CircuitBreakerState>();
  private lastError: string | undefined;
  private logListener: AiCliGatewayLogListener | null = null;
  private usageListener: UsageListener | null = null;
  private readonly sessions = { claude: new GatewaySessions(), codex: new GatewaySessions() };
  private readonly recentRoutes: GatewayRoute[] = [];
  private readonly statsTracker = new GatewayRuntimeStatsTracker();
  private outboundProxy: OutboundProxyConfig | null = null;
  private outboundProxyAgent: ReturnType<typeof createOutboundProxyAgent>;
  private outboundProxyKey = '';
  private directHttpAgent: http.Agent | undefined;
  private directHttpsAgent: https.Agent | undefined;
  private rectifier: GatewayRectifierSettings = { ...DEFAULT_GATEWAY_RECTIFIER_SETTINGS };
  private optimizer: GatewayOptimizerSettings = { ...DEFAULT_GATEWAY_OPTIMIZER_SETTINGS };
  private readonly rectifierRetriedKinds = new WeakMap<IncomingMessage, Set<RectifierRetryKind>>();

  constructor(
    private readonly upstreamIdleTimeoutMs = DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS
  ) {}

  onLog(listener: AiCliGatewayLogListener | null): void {
    this.logListener = listener;
  }

  onUsage(listener: UsageListener | null): void {
    this.usageListener = listener;
  }

  configureOutboundProxy(proxy: OutboundProxyConfig | null): void {
    const normalized = proxy?.url.trim()
      ? { ...proxy, url: proxy.url.trim() }
      : null;
    const key = normalized
      ? JSON.stringify([normalized.url, normalized.username ?? '', normalized.password ?? ''])
      : '';
    if (key === this.outboundProxyKey) {
      return;
    }
    this.outboundProxyAgent?.destroy();
    this.outboundProxyAgent = undefined;
    this.outboundProxy = normalized;
    this.outboundProxyKey = key;
  }

  configureRectifier(settings: Partial<GatewayRectifierSettings> | null): void {
    this.rectifier = {
      ...DEFAULT_GATEWAY_RECTIFIER_SETTINGS,
      ...(settings ?? {}),
    };
  }

  getRectifierSettings(): GatewayRectifierSettings {
    return { ...this.rectifier };
  }

  configureOptimizer(settings: Partial<GatewayOptimizerSettings> | null): void {
    this.optimizer = {
      ...DEFAULT_GATEWAY_OPTIMIZER_SETTINGS,
      ...(settings ?? {}),
    };
  }

  getOptimizerSettings(): GatewayOptimizerSettings {
    return { ...this.optimizer };
  }

  private rectifierKindsFor(req: IncomingMessage): Set<RectifierRetryKind> {
    let kinds = this.rectifierRetriedKinds.get(req);
    if (!kinds) {
      kinds = new Set();
      this.rectifierRetriedKinds.set(req, kinds);
    }
    return kinds;
  }

  private outboundAgent(protocol: string): http.Agent | undefined {
    if (this.outboundProxy) {
      this.outboundProxyAgent ??= createOutboundProxyAgent(this.outboundProxy);
      return this.outboundProxyAgent;
    }
    if (protocol === 'https:') {
      this.directHttpsAgent ??= new https.Agent({ keepAlive: true });
      return this.directHttpsAgent;
    }
    if (protocol === 'http:') {
      this.directHttpAgent ??= new http.Agent({ keepAlive: true });
      return this.directHttpAgent;
    }
    return undefined;
  }

  private bindProxyRequestLifecycle(
    proxyReq: ClientRequest,
    clientReq: IncomingMessage,
    clientRes: ServerResponse
  ): void {
    proxyReq.setTimeout(this.upstreamIdleTimeoutMs, () => {
      proxyReq.destroy(new Error('upstream_idle_timeout'));
    });
    const abortUpstream = () => {
      if (!clientRes.writableEnded && !proxyReq.destroyed) {
        proxyReq.destroy(new Error('client_disconnected'));
      }
    };
    clientReq.once('aborted', abortUpstream);
    clientRes.once('close', abortUpstream);
    proxyReq.once('close', () => {
      clientReq.off('aborted', abortUpstream);
      clientRes.off('close', abortUpstream);
    });
  }

  private proxyRequestErrorResult(
    err: Error,
    clientReq: IncomingMessage,
    clientRes: ServerResponse
  ): ProxyAttemptResult {
    if (
      err.message === 'client_disconnected' ||
      clientReq.aborted ||
      clientRes.destroyed
    ) {
      return { ok: false, status: 499, canRetry: false, detail: 'client_disconnected' };
    }
    this.lastError = err.message;
    if (err.message === 'upstream_idle_timeout') {
      return { ok: false, status: 504, canRetry: true, detail: err.message };
    }
    return clientRes.headersSent
      ? { ok: false, status: 502, canRetry: false, detail: err.message }
      : { ok: false, status: 0, canRetry: true, detail: err.message };
  }

  private normalizeCodexUpstream(upstream: AiCliGatewayUpstream): AiCliGatewayUpstream {
    const baseUrl = upstream.baseUrl.trim();
    const explicitFormat = upstream.codexApiFormat;
    return {
      ...upstream,
      baseUrl,
      apiKey: upstream.apiKey.trim(),
      codexApiFormat:
        explicitFormat ??
        (upstream.apiKind === 'openai' ? inferCodexWireFromBaseUrl(baseUrl) : undefined),
      codexModel: upstream.codexModel?.trim(),
    };
  }

  private assertNotSelfForwarding(upstream: AiCliGatewayUpstream): void {
    if (this.port && upstreamTargetsLocalGateway(upstream.baseUrl, this.port)) {
      throw new Error('gateway_upstream_points_to_itself');
    }
  }

  configureRoutes(routes: GatewayUpstreams): void {
    const next = {
      claude: routes.claude.map(u => ({ ...u, baseUrl: u.baseUrl.trim(), apiKey: u.apiKey.trim() })),
      codex: routes.codex.map(u => this.normalizeCodexUpstream(u)),
    };
    const keep = new Set<string>();
    for (const u of [...next.claude, ...next.codex]) {
      if (!u.baseUrl || !u.apiKey) { throw new Error('upstream_incomplete'); }
      this.assertNotSelfForwarding(u);
      keep.add(upstreamId(u));
    }
    for (const role of ['claude', 'codex'] as const) {
      if (isDeepStrictEqual(this.routes[role], next[role])) { continue; }
      this.routes[role] = next[role];
      this.sessions[role].clear();
      for (const id of this.circuit.keys()) {
        if (id.startsWith(role + ':')) { this.circuit.delete(id); }
      }
    }
    for (const id of this.limitedUntil.keys()) { if (!keep.has(id)) { this.limitedUntil.delete(id); } }
  }

  private clientForPath(urlPath: string): GatewayClient {
    const path = urlPath.split('?')[0];
    return isCodexResponsesPath(path) || path.endsWith('/completions') ? 'codex' : 'claude';
  }

  private isFailoverActiveForPath(urlPath: string): boolean {
    return this.routes[this.clientForPath(urlPath)].length > 1;
  }

  clearRecentRoutes(): void {
    this.recentRoutes.length = 0;
  }

  getStatus(): AiCliGatewayStatus {
    if (!this.server || !this.port) {
      return { running: false, error: this.lastError };
    }
    const failoverHealth = { claude: Object.create(null), codex: Object.create(null) };
    for (const role of ['claude', 'codex'] as const) {
      for (const u of this.routes[role]) {
        const state = this.circuit.get(role + ':' + upstreamId(u));
        if (state && u.providerId) { failoverHealth[role][u.providerId] = upstreamHealth(state); }
      }
    }
    return {
      running: true,
      port: this.port,
      baseUrl: buildLocalGatewayBaseUrl(this.port),
      upstreamBaseUrl: (this.routes.claude[0] ?? this.routes.codex[0])?.baseUrl,
      error: this.lastError,
      stats: this.statsTracker.snapshot(),
      failoverHealth,
      recentRoutes: this.recentRoutes.slice(),
    };
  }

  async start(routes: GatewayUpstreams): Promise<AiCliGatewayStatus> {
    if (!routes.claude.length && !routes.codex.length) { throw new Error('upstream_incomplete'); }
    this.configureRoutes(routes);
    if (this.server) {
      return this.getStatus();
    }
    this.starting ??= this.listen().finally(() => { this.starting = undefined; });
    await this.starting;
    return this.getStatus();
  }

  private async listen(): Promise<void> {
    const server = http.createServer((req, res) => { void this.handleRequest(req, res); });
    for (let port = DEFAULT_GATEWAY_PORT_START; port <= DEFAULT_GATEWAY_PORT_END; port++) {
      // A local upstream may be temporarily offline. Leave its port available for it.
      if ([...this.routes.claude, ...this.routes.codex].some(u => upstreamTargetsLocalGateway(u.baseUrl, port))) { continue; }
      try {
        server.listen(port, '127.0.0.1');
        await once(server, 'listening');
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EADDRINUSE' || code === 'EACCES') { continue; }
        throw error;
      }
      this.server = server;
      this.port = port;
      this.lastError = undefined;
      this.statsTracker.reset();
      return;
    }
    throw new Error(`No available port found from ${DEFAULT_GATEWAY_PORT_START} to ${DEFAULT_GATEWAY_PORT_END}`);
  }

  async stop(): Promise<void> {
    if (this.starting) {
      await this.starting.catch(() => undefined);
    }
    this.outboundProxyAgent?.destroy();
    this.outboundProxyAgent = undefined;
    this.directHttpAgent?.destroy();
    this.directHttpAgent = undefined;
    this.directHttpsAgent?.destroy();
    this.directHttpsAgent = undefined;
    const closing = this.server;
    this.server = null;
    this.port = null;
    this.configureRoutes({ claude: [], codex: [] });
    this.recentRoutes.length = 0;
    this.statsTracker.reset();
    if (!closing) { return; }
    await new Promise<void>((resolve) => {
      closing.close(() => resolve());
    });
  }

  private emitLog(entry: GatewayLogEntry): void {
    this.logListener?.(entry);
  }

  private usageProviderLabel(upstreamUrl: string, providerName?: string): string | undefined {
    const name = providerName?.trim();
    if (name) {
      return name;
    }
    try {
      return new URL(upstreamUrl).hostname;
    } catch {
      return undefined;
    }
  }

  private bridgeUsageCtx(
    upstream: AiCliGatewayUpstream,
    status: number,
    startTime: number,
    streaming: boolean,
    reportedCostUsd?: number
  ): UsageRecordContext {
    return {
      status,
      durationMs: Date.now() - startTime,
      streaming,
      providerName: upstream.providerName,
      reportedCostUsd,
    };
  }

  private emitRequestUsage(
    reqModel: string, upstream: string, urlPath: string, ctx?: UsageRecordContext,
    usage?: ReturnType<typeof extractTokenUsage>, requestId = ''
  ) {
    const model = usage?.model || reqModel || 'unknown';
    this.usageListener?.({
      source: 'proxy', app: this.clientForPath(urlPath), model, requestId, upstream,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      cacheReadTokens: usage?.cacheReadTokens ?? 0,
      cacheCreationTokens: usage?.cacheCreationTokens ?? 0,
      cacheCreationLongTokens: usage?.cacheCreationLongTokens,
      serverToolUseTokens: usage?.serverToolUseTokens ?? 0,
      provider: this.usageProviderLabel(upstream, ctx?.providerName),
      status: ctx?.status,
      durationMs: ctx?.durationMs,
      streaming: ctx?.streaming,
      reportedCostUsd: usage?.reportedCostUsd ?? ctx?.reportedCostUsd,
      ts: new Date().toISOString(),
    });
  }

  private emitUsageFromResponseBody(
    body: Record<string, unknown>, reqModel: string, upstream: string, urlPath: string, ctx: UsageRecordContext
  ) {
    const usage = extractTokenUsage(body);
    if (!usage) { return null; }
    this.emitRequestUsage(reqModel, upstream, urlPath, ctx, usage, extractRequestId(body));
    return usage;
  }

  private recordProxiedRequestIfNeeded(
    method: string,
    urlPath: string,
    status: number,
    reqModel: string,
    upstream: string,
    usageEmitted: boolean,
    ctx?: UsageRecordContext
  ): void {
    if (usageEmitted) {
      return;
    }
    if (!shouldRecordGatewayRequest(method, urlPath)) {
      return;
    }
    this.emitRequestUsage(reqModel, upstream, urlPath, { ...ctx, status });
  }

  private async handleRequest(clientReq: IncomingMessage, clientRes: ServerResponse): Promise<void> {
    if (!this.port) {
      this.writeJson(clientRes, 503, { error: 'gateway_not_ready' });
      return;
    }

    const method = clientReq.method ?? 'GET';
    const urlPath = normalizeGatewayRequestPath(clientReq.url ?? '/');
    const startTime = Date.now();

    // Only the liveness probe is public. Keep route and provider details private.
    if (urlPath === '/health' || urlPath.startsWith('/health?')) {
      this.writeJson(clientRes, 200, { ok: true, service: 'agentsociety-ai-cli-gateway' });
      return;
    }
    const authHeader = String(clientReq.headers.authorization ?? '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const xApiKey = String(clientReq.headers['x-api-key'] ?? '');
    if (!isValidGatewayAuthToken(bearer) && !isValidGatewayAuthToken(xApiKey)) {
      this.writeJson(clientRes, 401, { error: 'unauthorized', hint: 'gateway token required' });
      return;
    }

    if (this.statsTracker.limitReached()) {
      this.writeJson(clientRes, 429, {
        error: 'gateway_limit_reached',
        hint: 'AGENTSOCIETY_GATEWAY_MAX_REQUESTS reached for this gateway session',
      });
      return;
    }

    this.statsTracker.onRequestStart();
    let success = false;
    let route: GatewayRoute | undefined;
    try {
      if (urlPath === '/v1/usage' || urlPath === '/usage') {
        this.writeJson(clientRes, 200, { hint: 'Usage stats are available via the extension UI' });
        success = true;
        return;
      }

      if (!urlPath.startsWith('/v1') && !urlPath.startsWith('/claude/')) {
        this.writeJson(clientRes, 404, { error: 'not_found', hint: 'Use /v1/messages, /v1/responses, or /v1/models' });
        return;
      }

      const needsBodyCapture = shouldRecordGatewayRequest(method, urlPath);
      let body: Buffer;
      try {
        body = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await readGatewayBody(clientReq);
      } catch (err) {
        this.writeJson(clientRes, 413, {
          error: 'payload_too_large',
          message: this.clientSafeErrorMessage(err),
        });
        return;
      }

      const path = urlPath.split('?')[0];
      const models = method === 'GET' && path.endsWith('/models');
      const claudeHeaders = clientReq.headers['anthropic-version'] || clientReq.headers['x-api-key'];
      const role = models && !claudeHeaders && this.routes.codex.length ? 'codex' : this.clientForPath(path);
      const queue = this.routes[role];
      const primaryUpstream = queue[0];
      if (!primaryUpstream) {
        this.writeJson(clientRes, 503, { error: role + '_upstream_missing' });
        return;
      }
      if (models) {
        const catalog = role === 'codex' ? readCodexModelCatalogDocument() ?? { models: [] }
          : buildAnthropicGatewayModelsResponse(primaryUpstream);
        if (catalog) {
          this.writeJson(clientRes, 200, catalog);
          success = true;
          return;
        }
      }

      const failover = queue.length > 1;
      const request = needsBodyCapture ? parseRequest(body) : undefined;
      const model = extractModelFromRequest(request);
      if (needsBodyCapture) {
        route = { app: role, time: startTime, elapsedMs: 0, attempts: [] };
      }
      const session = failover && route ? sessionKey(clientReq.headers, urlPath, model) : undefined;
      const primaryId = upstreamId(primaryUpstream);
      const candidates = failover
        ? buildFailoverUpstreamOrder(queue, this.sessions[role].get(session) ?? primaryId)
        : [primaryUpstream];
      let attempts = 0;
      let earliestRetry = Infinity;
      let last: ProxyAttemptResult | undefined;
      let attempted = primaryUpstream;
      for (const upstream of candidates) {
        if (queue !== this.routes[role] || attempts >= FAILOVER_MAX_ATTEMPTS || clientRes.destroyed) { break; }
        const id = upstream === primaryUpstream ? primaryId : upstreamId(upstream);
        const until = this.limitedUntil.get(id);
        if (until && until > Date.now()) {
          clientRes.setHeader('retry-after', String(Math.ceil((until - Date.now()) / 1000)));
          this.writeJson(clientRes, 429, { error: 'rate_limit_exceeded', message: 'Wait for the upstream rate limit to reset.' });
          return;
        }
        const circuitId = role + ':' + id;
        const state = failover ? this.circuit.get(circuitId) : undefined;
        if (isCircuitOpen(state)) {
          if (state && state.openUntil > Date.now()) { earliestRetry = Math.min(earliestRetry, state.openUntil); }
          continue;
        }
        if (state && isHalfOpen(state)) { state.halfOpen = true; }
        const since = Date.now();
        const wire = routeWire(method, urlPath, upstream);
        attempts++;
        attempted = upstream;
        try {
          // Adapters get the original payload, never a previous provider's mapped request.
          const input = attempts === 1 || !needsBodyCapture ? request : parseRequest(body);
          if (wire === 'chat' && isAnthropicMessagesPath(urlPath)) {
            last = await this.proxyAnthropicMessagesViaOpenAiChat(clientReq, clientRes, method, urlPath, startTime, input, upstream);
          } else if (wire === 'chat') {
            last = await this.proxyCodexResponsesViaChat(clientReq, clientRes, method, urlPath, startTime, input, upstream);
          } else if (wire === 'messages' && isCodexResponsesPath(urlPath)) {
            last = await this.proxyCodexResponsesViaAnthropic(clientReq, clientRes, method, urlPath, startTime, input, upstream);
          } else {
            const target = resolveUpstreamTargetUrl(upstream.baseUrl, urlPath);
            // The CLI knows the primary model only. A native Responses backup
            // may require its own deployment name, including on a sticky retry.
            const remap = wire === 'responses' && id !== primaryId && upstream.codexModel && model;
            const payload = remap ? { ...input, model: upstream.codexModel } : input;
            last = await this.proxyBuffered(upstream, clientReq, clientRes, method, new URL(target), target,
              urlPath, startTime, needsBodyCapture, remap ? Buffer.from(JSON.stringify(payload)) : body, payload);
          }
        } catch (error) {
          last = { ok: false, status: 502, canRetry: !clientRes.headersSent, detail: this.clientSafeErrorMessage(error) };
        }
        const cancelled = last.status === 499 || (clientRes.destroyed && !clientRes.writableEnded);
        if (queue === this.routes[role] && !cancelled && failover && !last.ok && shouldFailoverHttpStatus(last.status)) {
          recordUpstreamFailure(this.circuit, circuitId, Date.now(), last.retryAfterMs);
          const until = this.circuit.get(circuitId)?.openUntil;
          if (until) { earliestRetry = Math.min(earliestRetry, until); }
        } else if (state && this.circuit.get(circuitId) === state) {
          state.halfOpen = false;
        }
        route?.attempts.push({
          provider: this.usageProviderLabel(upstream.baseUrl, upstream.providerName) ?? '—',
          wire, status: last.status || 502, ms: Date.now() - since, retryAfterMs: last.retryAfterMs,
        });
        if (last.ok) {
          if (queue === this.routes[role]) {
            recordUpstreamSuccess(this.circuit, circuitId);
            if (failover) { this.sessions[role].remember(session, id, primaryId); }
          }
          this.lastError = undefined;
          success = true;
          return;
        }
        if (cancelled) { return; }
        if (clientRes.headersSent) {
          if (route && !last.usageRecorded) {
            this.emitRequestUsage(model, attempted.baseUrl, urlPath,
              this.bridgeUsageCtx(attempted, last.status || 502, startTime, false, last.reportedCostUsd));
          }
          return;
        }
        if (!failover || !last.canRetry || !shouldFailoverHttpStatus(last.status)) { break; }
        // A relay can charge an attempt even when a later provider recovers.
        // Only record intermediate attempts when the upstream confirms a charge.
        if (route && last.reportedCostUsd !== undefined && !last.usageRecorded) {
          this.emitRequestUsage(model, attempted.baseUrl, urlPath,
            this.bridgeUsageCtx(attempted, last.status, since, false, last.reportedCostUsd));
          last.usageRecorded = true;
        }
      }
      if (!clientRes.headersSent && !clientRes.destroyed) {
        const status = last ? last.status || 502 : 503;
        const retry = Number.isFinite(earliestRetry) ? earliestRetry - Date.now() : last?.retryAfterMs;
        if (retry && retry > 0) { clientRes.setHeader('retry-after', String(Math.ceil(retry / 1000))); }
        if (route && last && !last.usageRecorded) {
          this.emitRequestUsage(model, attempted.baseUrl, urlPath,
            this.bridgeUsageCtx(attempted, status, startTime, false, last.reportedCostUsd));
        }
        this.writeJson(clientRes, status, {
          error: status === 429 ? 'rate_limit_exceeded' : failover ? 'failover_exhausted' : 'upstream_error',
          message: last?.detail || (attempts ? 'No upstream completed the request' : 'All routes are cooling down'),
        });
      }
    } finally {
      if (route) {
        route.elapsedMs = Date.now() - route.time;
        this.recentRoutes.unshift(route);
        this.recentRoutes.length = Math.min(50, this.recentRoutes.length);
      }
      this.statsTracker.onRequestEnd(success);
    }
  }

  private tryBuildRectifiedBody(
    clientReq: IncomingMessage,
    forwardedBody: Buffer,
    status: number,
    errBody: Buffer
  ): Buffer | null {
    if (!this.rectifier.enabled || (status !== 400 && status !== 422)) {
      return null;
    }
    let original: Record<string, unknown>;
    try {
      original = JSON.parse(forwardedBody.toString('utf-8')) as Record<string, unknown>;
    } catch {
      return null;
    }
    const kind = classifyRectifierRetry(
      status,
      errBody.toString('utf-8'),
      this.rectifier,
      original
    );
    if (!kind) {
      return null;
    }
    const tried = this.rectifierKindsFor(clientReq);
    if (tried.has(kind)) {
      return null;
    }
    const fixed = applyRectifierRetryFix(original, kind);
    if (!rectifierFixChanged(original, fixed)) {
      return null;
    }
    tried.add(kind);
    return Buffer.from(JSON.stringify(fixed), 'utf-8');
  }

  private receiveUpstream(
    upstream: AiCliGatewayUpstream, path: string, resolve: (result: ProxyAttemptResult) => void, accept: (res: UpstreamResponse) => void
  ) {
    return (res: IncomingMessage) => {
      const delay = retryAfterMs(res.headers['retry-after']);
      const noteLimit = () => {
        if (delay) { this.limitedUntil.set(upstreamId(upstream), Date.now() + delay); }
      };
      if (res.statusCode === 429) { noteLimit(); }
      const reject = (status: number) => {
        if (status === 429) { noteLimit(); }
        resolve({ ok: false, status, canRetry: shouldFailoverHttpStatus(status), retryAfterMs: delay,
          reportedCostUsd: reportedCostFromHeaders(res.headers) });
      };
      if (this.isFailoverActiveForPath(path)) { inspectStreamStart(res, accept, reject); }
      else { accept(res); }
    };
  }

  private readUpstreamBody(
    res: UpstreamResponse, resolve: (result: ProxyAttemptResult) => void, accept: (body: Buffer) => void
  ): void {
    void readGatewayBody(res).then(accept).catch(() => {
      const status = res.statusCode && res.statusCode >= 300 ? res.statusCode : 502;
      resolve({ ok: false, status, canRetry: shouldFailoverHttpStatus(status),
        reportedCostUsd: reportedCostFromHeaders(res.headers), retryAfterMs: retryAfterMs(res.headers['retry-after']) });
    });
  }

  private endFailedBridge(
    res: ServerResponse, upstream: AiCliGatewayUpstream, path: string, targetUrl: string,
    model: string, start: number, tracked: ReturnType<typeof trackStreamUsage>, reportedCostUsd?: number
  ): ProxyAttemptResult {
    const status = tracked.failure ?? 502;
    const error = { type: 'upstream_error', message: 'The upstream stream ended with an error.' };
    const event = isAnthropicMessagesPath(path) ? { type: 'error', error }
      : { type: 'error', code: error.type, message: error.message, param: null };
    res.end('event: error\ndata: ' + JSON.stringify(event) + '\n\n');
    this.emitRequestUsage(model, targetUrl, path, this.bridgeUsageCtx(upstream, status, start, true, reportedCostUsd),
      tracked.usage, tracked.requestId);
    return { ok: false, status, canRetry: false, usageRecorded: true };
  }

  private async proxyBuffered(
    upstream: AiCliGatewayUpstream,
    clientReq: IncomingMessage,
    clientRes: ServerResponse,
    method: string,
    parsed: URL,
    targetUrl: string,
    urlPath: string,
    startTime: number,
    captureUsage: boolean,
    body: Buffer,
    input: Record<string, unknown> | undefined
  ): Promise<ProxyAttemptResult> {
    const headers = filterForwardHeaders(clientReq.headers, parsed.host);
    headers['accept-encoding'] = 'identity';
    applyUpstreamAuth(headers, upstream.apiKey, upstream.baseUrl, upstream.authHeaderMode);
    const mappedRequest = applyAnthropicRequestMapping(
      upstream,
      urlPath,
      body,
      input,
      this.rectifier,
      this.optimizer
    );
    const forwardedBody = mappedRequest.body;
    if (forwardedBody.length > 0) {
      headers['content-length'] = String(forwardedBody.length);
    }

    const reqModel = mappedRequest.model || extractModelFromRequest(input);
    const transport = parsed.protocol === 'https:' ? https : http;

    return new Promise<ProxyAttemptResult>((resolve) => {
      const proxyReq = transport.request(parsed, { method, headers, agent: this.outboundAgent(parsed.protocol) }, this.receiveUpstream(upstream, urlPath, resolve, (proxyRes) => {
        const status = proxyRes.statusCode ?? 502;
        const reportedCostUsd = reportedCostFromHeaders(proxyRes.headers);
        const respHeaders = filterProxyResponseHeaders(proxyRes.headers);
        const canRetry = this.isFailoverActiveForPath(urlPath) && shouldFailoverHttpStatus(status) && !clientRes.headersSent;

        if (canRetry) {
          proxyRes.resume();
          resolve({ ok: false, status, canRetry: true, reportedCostUsd, retryAfterMs: retryAfterMs(proxyRes.headers['retry-after']) });
          return;
        }

        if (
          !clientRes.headersSent &&
          (status === 400 || status === 422) &&
          isAnthropicMessagesPath(urlPath)
        ) {
          this.readUpstreamBody(proxyRes, resolve, errBody => {
            const fixed = this.tryBuildRectifiedBody(clientReq, forwardedBody, status, errBody);
            if (!fixed) {
              delete respHeaders['transfer-encoding'];
              respHeaders['content-length'] = String(errBody.length);
              clientRes.writeHead(status, respHeaders);
              clientRes.end(errBody);
              resolve({ ok: false, status, canRetry: false, reportedCostUsd, detail: summarizeUpstreamErrorBody(errBody, status) });
              return;
            }
            void this.proxyBuffered(
              upstream,
              clientReq,
              clientRes,
              method,
              parsed,
              targetUrl,
              urlPath,
              startTime,
              captureUsage,
              fixed,
              parseRequest(fixed)
            ).then(resolve);
          });
          return;
        }

        const isSse = /text\/event-stream/i.test(String(respHeaders['content-type']));

        if (isSse || !captureUsage) {
          const captured = captureUsage ? trackStreamUsage(proxyRes) : undefined;
          const httpStatus = status;
          clientRes.writeHead(status, respHeaders);
          proxyRes.pipe(clientRes);
          proxyRes.on('end', () => {
            const status = captured?.failure ?? httpStatus;
            const ms = Date.now() - startTime;
            const usageCtx: UsageRecordContext = {
              status,
              durationMs: ms,
              streaming: true,
              providerName: upstream.providerName,
              reportedCostUsd,
            };
            this.emitLog({
              ts: new Date().toISOString(),
              method,
              path: urlPath,
              upstream: targetUrl,
              status,
              ms,
              model: reqModel || undefined,
            });
            if (captured) {
              this.emitRequestUsage(reqModel, targetUrl, urlPath, usageCtx, captured.usage, captured.requestId);
            } else {
              this.recordProxiedRequestIfNeeded(
                method,
                urlPath,
                status,
                reqModel,
                targetUrl,
                false,
                usageCtx
              );
            }
            resolve({ ok: status >= 200 && status < 300, status, canRetry: false, usageRecorded: true });
          });
          proxyRes.on('error', () => {
            clientRes.end();
            resolve({ ok: false, status: 502, canRetry: false, reportedCostUsd });
          });
          return;
        }

        // Chunked JSON is still JSON. Bound the side copy, never the actual response.
        const chunks: Buffer[] = [];
        let capturedBytes = 0;
        clientRes.writeHead(status, respHeaders);
        proxyRes.on('data', (chunk: Buffer) => {
          capturedBytes += chunk.length;
          if (capturedBytes <= 8 * 1024 * 1024) { chunks.push(chunk); }
          else { chunks.length = 0; }
        });
        proxyRes.pipe(clientRes);
        proxyRes.on('end', () => {
          const respBody = Buffer.concat(chunks);
          const ms = Date.now() - startTime;
          const usageCtx: UsageRecordContext = {
            status,
            durationMs: ms,
            streaming: false,
            providerName: upstream.providerName,
            reportedCostUsd,
          };
          let usageInfo: { model: string; inputTokens: number; outputTokens: number } | null = null;
          let usageEmitted = false;
          if (captureUsage && respBody.length > 0) {
            try {
              const parsedBody = JSON.parse(respBody.toString('utf-8')) as Record<string, unknown>;
              usageInfo = this.emitUsageFromResponseBody(parsedBody, reqModel, targetUrl, urlPath, usageCtx);
              usageEmitted = Boolean(usageInfo);
            } catch {
              /* ignore */
            }
          }
          if (!usageEmitted) {
            this.recordProxiedRequestIfNeeded(
              method,
              urlPath,
              status,
              reqModel,
              targetUrl,
              usageEmitted,
              usageCtx
            );
          }
          this.emitLog({
            ts: new Date().toISOString(),
            method,
            path: urlPath,
            upstream: targetUrl,
            status,
            ms,
            model: usageInfo?.model || reqModel || undefined,
            inputTokens: usageInfo?.inputTokens,
            outputTokens: usageInfo?.outputTokens,
          });
          resolve({ ok: status >= 200 && status < 300, status, canRetry: false, usageRecorded: true });
        });
        proxyRes.on('error', () => {
          clientRes.end();
          resolve({ ok: false, status: 502, canRetry: false, reportedCostUsd });
        });
      }));
      this.bindProxyRequestLifecycle(proxyReq, clientReq, clientRes);
      proxyReq.on('error', (err) => {
        const result = this.proxyRequestErrorResult(err, clientReq, clientRes);
        if (clientRes.headersSent && !clientRes.writableEnded) {
          clientRes.end();
        }
        resolve(result);
      });
      if (forwardedBody.length > 0) {
        proxyReq.write(forwardedBody);
      }
      proxyReq.end();
    });
  }

  /**
   * Proxy an OpenAI Responses request through an OpenAI Chat-compatible upstream.
   *
   * Translates the Responses-format request to OpenAI Chat Completions,
   * forwards it, and translates the SSE stream back to Responses format.
   *
   * This is used when the active Codex provider has `codexApiFormat='openai_chat'`
   * (all third-party OpenAI-compatible providers).
   *
   * @see CodexChatStreamTranslator for SSE stream translation
   * @see translateResponsesRequestToChat for request translation
   */
  private async proxyCodexResponsesViaChat(
    clientReq: IncomingMessage,
    clientRes: ServerResponse,
    method: string,
    urlPath: string,
    startTime: number,
    responsesRequest: Record<string, unknown> | undefined,
    upstream: AiCliGatewayUpstream,
    overrideChatRequest?: Record<string, unknown>
  ): Promise<ProxyAttemptResult> {

    if (!responsesRequest) {
      this.writeJson(clientRes, 400, { error: 'invalid_json' });
      return { ok: false, status: 400, canRetry: false };
    }

    const chatModel = upstream.codexModel?.trim() || extractModelFromRequest(responsesRequest);
    let chatRequest: Record<string, unknown>;
    if (overrideChatRequest) {
      chatRequest = overrideChatRequest;
    } else {
      const preflightResponses = applyPreflightRectifiers(responsesRequest, this.rectifier, chatModel);
      chatRequest = translateResponsesRequestToChat(
        preflightResponses,
        chatModel,
        upstream.baseUrl
      );
      chatRequest = applyPreflightRectifiers(chatRequest, this.rectifier, chatModel);
    }
    const targetUrl = resolveUpstreamTargetUrl(upstream.baseUrl, '/v1/chat/completions');
    const parsed = new URL(targetUrl);
    const isStreaming = chatRequest.stream !== false;
    const headers = filterForwardHeaders(clientReq.headers, parsed.host);
    headers['accept-encoding'] = 'identity';
    applyUpstreamAuth(headers, upstream.apiKey, upstream.baseUrl, upstream.authHeaderMode);
    const chatBody = Buffer.from(JSON.stringify(chatRequest), 'utf-8');
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(chatBody.length);
    if (isStreaming) {
      headers.accept = 'text/event-stream';
    }

    const transport = parsed.protocol === 'https:' ? https : http;

    return new Promise<ProxyAttemptResult>((resolve) => {
      const proxyReq = transport.request(parsed, { method, headers, agent: this.outboundAgent(parsed.protocol) }, this.receiveUpstream(upstream, urlPath, resolve, (proxyRes) => {
        const status = proxyRes.statusCode ?? 502;
        const reportedCostUsd = reportedCostFromHeaders(proxyRes.headers);
        if (status < 200 || status >= 300) {
          const canRetry = this.isFailoverActiveForPath(urlPath) && shouldFailoverHttpStatus(status) && !clientRes.headersSent;
          if (!canRetry && proxyRes.headers['retry-after']) {
            clientRes.setHeader('retry-after', proxyRes.headers['retry-after']);
          }
          this.readUpstreamBody(proxyRes, resolve, respBody => {
            if (canRetry) {
              resolve({ ok: false, status, canRetry: true, reportedCostUsd, retryAfterMs: retryAfterMs(proxyRes.headers['retry-after']), detail: summarizeUpstreamErrorBody(respBody, status) });
              return;
            }
            const fixed = this.tryBuildRectifiedBody(clientReq, chatBody, status, respBody);
            if (fixed && !clientRes.headersSent) {
              void this.proxyCodexResponsesViaChat(
                clientReq,
                clientRes,
                method,
                urlPath,
                startTime,
                responsesRequest,
                upstream,
                JSON.parse(fixed.toString('utf-8')) as Record<string, unknown>
              ).then(resolve);
              return;
            }
            const detail = summarizeUpstreamErrorBody(respBody, status);
            this.lastError = detail;
            clientRes.writeHead(status, {
              'content-type': proxyRes.headers['content-type'] ?? 'application/json',
              'content-length': String(respBody.length),
            });
            clientRes.end(respBody);
            this.emitLog({
              ts: new Date().toISOString(),
              method,
              path: urlPath,
              upstream: targetUrl,
              status,
              ms: Date.now() - startTime,
              model: chatModel,
            });
            resolve({ ok: false, status, canRetry: false, detail, reportedCostUsd });
          });
          return;
        }

        if (isStreaming) {
          const translator = new CodexChatStreamTranslator(responsesRequest);
          clientRes.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          });
          for (const event of translator.initialEvents()) {
            clientRes.write(formatResponsesSseEvent(event));
          }
          const tracked = trackStreamUsage(proxyRes, chunk => {
            for (const event of translator.consumeChatChunk(chunk)) {
              clientRes.write(formatResponsesSseEvent(event));
            }
          });
          proxyRes.on('end', () => {
            if (tracked.failure) {
              resolve(this.endFailedBridge(clientRes, upstream, urlPath, targetUrl, chatModel,
                startTime, tracked, reportedCostUsd));
              return;
            }
            const completion = translator.completionEvent();
            clientRes.write(formatResponsesSseEvent(completion));
            clientRes.end();
            const usageCtx = this.bridgeUsageCtx(upstream, 200, startTime, true, reportedCostUsd);
            const usageInfo = tracked.usage;
            this.emitRequestUsage(chatModel, targetUrl, urlPath, usageCtx, usageInfo, tracked.requestId);
            this.emitLog({
              ts: new Date().toISOString(),
              method,
              path: urlPath,
              upstream: targetUrl,
              status: 200,
              ms: Date.now() - startTime,
              model: usageInfo?.model || chatModel,
              inputTokens: usageInfo?.inputTokens,
              outputTokens: usageInfo?.outputTokens,
            });
            resolve({ ok: true, status: 200, canRetry: false });
          });
          proxyRes.on('error', () => {
            clientRes.end();
            resolve({ ok: false, status: 502, canRetry: false, reportedCostUsd });
          });
          return;
        }

        this.readUpstreamBody(proxyRes, resolve, respBody => {
          let chatJson: Record<string, unknown>;
          try {
            chatJson = JSON.parse(respBody.toString('utf-8')) as Record<string, unknown>;
          } catch {
            const detail = summarizeUpstreamErrorBody(respBody, 502);
            this.lastError = detail;
            clientRes.writeHead(502, { 'content-type': 'application/json' });
            clientRes.end(JSON.stringify({ error: 'upstream_invalid_json', message: detail }));
            resolve({ ok: false, status: 502, canRetry: false, detail, reportedCostUsd });
            return;
          }
          const translated = translateChatCompletionToResponses(chatJson, responsesRequest);
          const out = JSON.stringify(translated);
          clientRes.writeHead(200, {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(out),
          });
          clientRes.end(out);
          const usageCtx = this.bridgeUsageCtx(upstream, 200, startTime, false, reportedCostUsd);
          const usageInfo = this.emitUsageFromResponseBody(chatJson, chatModel, targetUrl, urlPath, usageCtx);
          if (!usageInfo) {
            this.emitRequestUsage(chatModel, targetUrl, urlPath, usageCtx);
          }
          this.emitLog({
            ts: new Date().toISOString(),
            method,
            path: urlPath,
            upstream: targetUrl,
            status: 200,
            ms: Date.now() - startTime,
            model: usageInfo?.model || chatModel,
            inputTokens: usageInfo?.inputTokens,
            outputTokens: usageInfo?.outputTokens,
          });
          resolve({ ok: true, status: 200, canRetry: false });
        });
      }));
      this.bindProxyRequestLifecycle(proxyReq, clientReq, clientRes);
      proxyReq.on('error', (err) => {
        const result = this.proxyRequestErrorResult(err, clientReq, clientRes);
        if (clientRes.headersSent && !clientRes.writableEnded) {
          clientRes.end();
        }
        resolve(result);
      });
      proxyReq.write(chatBody);
      proxyReq.end();
    });
  }

  /**
   * Proxy an Anthropic Messages request through an OpenAI Chat-compatible upstream.
   *
   * Translates the Anthropic-format request body to OpenAI Chat Completions,
   * forwards it to the upstream, and translates the SSE stream back to
   * Anthropic Messages format.
   *
   * This is used when the active Claude provider has `apiKind='openai'`.
   *
   * @see OpenAiChatToAnthropicStreamTranslator for SSE stream translation
   * @see translateAnthropicMessagesToOpenAiChat for request translation
   */
  private async proxyAnthropicMessagesViaOpenAiChat(
    clientReq: IncomingMessage,
    clientRes: ServerResponse,
    method: string,
    urlPath: string,
    startTime: number,
    anthropicRequest: Record<string, unknown> | undefined,
    upstream: AiCliGatewayUpstream
  ): Promise<ProxyAttemptResult> {
    if (!anthropicRequest) {
      this.writeJson(clientRes, 400, { error: 'invalid_json' });
      return { ok: false, status: 400, canRetry: false };
    }

    const mapped = applyAnthropicModelMapping(anthropicRequest, upstream);
    const chatModel = String(mapped.body.model ?? mapped.mappedModel ?? mapped.originalModel ?? upstream.model ?? 'gpt-4o');
    let anthropicBody = applyPreflightRectifiers(mapped.body, this.rectifier, chatModel);
    anthropicBody = applyBedrockRequestOptimizer(anthropicBody, this.optimizer, upstream.baseUrl);
    const chatRequest = translateAnthropicMessagesToOpenAiChat(anthropicBody, chatModel);
    const targetUrl = resolveUpstreamTargetUrl(upstream.baseUrl, '/v1/chat/completions');
    const parsed = new URL(targetUrl);
    const isStreaming = chatRequest.stream !== false;
    const headers = filterForwardHeaders(clientReq.headers, parsed.host);
    headers['accept-encoding'] = 'identity';
    applyUpstreamAuth(headers, upstream.apiKey, upstream.baseUrl, upstream.authHeaderMode);
    const chatBody = Buffer.from(JSON.stringify(chatRequest), 'utf-8');
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(chatBody.length);
    if (isStreaming) {
      headers.accept = 'text/event-stream';
    }

    const transport = parsed.protocol === 'https:' ? https : http;

    return new Promise<ProxyAttemptResult>((resolve) => {
      const proxyReq = transport.request(parsed, { method, headers, agent: this.outboundAgent(parsed.protocol) }, this.receiveUpstream(upstream, urlPath, resolve, (proxyRes) => {
        const status = proxyRes.statusCode ?? 502;
        const reportedCostUsd = reportedCostFromHeaders(proxyRes.headers);
        if (status < 200 || status >= 300) {
          const canRetry = this.isFailoverActiveForPath(urlPath) && shouldFailoverHttpStatus(status) && !clientRes.headersSent;
          if (!canRetry && proxyRes.headers['retry-after']) {
            clientRes.setHeader('retry-after', proxyRes.headers['retry-after']);
          }
          this.readUpstreamBody(proxyRes, resolve, respBody => {
            if (canRetry) {
              resolve({ ok: false, status, canRetry: true, reportedCostUsd, retryAfterMs: retryAfterMs(proxyRes.headers['retry-after']) });
              return;
            }
            const fixed = this.tryBuildRectifiedBody(clientReq, Buffer.from(JSON.stringify(anthropicBody), 'utf-8'), status, respBody);
            if (fixed && !clientRes.headersSent) {
              void this.proxyAnthropicMessagesViaOpenAiChat(
                clientReq,
                clientRes,
                method,
                urlPath,
                startTime,
                parseRequest(fixed),
                upstream
              ).then(resolve);
              return;
            }
            const detail = summarizeUpstreamErrorBody(respBody, status);
            this.lastError = detail;
            this.writeJson(clientRes, status, { error: 'upstream_error', message: detail });
            resolve({ ok: false, status, canRetry: false, detail, reportedCostUsd });
          });
          return;
        }

        if (isStreaming) {
          clientRes.writeHead(status, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          });
          const translator = new OpenAiChatToAnthropicStreamTranslator(chatModel);
          const tracked = trackStreamUsage(proxyRes, chunk => {
            for (const event of translator.acceptChunk(chunk)) {
              clientRes.write(event);
            }
          });
          proxyRes.on('end', () => {
            if (tracked.failure) {
              resolve(this.endFailedBridge(clientRes, upstream, urlPath, targetUrl, chatModel,
                startTime, tracked, reportedCostUsd));
              return;
            }
            const usageInfo = tracked.usage;
            if (!clientRes.writableEnded) {
              clientRes.end();
            }
            const usageCtx = this.bridgeUsageCtx(upstream, status, startTime, true, reportedCostUsd);
            this.emitRequestUsage(chatModel, targetUrl, urlPath, usageCtx, usageInfo, tracked.requestId);
            const ms = Date.now() - startTime;
            this.emitLog({
              ts: new Date().toISOString(),
              method,
              path: urlPath,
              upstream: targetUrl,
              status,
              ms,
              model: usageInfo?.model || chatModel,
              inputTokens: usageInfo?.inputTokens,
              outputTokens: usageInfo?.outputTokens,
            });
            resolve({ ok: true, status, canRetry: false });
          });
          proxyRes.on('error', () => {
            clientRes.end();
            resolve({ ok: false, status: 502, canRetry: false, reportedCostUsd });
          });
          return;
        }

        this.readUpstreamBody(proxyRes, resolve, rawBody => {
          try {
            const parsedBody = JSON.parse(rawBody.toString('utf-8')) as Record<string, unknown>;
            const translated = translateOpenAiChatToAnthropicMessage(parsedBody, chatModel);
            const usageCtx = this.bridgeUsageCtx(upstream, status, startTime, false, reportedCostUsd);
            const usageInfo = this.emitUsageFromResponseBody(parsedBody, chatModel, targetUrl, urlPath, usageCtx);
            if (!usageInfo) {
              this.emitRequestUsage(chatModel, targetUrl, urlPath, usageCtx);
            }
            const responseBody = Buffer.from(JSON.stringify(translated), 'utf-8');
            clientRes.writeHead(status, {
              'content-type': 'application/json',
              'content-length': String(responseBody.length),
            });
            clientRes.end(responseBody);
            const ms = Date.now() - startTime;
            this.emitLog({
              ts: new Date().toISOString(),
              method,
              path: urlPath,
              upstream: targetUrl,
              status,
              ms,
              model: usageInfo?.model || chatModel,
              inputTokens: usageInfo?.inputTokens,
              outputTokens: usageInfo?.outputTokens,
            });
            resolve({ ok: true, status, canRetry: false });
          } catch (error) {
            const message = this.clientSafeErrorMessage(error);
            this.lastError = message;
            this.writeJson(clientRes, 502, { error: 'translation_failed', message });
            resolve({ ok: false, status: 502, canRetry: false, detail: message, reportedCostUsd });
          }
        });
      }));
      this.bindProxyRequestLifecycle(proxyReq, clientReq, clientRes);
      proxyReq.on('error', (err) => {
        const result = this.proxyRequestErrorResult(err, clientReq, clientRes);
        if (clientRes.headersSent && !clientRes.writableEnded) {
          clientRes.end();
        }
        resolve(result);
      });
      proxyReq.write(chatBody);
      proxyReq.end();
    });
  }

  /**
   * Proxy an OpenAI Responses request through an Anthropic Messages-compatible upstream.
   *
   * This lets a Claude/Anthropic-compatible provider serve Codex through the
   * same local gateway. It mirrors the OpenAI Chat bridge: convert request
   * shape, forward upstream, then convert the response back to Responses.
   */
  private async proxyCodexResponsesViaAnthropic(
    clientReq: IncomingMessage,
    clientRes: ServerResponse,
    method: string,
    urlPath: string,
    startTime: number,
    responsesRequest: Record<string, unknown> | undefined,
    upstream: AiCliGatewayUpstream,
    overrideAnthropicRequest?: Record<string, unknown>
  ): Promise<ProxyAttemptResult> {
    if (!responsesRequest) {
      this.writeJson(clientRes, 400, { error: 'invalid_json' });
      return { ok: false, status: 400, canRetry: false };
    }

    const requestedModel = typeof responsesRequest.model === 'string' ? responsesRequest.model : '';
    const mappedModel = applyAnthropicModelMapping(
      { model: requestedModel || upstream.model || 'claude-sonnet-4' },
      upstream
    );
    const anthropicModel = String(
      mappedModel.mappedModel ?? mappedModel.originalModel ?? upstream.model ?? requestedModel ?? 'claude-sonnet-4'
    );
    let anthropicRequest: Record<string, unknown>;
    if (overrideAnthropicRequest) {
      anthropicRequest = overrideAnthropicRequest;
    } else {
      anthropicRequest = translateResponsesRequestToAnthropicMessages(responsesRequest, anthropicModel);
      anthropicRequest = applyPreflightRectifiers(anthropicRequest, this.rectifier, anthropicModel);
      anthropicRequest = applyBedrockRequestOptimizer(anthropicRequest, this.optimizer, upstream.baseUrl);
    }
    const targetUrl = resolveUpstreamTargetUrl(upstream.baseUrl, '/v1/messages');
    const parsed = new URL(targetUrl);
    const isStreaming = anthropicRequest.stream !== false;
    const headers = filterForwardHeaders(clientReq.headers, parsed.host);
    headers['accept-encoding'] = 'identity';
    applyUpstreamAuth(headers, upstream.apiKey, upstream.baseUrl, upstream.authHeaderMode);
    const anthropicBody = Buffer.from(JSON.stringify(anthropicRequest), 'utf-8');
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(anthropicBody.length);
    headers['anthropic-version'] = headers['anthropic-version'] || '2023-06-01';
    if (isStreaming) {
      headers.accept = 'text/event-stream';
    }

    const transport = parsed.protocol === 'https:' ? https : http;

    return new Promise<ProxyAttemptResult>((resolve) => {
      const proxyReq = transport.request(parsed, { method, headers, agent: this.outboundAgent(parsed.protocol) }, this.receiveUpstream(upstream, urlPath, resolve, (proxyRes) => {
        const status = proxyRes.statusCode ?? 502;
        const reportedCostUsd = reportedCostFromHeaders(proxyRes.headers);
        if (status < 200 || status >= 300) {
          const canRetry = this.isFailoverActiveForPath(urlPath) && shouldFailoverHttpStatus(status) && !clientRes.headersSent;
          if (!canRetry && proxyRes.headers['retry-after']) {
            clientRes.setHeader('retry-after', proxyRes.headers['retry-after']);
          }
          this.readUpstreamBody(proxyRes, resolve, respBody => {
            if (canRetry) {
              resolve({ ok: false, status, canRetry: true, reportedCostUsd, retryAfterMs: retryAfterMs(proxyRes.headers['retry-after']) });
              return;
            }
            const fixed = this.tryBuildRectifiedBody(clientReq, anthropicBody, status, respBody);
            if (fixed && !clientRes.headersSent) {
              void this.proxyCodexResponsesViaAnthropic(
                clientReq,
                clientRes,
                method,
                urlPath,
                startTime,
                responsesRequest,
                upstream,
                JSON.parse(fixed.toString('utf-8')) as Record<string, unknown>
              ).then(resolve);
              return;
            }
            const detail = summarizeUpstreamErrorBody(respBody, status);
            this.lastError = detail;
            clientRes.writeHead(status, {
              'content-type': proxyRes.headers['content-type'] ?? 'application/json',
              'content-length': String(respBody.length),
            });
            clientRes.end(respBody);
            this.emitLog({
              ts: new Date().toISOString(),
              method,
              path: urlPath,
              upstream: targetUrl,
              status,
              ms: Date.now() - startTime,
              model: anthropicModel,
            });
            resolve({ ok: false, status, canRetry: false, detail, reportedCostUsd });
          });
          return;
        }

        if (isStreaming) {
          const translator = new AnthropicMessagesToResponsesStreamTranslator(responsesRequest);
          clientRes.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          });
          for (const event of translator.initialEvents()) {
            clientRes.write(formatAnthropicResponsesSseEvent(event));
          }
          const tracked = trackStreamUsage(proxyRes, (chunk, name) => {
            for (const event of translator.consumeAnthropicEvent(name, chunk)) {
              clientRes.write(formatAnthropicResponsesSseEvent(event));
            }
          });
          proxyRes.on('end', () => {
            if (tracked.failure) {
              resolve(this.endFailedBridge(clientRes, upstream, urlPath, targetUrl, anthropicModel,
                startTime, tracked, reportedCostUsd));
              return;
            }
            const completion = translator.completionEvent();
            clientRes.write(formatAnthropicResponsesSseEvent(completion));
            clientRes.end();
            const usageCtx = this.bridgeUsageCtx(upstream, 200, startTime, true, reportedCostUsd);
            const usageInfo = tracked.usage;
            this.emitRequestUsage(anthropicModel, targetUrl, urlPath, usageCtx, usageInfo, tracked.requestId);
            this.emitLog({
              ts: new Date().toISOString(),
              method,
              path: urlPath,
              upstream: targetUrl,
              status: 200,
              ms: Date.now() - startTime,
              model: usageInfo?.model || anthropicModel,
              inputTokens: usageInfo?.inputTokens,
              outputTokens: usageInfo?.outputTokens,
            });
            resolve({ ok: true, status: 200, canRetry: false });
          });
          proxyRes.on('error', () => {
            clientRes.end();
            resolve({ ok: false, status: 502, canRetry: false, reportedCostUsd });
          });
          return;
        }

        this.readUpstreamBody(proxyRes, resolve, rawBody => {
          try {
            const parsedBody = JSON.parse(rawBody.toString('utf-8')) as Record<string, unknown>;
            const translated = translateAnthropicMessageToResponses(parsedBody, responsesRequest);
            const out = JSON.stringify(translated);
            clientRes.writeHead(200, {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(out),
            });
            clientRes.end(out);
            const usageCtx = this.bridgeUsageCtx(upstream, 200, startTime, false, reportedCostUsd);
            const usageInfo = this.emitUsageFromResponseBody(parsedBody, anthropicModel, targetUrl, urlPath, usageCtx);
            if (!usageInfo) {
              this.emitRequestUsage(anthropicModel, targetUrl, urlPath, usageCtx);
            }
            this.emitLog({
              ts: new Date().toISOString(),
              method,
              path: urlPath,
              upstream: targetUrl,
              status: 200,
              ms: Date.now() - startTime,
              model: usageInfo?.model || anthropicModel,
              inputTokens: usageInfo?.inputTokens,
              outputTokens: usageInfo?.outputTokens,
            });
            resolve({ ok: true, status: 200, canRetry: false });
          } catch (error) {
            const message = this.clientSafeErrorMessage(error);
            this.lastError = message;
            this.writeJson(clientRes, 502, { error: 'translation_failed', message });
            resolve({ ok: false, status: 502, canRetry: false, detail: message, reportedCostUsd });
          }
        });
      }));
      this.bindProxyRequestLifecycle(proxyReq, clientReq, clientRes);
      proxyReq.on('error', (err) => {
        const result = this.proxyRequestErrorResult(err, clientReq, clientRes);
        if (clientRes.headersSent && !clientRes.writableEnded) {
          clientRes.end();
        }
        resolve(result);
      });
      proxyReq.write(anthropicBody);
      proxyReq.end();
    });
  }

  private writeJson(res: ServerResponse, status: number, payload: unknown): void {
    const shaped = status >= 400 ? normalizeGatewayErrorPayload(status, payload) : payload;
    const sanitized = this.sanitizeErrorPayload(shaped);
    const body = JSON.stringify(sanitized);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  /** First-line client-safe error text; never stringify unknown Error (can include stack). */
  private clientSafeErrorMessage(err: unknown): string {
    const raw = err instanceof Error ? err.message : 'request_failed';
    const firstLine = raw.split('\n')[0].trim() || 'request_failed';
    return firstLine.length > 280 ? `${firstLine.slice(0, 280)}…` : firstLine;
  }

  /** Recursively sanitize error payload: drop stacks and truncate messages. */
  private sanitizeErrorPayload(payload: unknown): unknown {
    if (typeof payload !== 'object' || payload === null) {
      return payload;
    }
    if (Array.isArray(payload)) {
      return payload.map((item) => this.sanitizeErrorPayload(item));
    }
    const blockedKeys = new Set([
      'stack',
      'stackTrace',
      'stacktrace',
      'traceback',
      'exception',
      'cause',
      'trace',
    ]);
    const textKeys = new Set(['message', 'error', 'detail', 'hint']);
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      if (blockedKeys.has(key)) {
        continue;
      }
      if (textKeys.has(key) && typeof value === 'string') {
        const firstLine = value.split('\n')[0].trim();
        out[key] = firstLine.length > 280 ? `${firstLine.slice(0, 280)}…` : firstLine;
      } else if (typeof value === 'object' && value !== null) {
        out[key] = this.sanitizeErrorPayload(value);
      } else {
        out[key] = value;
      }
    }
    return out;
  }
}
