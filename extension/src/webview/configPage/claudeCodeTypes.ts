export type ClaudeModelOption = {
  id: string;
  label?: string;
};

export interface ClaudeCodeConfigValues {
  apiKey: string;
  baseUrl: string;
  model: string;
  sonnetModel: string;
  opusModel: string;
  fableModel: string;
  haikuModel: string;
  permissionMode: string;
}

export interface AiCliGatewayStatus {
  recentRoutes?: import('../../services/gatewayRoutes').GatewayRoute[];
  enabled: boolean;
  running: boolean;
  port?: number;
  baseUrl?: string;
  upstreamBaseUrl?: string;
  error?: string;
  routeClaude?: boolean;
  routeCodex?: boolean;
  claudeProxyAvailable?: boolean;
  codexProxyAvailable?: boolean;
  /** Whether Codex CLI reports a ChatGPT login. */
  codexOfficialLoginPresent?: boolean;
  /** Outbound HTTP/SOCKS proxy used by the local gateway (and optionally Codex CLI). */
  outboundProxyUrl?: string;
  rectifier?: {
    enabled: boolean;
    thinkingSignature: boolean;
    thinkingBudget: boolean;
    unsupportedImageDowngrade: boolean;
    heuristicTextOnlyModels: boolean;
  };
  optimizer?: {
    enabled: boolean;
    thinkingOptimizer: boolean;
    cacheInjection: boolean;
  };
  stats?: {
    startedAt: string;
    uptimeMs: number;
    totalRequests: number;
    successfulRequests: number;
    failedRequests: number;
    activeConnections: number;
    successRate: number;
  };
  failover?: Record<'claude' | 'codex', boolean>;
  failoverHealth?: Record<'claude' | 'codex', Record<string, 'healthy' | 'degraded' | 'unhealthy'>>;
}

export type ProviderUsageQueryResult = import('../../shared/providerUsage').ProviderUsageResult;
