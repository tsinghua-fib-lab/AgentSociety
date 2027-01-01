import pLimit from 'p-limit';
import { needsTranslation } from '../aiCli/providerSetup';
import { CODEX_ACCOUNT_ID, enabledAgents } from '../aiCli/agentTools';
import { withCliFileRollback } from './cliConfigFiles';
import { localize } from '../i18n';
import { budgetStatus, isUsageBudget, type BudgetStatus, type UsageBudget } from '../shared/gatewayBudget';
import { appendUsage, readHistory, type StoredUsage } from './gatewayUsageHistory';
import { localDateKey } from '../shared/gatewayUsageSummary';
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import type { ClaudeCodeConfigValues } from '../webview/configPage/claudeCodeTypes';
import {
  getOrCreateGatewayAuthToken,
  buildLocalGatewayBaseUrl,
  type AiCliGatewayUpstream,
} from './aiCliGatewayUpstream';
import { AiCliGateway, type AiCliGatewayStatus, type GatewayLogEntry } from './aiCliGateway';
import {
  applyClaudeOfficialSubscription,
  readClaudeConfig,
  legacyClaudeBackup,
  prepareClaudeGateway,
  matchesClaudeBackup,
  restoreClaudeDirect,
  writeClaudeConfig,
} from './claudeCodeSettings';
import {
  claudeSettingsBaseUrl,
  OFFICIAL_OPENAI_BASE_URL,
  inferApiKindFromBaseUrl,
  providerUpstream,
  type AiCliApiKind,
} from '../aiCli/officialEndpoints';
import { inferCodexWireFromBaseUrl } from '../aiCli/providerPresets';
import { webGatewayEndpoint, type WebImportGatewayProviderDraft } from './webConfigGatewayImport';
import {
  type TokenUsageRecord,
} from './gatewayUsageTracker';
import {
  type ModelPricingMap,
  formatCost,
  mergeModelPricing,
  isFiblabUpstream,
} from './gatewayModelPricing';
import {
  fetchRemoteGatewayPricing,
  fetchFiblabPricing,
  selectObservedRemotePricing,
} from './gatewayRemotePricing';
import {
  queryProviderUsage,
  ProviderUsageCache,
  providerUsageCacheKey,
  type ProviderUsageResult,
} from './gatewayProviderUsage';
import {
  applyCodexDirectProvider,
  prepareCodexGateway,
  applyCodexOfficialSubscription,
  matchesCodexBackup,
  detectCodexOfficialLogin,
  readCodexConfigText,
  releaseCodexGatewayTakeover,
  type CodexProviderPatch,
} from './codexSettings';
import {
  DEFAULT_GATEWAY_RECTIFIER_SETTINGS,
  type GatewayRectifierSettings,
} from './gatewayRequestRectifier';
import {
  DEFAULT_GATEWAY_OPTIMIZER_SETTINGS,
  type GatewayOptimizerSettings,
} from './bedrockRequestOptimizer';
import type { OutboundProxyConfig } from './gatewayOutboundProxy';
import { buildOutboundProxyUrl } from './gatewayOutboundProxy';
import { resolveManualConfigSyncMode } from './manualConfigSync';
import {
  backupOptions, MAX_BACKUPS,
  clampProviderRoleFlags,
  inferProviderAuthMode,
  isOfficialSubscriptionProvider,
  providerEligibleForRoleUpstream,
  providerSupportsRole,
  providerHasConfiguredCredentials,
  type AiCliAuthMode,
} from '../aiCli/providerAuth';
import type { AiCliAuthHeaderMode } from '../aiCli/upstreamAuthHeaders';
import {
  appendSharedOutputLine,
  getSharedOutputChannel,
  OUTPUT_CHANNEL_GATEWAY,
} from '../shared/outputChannels';
import { isDeepStrictEqual } from 'node:util';
import { scanSessionUsage } from './sessionUsage';

const ENABLED_STATE_KEY = 'aiCliGateway.enabled';
const PROVIDERS_STATE_KEY = 'aiCliGateway.providers';
const PROVIDER_SECRET_PREFIX = 'aiCliGateway.provider.apiKey.';
const BUDGET_STATE_KEY = 'aiCliGateway.usageBudget';
type SavedBudget = UsageBudget & { notified?: Pick<BudgetStatus, 'cycle' | 'level'> };
const USAGE_STATE_KEY = 'aiCliGateway.usageRecords';
const CUSTOM_PRICING_STATE_KEY = 'aiCliGateway.customPricing';
const FIBLAB_PRICING_EXPIRES_AT_STATE_KEY = 'aiCliGateway.fiblabPricingExpiresAt';
const FIBLAB_PRICING_STATE_KEY = 'aiCliGateway.fiblabPricing';
const REMOTE_PRICING_STATE_KEY = 'aiCliGateway.remotePricing';
const REMOTE_PRICING_EXPIRES_AT_STATE_KEY = 'aiCliGateway.remotePricingExpiresAt';
const FAILOVER_ENABLED_STATE_KEY = 'aiCliGateway.failoverEnabled';
const ROUTE_CLAUDE_STATE_KEY = 'aiCliGateway.routeClaude';
const DIRECT_PROVIDER_KEYS = { claude: 'aiCliGateway.directClaude', codex: 'aiCliGateway.directCodex' };
const CLAUDE_DIRECT_SECRET_KEY = 'aiCliGateway.claudeDirect.secret';
const CLAUDE_CONNECTION_SECRET_KEY = 'aiCliGateway.claudeConnection.secret';
// Older versions enabled Codex automatically. Only explicit routes survive migration.
const ROUTE_CODEX_AUTO_STATE_KEY = 'aiCliGateway.routeCodex.auto';
const ROUTE_CODEX_STATE_KEY = 'aiCliGateway.routeCodex';
/** Pre-takeover ~/.codex/config.toml snapshot (cc-switch live backup). */
const CODEX_LIVE_BACKUP_SECRET_KEY = 'aiCliGateway.codexLiveBackup.secret';
const OUTBOUND_PROXY_SECRET_KEY = 'aiCliGateway.outboundProxy.secret';
const RECTIFIER_STATE_KEY = 'aiCliGateway.rectifier';
const OPTIMIZER_STATE_KEY = 'aiCliGateway.optimizer';
const REMOTE_PRICING_TTL_MS = 24 * 60 * 60 * 1000;
const PARTIAL_PRICING_TTL_MS = 15 * 60 * 1000;
const REMOTE_PRICING_RETRY_MS = 60_000;

export type AiCliGatewayPublicStatus = AiCliGatewayStatus & {
  enabled: boolean;
  routeClaude: boolean;
  routeCodex: boolean;
  failover: Record<'claude' | 'codex', boolean>;
  claudeProxyAvailable: boolean;
  codexProxyAvailable: boolean;
  codexOfficialLoginPresent: boolean;
  outboundProxyUrl: string;
  rectifier: GatewayRectifierSettings;
  optimizer: GatewayOptimizerSettings;
};

export type AiCliProviderConfig = {
  id: string;
  source?: 'web';
  webAccountRef?: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  apiKind?: AiCliApiKind;
  authMode?: AiCliAuthMode;
  authHeaderMode?: AiCliAuthHeaderMode;
  codexWire?: 'openai_chat' | 'openai_responses';
  usageQuery?: import('../shared/providerUsage').ProviderUsageConfig;
  activeClaude: boolean;
  activeCodex: boolean;
  failoverClaude: number;
  failoverCodex: number;
  model?: string;
  codexModel?: string;
  sonnetModel?: string;
  opusModel?: string;
  fableModel?: string;
  haikuModel?: string;
  sonnetDisplayName?: string;
  opusDisplayName?: string;
  fableDisplayName?: string;
  haikuDisplayName?: string;
  declareSonnet1m?: boolean;
  declareOpus1m?: boolean;
  declareFable1m?: boolean;
  codexEnable1m?: boolean;
  codexContextWindow?: number;
  codexAutoCompactLimit?: number;
  permissionMode?: string;
};

type ProviderDraft = Omit<AiCliProviderConfig, 'id' | 'activeClaude' | 'activeCodex' | 'failoverClaude' | 'failoverCodex'> &
  Partial<Pick<AiCliProviderConfig, 'activeClaude' | 'activeCodex' | 'failoverClaude' | 'failoverCodex'>>;

export class AiCliGatewayManager {
  private readonly gateway = new AiCliGateway();
  private outputChannel: vscode.OutputChannel;
  private sessionUsage: TokenUsageRecord[] = [];
  private disposed = false;
  private usageRetries = 0;
  private usagePersistTimer: NodeJS.Timeout | undefined;
  private usageChangeListener: (() => void) | null = null;
  private usageWriteQueue: Promise<void> = Promise.resolve();
  private budgetCache?: {
    records: StoredUsage; custom?: ModelPricingMap; remote?: ModelPricingMap; day: string; status: BudgetStatus;
  };
  private sessionRefresh?: Promise<number>;
  private pricingRefresh?: Promise<ModelPricingMap>;
  private pricingRetryAt = 0;
  private fiblabRetryAt = 0;
  private pricingCatalog?: ModelPricingMap;
  private pricingSources?: string[];
  private providersCache: AiCliProviderConfig[] = [];
  private codexLiveBackupCache: string | undefined;
  private claudeGatewayConnection?: string;
  private claudeDirect?: string;
  private readonly providerUsageCache = new ProviderUsageCache();
  // Process-local HMAC keeps credential-dependent cache keys opaque across sessions.
  private readonly providerUsageCacheSecret = randomBytes(32);
  private outboundProxyCache: OutboundProxyConfig | null;
  private codexLoginEpoch = 0;
  private codexSignedIn?: boolean;
  private initialCodexProbe?: Promise<void>;
  private secretsReady?: Promise<void>;
  private changes?: ReturnType<typeof pLimit>;

  // Decisions and snapshots are part of the same operation as the writes.
  private change<T>(task: () => Promise<T>): Promise<T> {
    this.changes ??= pLimit(1);
    return this.changes(async () => {
      await this.initialize();
      if (this.disposed) { throw new Error('Gateway closed'); }
      return task();
    });
  }

  constructor(private readonly context: vscode.ExtensionContext) {
    this.outputChannel = getSharedOutputChannel(OUTPUT_CHANNEL_GATEWAY);
    this.gateway.onLog((entry: GatewayLogEntry) => {
      const tokenInfo =
        entry.inputTokens !== undefined && entry.outputTokens !== undefined
          ? ` in:${entry.inputTokens} out:${entry.outputTokens}`
          : '';
      const failoverInfo = entry.failoverFrom ? ` failover:${entry.failoverFrom}` : '';
      appendSharedOutputLine(
        OUTPUT_CHANNEL_GATEWAY,
        `${entry.ts} [request] ${entry.method} ${entry.path} -> ${entry.status} (${entry.ms}ms)${entry.model ? ` model=${entry.model}` : ''}${tokenInfo}${failoverInfo} upstream=${entry.upstream}`
      );
    });
    this.gateway.onUsage((record: TokenUsageRecord) => {
      this.addUsageRecord(record);
    });
    this.providersCache = this.readStoredProviderMetadata();
    this.outboundProxyCache = null;
  }

  dispose(): void {
    this.disposed = true;
    if (this.usagePersistTimer) {
      clearTimeout(this.usagePersistTimer);
      this.usagePersistTimer = undefined;
    }
    if (this.gateway.getStatus().running) {
      try { this.restoreLiveConfigsBeforeShutdown(); }
      catch { this.log('Direct settings could not be restored on exit. Saved connections retained.'); }
    }
    void this.persistUsage();
    void this.gateway.stop();
  }

  getPublicStatus(): AiCliGatewayPublicStatus {
    const routeClaude = this.isRouteClaudeViaGateway();
    const routeCodex = this.isRouteCodexViaGateway();
    const claudeProxyAvailable = Boolean(this.getAnthropicProviderForGateway());
    const codexProxyAvailable = Boolean(this.getOpenAiProviderForGateway());
    this.syncGatewayEnhancements();
    const codexEnabled = enabledAgents(this.context.globalState).includes('codex');
    return {
      ...this.gateway.getStatus(),
      enabled: routeClaude || routeCodex,
      routeClaude,
      routeCodex,
      failover: this.failoverSettings(),
      claudeProxyAvailable,
      codexProxyAvailable,
      codexOfficialLoginPresent: codexEnabled && this.codexSignedIn === true,
      outboundProxyUrl: this.getOutboundProxy()?.url ?? '',
      rectifier: this.getRectifierSettings(),
      optimizer: this.getOptimizerSettings(),
    };
  }

  getOutboundProxy(): OutboundProxyConfig | null {
    const stored = this.outboundProxyCache;
    if (!stored?.url?.trim()) {
      return null;
    }
    return {
      url: stored.url.trim(),
      username: stored.username?.trim() || undefined,
      password: stored.password?.trim() || undefined,
    };
  }

  async setOutboundProxy(proxy: OutboundProxyConfig | null): Promise<AiCliGatewayPublicStatus> {
    await this.initialize();
    if (!proxy?.url.trim()) {
      this.outboundProxyCache = null;
      await this.context.secrets.delete(OUTBOUND_PROXY_SECRET_KEY);
    } else {
      this.outboundProxyCache = {
        url: proxy.url.trim(),
        username: proxy.username?.trim() || undefined,
        password: proxy.password?.trim() || undefined,
      };
      await this.context.secrets.store(
        OUTBOUND_PROXY_SECRET_KEY,
        JSON.stringify(this.outboundProxyCache)
      );
    }
    this.syncGatewayEnhancements();
    return this.getPublicStatus();
  }

  getRectifierSettings(): GatewayRectifierSettings {
    const stored = this.context.globalState.get<Partial<GatewayRectifierSettings>>(RECTIFIER_STATE_KEY);
    return { ...DEFAULT_GATEWAY_RECTIFIER_SETTINGS, ...(stored ?? {}) };
  }

  async setRectifierSettings(
    patch: Partial<GatewayRectifierSettings>
  ): Promise<AiCliGatewayPublicStatus> {
    await this.initialize();
    const next = { ...this.getRectifierSettings(), ...patch };
    await this.context.globalState.update(RECTIFIER_STATE_KEY, next);
    this.syncGatewayEnhancements();
    return this.getPublicStatus();
  }

  getOptimizerSettings(): GatewayOptimizerSettings {
    const stored = this.context.globalState.get<Partial<GatewayOptimizerSettings>>(OPTIMIZER_STATE_KEY);
    return { ...DEFAULT_GATEWAY_OPTIMIZER_SETTINGS, ...(stored ?? {}) };
  }

  async setOptimizerSettings(
    patch: Partial<GatewayOptimizerSettings>
  ): Promise<AiCliGatewayPublicStatus> {
    await this.initialize();
    const next = { ...this.getOptimizerSettings(), ...patch };
    await this.context.globalState.update(OPTIMIZER_STATE_KEY, next);
    this.syncGatewayEnhancements();
    return this.getPublicStatus();
  }

  private syncGatewayEnhancements(): void {
    this.gateway.configureOutboundProxy(this.getOutboundProxy());
    this.gateway.configureRectifier(this.getRectifierSettings());
    this.gateway.configureOptimizer(this.getOptimizerSettings());
  }

  /** Process environment so Codex CLI itself (including login) can reach OpenAI via the proxy. */
  buildOutboundProxyEnv(): Record<string, string> | undefined {
    const proxy = this.getOutboundProxy();
    const url = proxy ? buildOutboundProxyUrl(proxy) : null;
    if (!url) {
      return undefined;
    }
    const noProxy = Array.from(
      new Set(
        [
          ...(process.env.NO_PROXY ?? '').split(','),
          ...(process.env.no_proxy ?? '').split(','),
          '127.0.0.1',
          'localhost',
          '::1',
        ]
          .map((entry) => entry.trim())
          .filter(Boolean)
      )
    ).join(',');
    return {
      HTTP_PROXY: url,
      HTTPS_PROXY: url,
      ALL_PROXY: url,
      http_proxy: url,
      https_proxy: url,
      all_proxy: url,
      NO_PROXY: noProxy,
      no_proxy: noProxy,
    };
  }

  /**
   * Apply live Codex projection to config.toml / model catalog only.
   * Never overwrite auth.json so ChatGPT OAuth (mobile remote / plugins) stays intact
   * (cc-switch: auth.json = login cache, config.toml = provider routing).
   */
  private async projectCodexProviderLive(
    provider: AiCliProviderConfig,
    gatewayPort?: number
  ): Promise<void> {
    const patch = this.providerToCodexPatch(provider);
    if (typeof gatewayPort === 'number' && gatewayPort > 0) {
      await this.checkOwner('codex');
      const plan = prepareCodexGateway(gatewayPort, patch, this.codexLiveBackupCache);
      if (plan.backup !== this.codexLiveBackupCache) { await this.storeCodexLiveBackup(plan.backup); }
      if (this.disposed) { throw new Error('Gateway closed'); }
      plan.apply();
    } else {
      applyCodexDirectProvider(patch);
    }
  }

  private async storeCodexLiveBackup(text: string): Promise<void> {
    await this.context.secrets.store(CODEX_LIVE_BACKUP_SECRET_KEY, text);
    this.codexLiveBackupCache = text;
  }

  private async clearCodexLiveBackup(): Promise<void> {
    await this.context.secrets.delete(CODEX_LIVE_BACKUP_SECRET_KEY);
    this.codexLiveBackupCache = undefined;
  }

  private async releaseCodexProxyTakeover(): Promise<void> {
    if (this.codexLiveBackupCache === undefined) { return; }
    await this.checkOwner('codex');
    releaseCodexGatewayTakeover(this.codexLiveBackupCache);
    await this.clearCodexLiveBackup();
  }

  private ownedClaudeBackup(): string | undefined {
    if (!this.ownsClaudeGateway()) { return undefined; }
    if (this.claudeDirect) { return this.claudeDirect; }
    const active = this.getActiveClaudeProvider();
    return legacyClaudeBackup(active && this.providerToClaudeConfig(active));
  }

  private restoreClaudeConnection(): void {
    const backup = this.ownedClaudeBackup();
    if (backup) { restoreClaudeDirect(backup); }
  }

  private async releaseClaudeProxyTakeover(): Promise<void> {
    if (!this.claudeDirect && !this.claudeGatewayConnection) { return; }
    await this.checkOwner('claude');
    this.restoreClaudeConnection();
    if (this.claudeGatewayConnection) {
      await this.context.secrets.delete(CLAUDE_CONNECTION_SECRET_KEY);
      this.claudeGatewayConnection = undefined;
    }
    if (this.claudeDirect) {
      await this.context.secrets.delete(CLAUDE_DIRECT_SECRET_KEY);
      this.claudeDirect = undefined;
    }
  }

  /**
   * VS Code can unload the extension while keeping Codex terminals alive.
   * Restore usable direct configs synchronously, but retain route state and the
   * encrypted restore snapshot so the next activation can re-establish takeover.
   */
  private restoreLiveConfigsBeforeShutdown(): void {
    try {
      if (this.isRouteCodexViaGateway()) { releaseCodexGatewayTakeover(this.codexLiveBackupCache); }
    } finally {
      this.restoreClaudeConnection();
    }
  }

  isRouteClaudeViaGateway(): boolean {
    return this.context.globalState.get<boolean>(ROUTE_CLAUDE_STATE_KEY, false);
  }

  isRouteCodexViaGateway(): boolean {
    return this.context.globalState.get<boolean>(ROUTE_CODEX_STATE_KEY, false);
  }

  setGatewayRoute(
    target: 'claude' | 'codex', enabled: boolean, providerId?: string
  ): Promise<AiCliGatewayPublicStatus & { restoredDirect?: boolean }> {
    return this.change(() => this.changeRoute(target, enabled, providerId));
  }

  // VS Code windows share SecretStorage but each listener owns a different connection.
  private async checkOwner(role: 'claude' | 'codex'): Promise<void> {
    const codex = role === 'codex';
    const expected = codex ? this.codexLiveBackupCache : this.claudeGatewayConnection;
    const key = codex ? CODEX_LIVE_BACKUP_SECRET_KEY : CLAUDE_CONNECTION_SECRET_KEY;
    if (await this.context.secrets.get(key) !== expected) {
      throw new Error('gateway_owner_changed');
    }
  }

  private matchesConnection(role: 'claude' | 'codex'): boolean {
    if (role === 'codex') {
      return this.codexLiveBackupCache !== undefined && matchesCodexBackup(readCodexConfigText(), this.codexLiveBackupCache);
    }
    if (this.ownsClaudeGateway()) { return true; }
    if (this.claudeDirect) { return matchesClaudeBackup(this.claudeDirect); }
    // On a clean exit the old extension wrote the active provider back to disk.
    const active = this.claudeGatewayConnection && this.getActiveClaudeProvider();
    if (!active) { return false; }
    const expected = this.providerToClaudeConfig(active);
    const live = readClaudeConfig(true);
    return !!live.apiKey && live.apiKey === expected.apiKey && live.baseUrl === expected.baseUrl && live.model === expected.model;
  }

  private async beginRoute(role: 'claude' | 'codex', directId: string): Promise<void> {
    const state = this.context.globalState;
    await state.update(DIRECT_PROVIDER_KEYS[role], directId);
    await state.update(role === 'claude' ? ROUTE_CLAUDE_STATE_KEY : ROUTE_CODEX_STATE_KEY, true);
  }

  private async changeRoute(
    target: 'claude' | 'codex', enabled: boolean, providerId?: string
  ): Promise<AiCliGatewayPublicStatus & { restoredDirect?: boolean }> {
    const state = this.context.globalState;
    await this.checkOwner(target);
    const routeKey = target === 'claude' ? ROUTE_CLAUDE_STATE_KEY : ROUTE_CODEX_STATE_KEY;
    const directKey = DIRECT_PROVIDER_KEYS[target];
    const active = target === 'claude' ? 'activeClaude' : 'activeCodex';
    const current = this.providersCache.find(p => p[active])?.id ?? '';
    if (!enabled && !state.get(routeKey)) { return this.getPublicStatus(); }
    const restore = !enabled && this.matchesConnection(target);
    const selected = enabled ? providerId : restore ? state.get<string>(directKey) : '';
    const providers = selected !== undefined && selected !== current ? this.getProviders() : undefined;
    if (enabled) {
      const api = providerId === undefined
        ? (target === 'claude' ? this.getAnthropicProviderForGateway() : this.getOpenAiProviderForGateway())
        : this.providersCache.find(p => p.id === providerId && this.canRoute(p, target));
      if (!api) { throw new Error('route_requires_api'); }
    }
    // A changed external connection no longer corresponds to a known active row.
    if (providers) { for (const p of providers) { p[active] = p.id === selected; } }
    return this.applyGatewayChange(async () => {
      if (!enabled) {
        await state.update(directKey, undefined);
        await state.update(routeKey, false);
      } else if (!state.get(routeKey)) {
        await this.beginRoute(target, current);
      }
      const needed = this.isRouteClaudeViaGateway() || this.isRouteCodexViaGateway();
      if (enabled && !this.gateway.getStatus().running) { return this.enableGateway(target); }
      await this.applyGatewayRoutes(target);
      if (!needed) {
        await this.persistEnabled(false);
        await this.gateway.stop();
      }
      return { ...this.getPublicStatus(), restoredDirect: enabled ? undefined : restore };
    }, providers);
  }

  getLogChannel(): vscode.OutputChannel {
    return this.outputChannel;
  }

  private async persistEnabled(enabled: boolean): Promise<void> {
    await this.context.globalState.update(ENABLED_STATE_KEY, enabled);
  }

  private normalizeProvider(provider: AiCliProviderConfig): AiCliProviderConfig {
    const apiKind = provider.apiKind ?? inferApiKindFromBaseUrl(provider.baseUrl);
    const authMode = inferProviderAuthMode({ ...provider, apiKind });
    if (authMode === 'subscription') {
      return clampProviderRoleFlags({ ...provider, apiKind, authMode, apiKey: '', usageQuery: undefined });
    }
    const authHeaderMode = provider.authHeaderMode ?? 'auto';
    const codexWire = apiKind === 'openai' && (provider.codexWire === 'openai_chat' || provider.codexWire === 'openai_responses')
      ? provider.codexWire : undefined;
    return clampProviderRoleFlags({ ...provider, apiKind, authMode, authHeaderMode, codexWire });
  }

  private readStoredProviderMetadata(): AiCliProviderConfig[] {
    const raw = this.context.globalState.get<AiCliProviderConfig[]>(PROVIDERS_STATE_KEY) ?? [];
    return raw.map((provider) => this.normalizeProvider(provider));
  }

  private providerSecretKey(id: string): string {
    return `${PROVIDER_SECRET_PREFIX}${id}`;
  }

  private providerMetadata(provider: AiCliProviderConfig): AiCliProviderConfig {
    return { ...provider, apiKey: '' };
  }

  private async initializeSecretStorage(): Promise<void> {
    const { secrets } = this.context;
    const [providers, codex, connection, claude, secretProxy] = await Promise.all([
      Promise.all(this.readStoredProviderMetadata().map(async provider => {
        const apiKey = await secrets.get(this.providerSecretKey(provider.id));
        return this.normalizeProvider({ ...provider, apiKey: apiKey ?? '' });
      })),
      secrets.get(CODEX_LIVE_BACKUP_SECRET_KEY),
      secrets.get(CLAUDE_CONNECTION_SECRET_KEY),
      secrets.get(CLAUDE_DIRECT_SECRET_KEY),
      secrets.get(OUTBOUND_PROXY_SECRET_KEY),
    ]);
    this.outboundProxyCache = secretProxy ? JSON.parse(secretProxy) as OutboundProxyConfig : null;
    this.providersCache = providers;
    this.codexLiveBackupCache = codex;
    this.claudeGatewayConnection = connection;
    this.claudeDirect = claude;
  }

  initialize(): Promise<void> {
    // Never reconcile routes against partial credentials. A locked keychain can be retried.
    return this.secretsReady ??= this.initializeSecretStorage().catch(error => {
      this.secretsReady = undefined;
      throw error;
    });
  }

  // The CLI may take several seconds to answer. Routing and workspace setup only need secrets.
  async checkCodexLogin(): Promise<void> {
    if (this.codexSignedIn !== undefined || !enabledAgents(this.context.globalState).includes('codex')) { return; }
    this.initialCodexProbe ??= this.refreshCodexOfficialLogin()
      .finally(() => { this.initialCodexProbe = undefined; });
    await this.initialCodexProbe;
  }

  async refreshCodexOfficialLogin(): Promise<void> {
    await this.initialize();
    const epoch = ++this.codexLoginEpoch;
    const signedIn = await detectCodexOfficialLogin();
    if (epoch === this.codexLoginEpoch) { this.codexSignedIn = signedIn; }
  }

  private isAnthropicProvider(provider: AiCliProviderConfig): boolean {
    return (provider.apiKind ?? 'anthropic') !== 'openai';
  }

  getAnthropicProviderForGateway(): AiCliProviderConfig | undefined {
    // A saved API key must never stand in for a selected subscription or an unassigned client.
    const active = this.getActiveClaudeProvider();
    return active && this.canRoute(active, 'claude') ? active : undefined;
  }

  getOpenAiProviderForGateway(): AiCliProviderConfig | undefined {
    return this.getProviders().find(p => p.activeCodex && this.canRoute(p, 'codex'));
  }

  private canRoute(provider: AiCliProviderConfig, role: 'claude' | 'codex'): boolean {
    return providerEligibleForRoleUpstream(provider, role) && (role === 'claude' || !!this.resolveCodexProviderModel(provider));
  }

  private resolveCodexProviderModel(provider: AiCliProviderConfig): string | undefined {
    return provider.codexModel?.trim() || provider.model?.trim() || undefined;
  }

  private providerToGatewayUpstream(provider: AiCliProviderConfig): AiCliGatewayUpstream {
    const normalized = this.normalizeProvider(provider);
    const upstream = providerUpstream(normalized);
    const codexApiFormat =
      upstream.apiKind === 'openai' ? normalized.codexWire ?? inferCodexWireFromBaseUrl(upstream.baseUrl) : undefined;
    return {
      baseUrl: upstream.baseUrl,
      apiKey: upstream.apiKey,
      providerId: normalized.id,
      providerName: normalized.name.trim() || undefined,
      apiKind: upstream.apiKind,
      authHeaderMode: normalized.authHeaderMode,
      model: normalized.model,
      sonnetModel: normalized.sonnetModel,
      opusModel: normalized.opusModel,
      fableModel: normalized.fableModel,
      haikuModel: normalized.haikuModel,
      sonnetDisplayName: normalized.sonnetDisplayName,
      opusDisplayName: normalized.opusDisplayName,
      fableDisplayName: normalized.fableDisplayName,
      haikuDisplayName: normalized.haikuDisplayName,
      declareSonnet1m: normalized.declareSonnet1m,
      declareOpus1m: normalized.declareOpus1m,
      declareFable1m: normalized.declareFable1m,
      codexApiFormat,
      codexModel:
        upstream.apiKind === 'openai'
          ? this.resolveCodexProviderModel(normalized)
          : undefined,
      codexEnable1m: normalized.codexEnable1m,
      codexContextWindow: normalized.codexContextWindow,
      codexAutoCompactLimit: normalized.codexAutoCompactLimit,
    };
  }

  private providerToCodexPatch(provider: AiCliProviderConfig): CodexProviderPatch {
    const normalized = this.normalizeProvider(provider);
    const upstream = providerUpstream(normalized);
    return {
      baseUrl: upstream.baseUrl,
      apiKey: upstream.apiKey,
      model: this.resolveCodexProviderModel(normalized),
      codexEnable1m: normalized.codexEnable1m,
      codexContextWindow: normalized.codexContextWindow,
      codexAutoCompactLimit: normalized.codexAutoCompactLimit,
    };
  }

  private providerToClaudeConfig(provider: AiCliProviderConfig): ClaudeCodeConfigValues {
    const normalized = this.normalizeProvider(provider);
    const upstream = providerUpstream(normalized);
    return {
      apiKey: upstream.apiKey,
      baseUrl: claudeSettingsBaseUrl(upstream.baseUrl),
      model: provider.model?.trim() ?? '',
      sonnetModel: provider.sonnetModel?.trim() ?? '',
      opusModel: provider.opusModel?.trim() ?? '',
      fableModel: provider.fableModel?.trim() ?? '',
      haikuModel: provider.haikuModel?.trim() ?? '',
      permissionMode: provider.permissionMode?.trim() ?? '',
    };
  }

  getActiveClaudeProvider(): AiCliProviderConfig | undefined {
    return this.getProviders().find((p) => p.activeClaude);
  }

  getActiveCodexProvider(): AiCliProviderConfig | undefined {
    return this.getProviders().find((p) => p.activeCodex);
  }

  // Other proxies use loopback too. Match the connection we installed, even
  // after a host restart, without putting credentials in VS Code globalState.
  private ownsClaudeGateway(): boolean {
    if (!this.claudeGatewayConnection) { return false; }
    const live = readClaudeConfig(true);
    return this.claudeGatewayConnection === JSON.stringify([live.baseUrl, live.apiKey]);
  }

  private async writeClaudeGateway(port: number, config: ClaudeCodeConfigValues): Promise<void> {
    const baseUrl = buildLocalGatewayBaseUrl(port);
    const apiKey = getOrCreateGatewayAuthToken();
    const connection = JSON.stringify([baseUrl, apiKey]);
    await this.checkOwner('claude');
    const plan = prepareClaudeGateway({ ...config, baseUrl, apiKey, permissionMode: '' }, this.ownedClaudeBackup());
    if (plan.backup !== this.claudeDirect) {
      await this.context.secrets.store(CLAUDE_DIRECT_SECRET_KEY, plan.backup);
      this.claudeDirect = plan.backup;
    }
    if (connection !== this.claudeGatewayConnection) {
      await this.context.secrets.store(CLAUDE_CONNECTION_SECRET_KEY, connection);
      this.claudeGatewayConnection = connection;
    }
    if (this.disposed) { throw new Error('Gateway closed'); }
    plan.apply();
  }

  private async enableGateway(role: 'claude' | 'codex'): Promise<AiCliGatewayPublicStatus> {
    if (!this.isRouteClaudeViaGateway() && !this.isRouteCodexViaGateway()) { throw new Error('gateway_no_route_selected'); }
    let status = this.gateway.getStatus();
    if (!status.running) { status = await this.gateway.start(this.gatewayRoutes()); }
    if (!status.running || !status.port) { throw new Error('gateway_start_failed'); }
    await this.applyGatewayRoutes(role);
    await this.persistEnabled(true);
    this.log(`Gateway enabled on ${status.baseUrl}`);
    return this.getPublicStatus();
  }

  private async applyGatewayRoutes(role: 'claude' | 'codex'): Promise<void> {
    const { port } = this.gateway.getStatus();
    if (role === 'claude') {
      if (port && this.isRouteClaudeViaGateway()) {
        const provider = this.getAnthropicProviderForGateway();
        if (!provider) { throw new Error('route_requires_api'); }
        await this.writeClaudeGateway(port, this.providerToClaudeConfig(provider));
      } else {
        await this.releaseClaudeProxyTakeover();
      }
    } else {
      if (port && this.isRouteCodexViaGateway()) {
        const provider = this.getOpenAiProviderForGateway();
        if (!provider) { throw new Error('route_requires_api'); }
        await this.projectCodexProviderLive(provider, port);
      } else {
        await this.releaseCodexProxyTakeover();
      }
    }
    this.syncGatewayUpstreams();
  }

  private async resumeRoute(role: 'claude' | 'codex'): Promise<void> {
    const codex = role === 'codex';
    const state = this.context.globalState;
    const legacyAuto = codex && state.get<boolean>(ROUTE_CODEX_AUTO_STATE_KEY);
    if (legacyAuto) { await state.update(ROUTE_CODEX_AUTO_STATE_KEY, undefined); }
    if (!(codex ? this.isRouteCodexViaGateway() : this.isRouteClaudeViaGateway())) {
      return codex ? this.releaseCodexProxyTakeover() : this.releaseClaudeProxyTakeover();
    }
    const upstream = codex ? this.getOpenAiProviderForGateway() : this.getAnthropicProviderForGateway();
    if (legacyAuto || !upstream || !this.matchesConnection(role)) {
      await this.changeRoute(role, false);
      return;
    }
    if (!codex && !this.claudeDirect) {
      // Only a clean legacy shutdown left a verifiable direct account on disk.
      await state.update(DIRECT_PROVIDER_KEYS.claude, this.ownsClaudeGateway() ? '' : upstream.id);
    }
    try {
      await this.applyGatewayChange(() => this.enableGateway(role));
    } catch (error) {
      // The failed rebind has been rolled back. Return just this client to its previous account.
      await this.changeRoute(role, false);
      throw error;
    }
  }

  restoreIfEnabled(): Promise<void> {
    return this.change(async () => {
      // A broken file must not leave the other client pointing at a dead port.
      const errors: unknown[] = [];
      for (const role of ['claude', 'codex'] as const) {
        try { await this.resumeRoute(role); }
        catch (error) { errors.push(error); }
      }
      if (errors.length === 1) { throw errors[0]; }
      if (errors.length) { throw new AggregateError(errors, 'Could not resume gateway connections'); }
      if (!this.isRouteClaudeViaGateway() && !this.isRouteCodexViaGateway()) { await this.persistEnabled(false); }
    });
  }

  private keyRef(provider: AiCliProviderConfig): string | undefined {
    return provider.apiKey && !isOfficialSubscriptionProvider(provider)
      ? providerUsageCacheKey(this.providerUsageCacheSecret, provider.apiKey, [provider.id, provider.baseUrl])
      : undefined;
  }

  /** The settings page only needs to know whether a saved key can be reused. */
  getProviderViews() {
    return this.providersCache.map(p => ({ ...this.providerMetadata(p), webAccountRef: undefined, keyRef: this.keyRef(p) }));
  }

  resolveProviderKey(id: string, baseUrl: string, keyRef: string): string | undefined {
    const provider = this.providersCache.find(p => p.id === id && p.baseUrl === baseUrl);
    return provider && keyRef && this.keyRef(provider) === keyRef ? provider.apiKey : undefined;
  }

  getProviders(): AiCliProviderConfig[] {
    return this.providersCache.map((provider) => ({ ...provider }));
  }

  private async saveProviders(providers: AiCliProviderConfig[], restoreSecrets?: ReadonlySet<string>): Promise<void> {
    const normalized = providers.map((provider) => this.normalizeProvider(provider));
    const previous = new Map(this.providersCache.map(p => [p.id, p.apiKey.trim()]));
    for (const provider of normalized) {
      const apiKey = provider.apiKey.trim();
      const unchanged = previous.get(provider.id) === apiKey;
      previous.delete(provider.id);
      // Active-row changes should not rewrite every key in the remote credential store.
      if (unchanged && !restoreSecrets?.has(provider.id)) { continue; }
      if (apiKey) {
        await this.context.secrets.store(this.providerSecretKey(provider.id), apiKey);
      } else {
        await this.context.secrets.delete(this.providerSecretKey(provider.id));
      }
    }
    for (const removedId of previous.keys()) {
      await this.context.secrets.delete(this.providerSecretKey(removedId));
    }
    this.providersCache = normalized;
    await this.context.globalState.update(
      PROVIDERS_STATE_KEY,
      normalized.map((provider) => this.providerMetadata(provider))
    );
  }

  addProvider(provider: ProviderDraft): Promise<AiCliProviderConfig> {
    return this.change(() => this.insertProvider(provider));
  }

  private async insertProvider(
    provider: ProviderDraft,
    importTargets?: { claude: boolean; codex: boolean }
  ): Promise<AiCliProviderConfig> {
    const providers = this.getProviders();
    const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    // Only activate when explicitly requested (e.g. Web import). Do not auto-pick a default vendor.
    const activeClaude = provider.activeClaude === true;
    const activeCodex = provider.activeCodex === true;
    const failoverClaude = provider.failoverClaude ?? 0;
    const failoverCodex = provider.failoverCodex ?? 0;
    const entry: AiCliProviderConfig = this.normalizeProvider({
      ...provider,
      id,
      activeClaude,
      activeCodex,
      failoverClaude,
      failoverCodex,
    });
    providers.push(entry);
    if (entry.activeClaude) {
      for (const p of providers) {
        p.activeClaude = p.id === entry.id;
      }
    }
    if (entry.activeCodex) {
      for (const p of providers) {
        p.activeCodex = p.id === entry.id;
      }
    }
    await this.saveProviderChange(providers, entry, importTargets);
    return entry;
  }

  removeProvider(id: string): Promise<void> {
    return this.change(() => this.remove(id));
  }

  private async remove(id: string): Promise<void> {
    const providers = this.getProviders();
    const removed = providers.find((p) => p.id === id);
    if (!removed) { return; }
    const routedClaude = removed.activeClaude && this.isRouteClaudeViaGateway();
    const routedCodex = removed.activeCodex && this.isRouteCodexViaGateway();
    // Deleting an inventory item must not activate a replacement or reset
    // either client's direct connection.
    if (routedClaude) { await this.changeRoute('claude', false); }
    if (routedCodex) { await this.changeRoute('codex', false); }
    const remaining = this.getProviders().filter(p => p.id !== id);
    await this.applyGatewayChange(async () => {
      // A removed row cannot become active again on the next restore.
      const state = this.context.globalState;
      for (const key of Object.values(DIRECT_PROVIDER_KEYS)) {
        if (state.get(key) === id) { await state.update(key, ''); }
      }
    }, remaining);
  }

  /** Match inside the extension host. Prefer a selected or reserved route over an unused copy. */
  previewGatewayImport(draft: WebImportGatewayProviderDraft) {
    const endpoint = webGatewayEndpoint(draft.baseUrl);
    const key = draft.apiKey.trim();
    if (!endpoint || !key) { throw new Error('invalid_gateway_import'); }
    const candidates = this.getProviders().filter(p =>
      inferProviderAuthMode(p) === 'api' &&
      (p.apiKind ?? inferApiKindFromBaseUrl(p.baseUrl)) === draft.apiKind &&
      webGatewayEndpoint(p.baseUrl) === endpoint
    );
    const direct = Object.values(DIRECT_PROVIDER_KEYS).map(k => this.context.globalState.get<string>(k));
    const selected = (p: AiCliProviderConfig) => p.activeClaude || p.activeCodex;
    const reserved = (p: AiCliProviderConfig) => selected(p) || p.failoverClaude || p.failoverCodex || direct.includes(p.id);
    const matches = candidates.filter(p => p.apiKey.trim() === key);
    const provider = matches.find(selected) ?? matches.find(reserved) ?? matches[0];
    if (!provider) {
      // An absent key is not evidence that two accounts are the same. Offer repair only
      // for the same Web account or a single unbound, unmodified legacy Web import.
      const missing = candidates.filter(p => p.source === 'web' && !p.apiKey.trim() && p.usageQuery?.mode !== 'custom');
      const bound = missing.filter(p => draft.webAccountRef && p.webAccountRef === draft.webAccountRef);
      const legacy = missing.filter(p => !p.webAccountRef && p.name === draft.name && p.model === draft.model);
      const repair = bound.length === 1 ? bound[0] : !bound.length && legacy.length === 1 ? legacy[0] : undefined;
      return { provider: repair, repair: !!repair, duplicates: [] as string[] };
    }

    // Preserve custom mappings, credentials, quotas, role assignments and backup routes.
    // Before the source field existed, Web imports used the default Fiblab name.
    // Such rows are eligible only for an explicit merge of otherwise identical copies.
    const legacyFiblab = (p: AiCliProviderConfig) => !p.source && !p.webAccountRef && !p.usageQuery &&
      p.name === 'Fiblab' && draft.name === p.name && isFiblabUpstream(p.baseUrl);
    const settings = (p: AiCliProviderConfig) => ({
      ...p, id: undefined, baseUrl: endpoint, apiKey: undefined, activeClaude: false, activeCodex: false,
      source: legacyFiblab(p) ? 'web' : p.source,
      failoverClaude: 0, failoverCodex: 0, webAccountRef: undefined,
    });
    const saved = settings(provider);
    const duplicates = matches.filter(p => p.id !== provider.id && (p.source === 'web' || legacyFiblab(p)) && !reserved(p) &&
      (!p.webAccountRef || p.webAccountRef === (provider.webAccountRef ?? draft.webAccountRef)) &&
      isDeepStrictEqual(settings(p), saved)).map(p => p.id);
    return { provider, repair: false, duplicates };
  }

  upsertImportedGatewayProvider(
    draft: WebImportGatewayProviderDraft,
    { targets, repairId, mergeIds }: {
      targets: { claude: boolean; codex: boolean }; repairId?: string; mergeIds?: string[];
    }
  ): Promise<AiCliProviderConfig> {
    return this.change(async () => {
      const { provider: existing, repair, duplicates } = this.previewGatewayImport(draft);
      // The preview may be stale. Never delete a newly added row or replace an unrelated key.
      if ((repair && existing?.id !== repairId) || (repairId && existing?.id !== repairId) ||
          mergeIds?.some(id => !duplicates.includes(id))) { throw new Error('gateway_import_changed'); }
      if (!existing) {
        return this.insertProvider({
          ...draft, source: 'web', authMode: 'api',
          baseUrl: draft.baseUrl.trim(), apiKey: draft.apiKey.trim(),
          activeClaude: targets.claude, activeCodex: targets.codex,
          permissionMode: readClaudeConfig().permissionMode,
        }, targets);
      }
      if (!targets.claude && !targets.codex && !repair && !mergeIds?.length) { return existing; }

      const patch: Partial<AiCliProviderConfig> = {};
      if (repair) { patch.apiKey = draft.apiKey.trim(); }
      if (existing.source === 'web' && !existing.webAccountRef && draft.webAccountRef) {
        patch.webAccountRef = draft.webAccountRef;
      }
      if (targets.claude) {
        patch.activeClaude = true;
        patch.model = draft.model;
        patch.sonnetModel = draft.sonnetModel;
        patch.opusModel = draft.opusModel;
        patch.fableModel = draft.fableModel;
        patch.haikuModel = draft.haikuModel;
        // Codex can inherit the shared model. Keep its current selection on a Claude-only import.
        if (!targets.codex && !existing.codexModel?.trim() && existing.model !== draft.model) {
          patch.codexModel = existing.model;
        }
      }
      if (targets.codex) {
        patch.activeCodex = true;
        patch.codexModel = draft.codexModel;
        patch.codexEnable1m = draft.codexEnable1m;
        patch.codexContextWindow = draft.codexContextWindow;
        patch.codexAutoCompactLimit = undefined;
      }
      return this.editProvider(existing.id, patch, targets, mergeIds);
    });
  }

  updateProvider(
    id: string,
    patch: Partial<AiCliProviderConfig>
  ): Promise<AiCliProviderConfig> {
    return this.change(() => this.editProvider(id, patch));
  }

  private async editProvider(
    id: string,
    patch: Partial<AiCliProviderConfig>,
    importTargets?: { claude: boolean; codex: boolean },
    mergeIds?: string[]
  ): Promise<AiCliProviderConfig> {
    const providers = this.getProviders().filter(p => !mergeIds?.includes(p.id));
    const index = providers.findIndex((p) => p.id === id);
    if (index < 0) {
      throw new Error('provider_not_found');
    }
    const previous = providers[index];
    // An editor can stay open while the user reorders backups.
    const next = this.normalizeProvider({ ...previous, ...patch, id,
      failoverClaude: previous.failoverClaude, failoverCodex: previous.failoverCodex });
    if (!importTargets) {
      const sameEndpoint = previous.baseUrl === next.baseUrl && previous.apiKind === next.apiKind;
      next.source = sameEndpoint ? previous.source : undefined;
      next.webAccountRef = sameEndpoint && previous.apiKey === next.apiKey ? previous.webAccountRef : undefined;
    }
    providers[index] = next;
    if (next.activeClaude) {
      for (const p of providers) {
        p.activeClaude = p.id === id;
      }
    }
    if (next.activeCodex) {
      for (const p of providers) {
        p.activeCodex = p.id === id;
      }
    }
    await this.saveProviderChange(providers, next, importTargets);
    return next;
  }

  private async saveProviderChange(
    providers: AiCliProviderConfig[], next: AiCliProviderConfig,
    importTargets?: { claude: boolean; codex: boolean }
  ): Promise<void> {
    const enabled = enabledAgents(this.context.globalState);
    const targets = importTargets ?? {
      claude: next.activeClaude && enabled.includes('claude'),
      codex: next.activeCodex && enabled.includes('codex'),
    };
    const start = new Map<'claude' | 'codex', string>();
    for (const role of ['claude', 'codex'] as const) {
      const routed = role === 'claude' ? this.isRouteClaudeViaGateway() : this.isRouteCodexViaGateway();
      if (!routed && !targets[role]) { continue; }
      await this.checkOwner(role);
      if (!routed) {
        if (needsTranslation(next, role)) {
          const current = role === 'claude' ? this.getActiveClaudeProvider() : this.getActiveCodexProvider();
          start.set(role, current?.id ?? '');
        }
        continue;
      }
      const active = providers.find(p => role === 'claude' ? p.activeClaude : p.activeCodex);
      if (!active || (!isOfficialSubscriptionProvider(active) && !this.canRoute(active, role))) {
        throw new Error('route_requires_api');
      }
    }
    await this.applyGatewayChange(async () => {
      for (const [role, direct] of start) { await this.beginRoute(role, direct); }
      if (targets.claude) {
        await this.applyActiveClaudeProvider(importTargets ? { ...next, permissionMode: '' } : next);
      }
      if (targets.codex) { await this.applyActiveCodexProvider(next); }
    }, providers);
  }

  /** Roll back CLI files, route flags and the running listener together if a change fails. */
  private async applyGatewayChange<T>(apply: () => Promise<T>, providers?: AiCliProviderConfig[]): Promise<T> {
    const previous = providers && this.getProviders();
    const wasRunning = this.gateway.getStatus().running;
    const { globalState, secrets } = this.context;
    const routes = [ROUTE_CLAUDE_STATE_KEY, ROUTE_CODEX_STATE_KEY, ENABLED_STATE_KEY, ...Object.values(DIRECT_PROVIDER_KEYS)]
      .map(key => [key, globalState.get(key)] as const);
    const direct = this.claudeDirect;
    const backup = this.codexLiveBackupCache;
    const connection = this.claudeGatewayConnection;
    return withCliFileRollback(async () => {
      try {
        if (providers) { await this.saveProviders(providers); }
        const result = await apply();
        if (providers) { this.syncGatewayUpstreams(); }
        return result;
      } catch (error) {
        const restore = async (key: string, value?: string) =>
          value === undefined ? secrets.delete(key) : secrets.store(key, value);
        const rollback: Promise<unknown>[] = [];
        if (previous && providers) {
          const attempted = new Map(providers.map(p => [p.id, p.apiKey]));
          const changed = previous.filter(p => p.apiKey !== attempted.get(p.id)).map(p => p.id);
          rollback.push(this.saveProviders(previous, new Set(changed)));
        }
        if (backup !== this.codexLiveBackupCache) {
          this.codexLiveBackupCache = backup;
          rollback.push(restore(CODEX_LIVE_BACKUP_SECRET_KEY, backup));
        }
        if (connection !== this.claudeGatewayConnection) {
          this.claudeGatewayConnection = connection;
          rollback.push(restore(CLAUDE_CONNECTION_SECRET_KEY, connection));
        }
        if (direct !== this.claudeDirect) {
          this.claudeDirect = direct;
          rollback.push(restore(CLAUDE_DIRECT_SECRET_KEY, direct));
        }
        const results = await Promise.allSettled(rollback);
        const failures = results.flatMap(r => r.status === 'rejected' ? [r.reason] : []);
        for (const [key, value] of routes) {
          if (globalState.get(key) !== value) { await globalState.update(key, value); }
        }
        if (!wasRunning && this.gateway.getStatus().running) { await this.gateway.stop(); }
        else { this.syncGatewayUpstreams(); }
        if (failures.length) { throw new AggregateError([error, ...failures], 'Could not restore provider settings'); }
        throw error;
      }
    });
  }

  private async applyActiveClaudeProvider(provider: AiCliProviderConfig): Promise<AiCliGatewayPublicStatus> {
    const normalized = this.normalizeProvider(provider);
    const enabled = this.context.globalState.get<boolean>(ENABLED_STATE_KEY, false);
    if (this.isAnthropicProvider(normalized) && isOfficialSubscriptionProvider(normalized)) {
      if (this.isRouteClaudeViaGateway()) {
        await this.context.globalState.update(ROUTE_CLAUDE_STATE_KEY, false);
        await this.context.globalState.update(DIRECT_PROVIDER_KEYS.claude, undefined);
      }
      await this.releaseClaudeProxyTakeover();
      applyClaudeOfficialSubscription(normalized.permissionMode);
      this.log('Claude official subscription: cleared proxy env; run claude and /login if needed');
      if (enabled || this.gateway.getStatus().running) {
        await this.reconcileGatewayAfterDirectSwitch();
      }
      return this.getPublicStatus();
    }
    if (this.isRouteClaudeViaGateway()) {
      if (!enabled || !this.gateway.getStatus().running) {
        return this.enableGateway('claude');
      }
      await this.applyGatewayRoutes('claude');
      return this.getPublicStatus();
    }
    writeClaudeConfig(this.providerToClaudeConfig(normalized));
    return this.getPublicStatus();
  }

  private async applyActiveCodexProvider(provider: AiCliProviderConfig): Promise<AiCliGatewayPublicStatus> {
    const normalized = this.normalizeProvider(provider);
    const enabled = this.context.globalState.get<boolean>(ENABLED_STATE_KEY, false);
    if (isOfficialSubscriptionProvider(normalized) && normalized.apiKind === 'openai') {
      if (this.isRouteCodexViaGateway()) {
        await this.context.globalState.update(ROUTE_CODEX_STATE_KEY, false);
        await this.context.globalState.update(DIRECT_PROVIDER_KEYS.codex, undefined);
      }
      await this.releaseCodexProxyTakeover();
      applyCodexOfficialSubscription();
      this.log('Codex official subscription: cleared AgentSociety proxy blocks; run codex login if needed');
      if (enabled || this.gateway.getStatus().running) {
        await this.reconcileGatewayAfterDirectSwitch();
      }
      return this.getPublicStatus();
    }
    if (this.isRouteCodexViaGateway()) {
      if (!this.gateway.getStatus().running) {
        return this.enableGateway('codex');
      }
      await this.applyGatewayRoutes('codex');
      return this.getPublicStatus();
    }
    await this.releaseCodexProxyTakeover();
    await this.projectCodexProviderLive(normalized, undefined);
    return this.getPublicStatus();
  }

  private async reconcileGatewayAfterDirectSwitch(): Promise<void> {
    if (!this.isRouteClaudeViaGateway() && !this.isRouteCodexViaGateway()) {
      await this.persistEnabled(false);
      await this.gateway.stop();
      return;
    }
    this.syncGatewayUpstreams();
  }

  setBackupOrder(role: 'claude' | 'codex', ids: string[]): Promise<void> {
    return this.change(() => this.reorderBackups(role, ids));
  }

  private async reorderBackups(role: 'claude' | 'codex', ids: string[]): Promise<void> {
    const providers = this.getProviders();
    const { selected, available } = backupOptions(providers, role);
    const eligible = new Set([...selected, ...available].map(p => p.id));
    if (ids.length > MAX_BACKUPS || new Set(ids).size !== ids.length || ids.some(id => !eligible.has(id))) {
      throw new Error('invalid_backup_order');
    }
    if (!ids.length && this.failoverSettings()[role]) {
      await this.setFailoverEnabled(role, false);
    }
    const rank = role === 'claude' ? 'failoverClaude' : 'failoverCodex';
    for (const p of providers) { p[rank] = ids.indexOf(p.id) + 1; }
    // Only metadata changes. Never rewrite credentials or CLI files to reorder backups.
    await this.context.globalState.update(PROVIDERS_STATE_KEY, providers.map(p => this.providerMetadata(p)));
    this.providersCache = providers;
    this.syncGatewayUpstreams();
  }

  activateProvider(id: string, role: 'claude' | 'codex'): Promise<AiCliGatewayPublicStatus> {
    return this.change(() => this.activate(id, role));
  }

  private async activate(id: string, role: 'claude' | 'codex'): Promise<AiCliGatewayPublicStatus> {
    await this.checkOwner(role);
    const providers = this.getProviders();
    const target = providers.find((p) => p.id === id);
    if (!target) {
      throw new Error('provider_not_found');
    }
    const normalized = this.normalizeProvider(target);
    if (!providerSupportsRole(normalized, role) || !providerHasConfiguredCredentials(normalized)) {
      throw new Error(`provider_not_eligible_for_${role}`);
    }
    // Explicit selection can enable translation. Capture the current direct provider before changing flags.
    const routed = role === 'claude' ? this.isRouteClaudeViaGateway() : this.isRouteCodexViaGateway();
    if (!routed && needsTranslation(normalized, role)) {
      return this.changeRoute(role, true, id);
    }
    for (const p of providers) {
      if (role === 'claude') {
        p.activeClaude = p.id === id;
      }
      if (role === 'codex') {
        p.activeCodex = p.id === id;
      }
    }
    return this.applyGatewayChange(() => role === 'claude'
      ? this.applyActiveClaudeProvider(target)
      : this.applyActiveCodexProvider(target), providers);
  }

  showLogChannel(): void {
    this.outputChannel.show();
  }

  syncClaudeConfigFiles(): Promise<AiCliGatewayPublicStatus> {
    return this.change(() => this.applyGatewayChange(() => this.syncClaude()));
  }

  private async syncClaude(): Promise<AiCliGatewayPublicStatus> {
    const routeClaude = this.isRouteClaudeViaGateway();
    const gatewayStatus = this.gateway.getStatus();
    const mode = resolveManualConfigSyncMode(
      routeClaude,
      Boolean(gatewayStatus.running && gatewayStatus.port)
    );

    if (mode === 'gateway' && gatewayStatus.port) {
      const anthropicProvider = this.getAnthropicProviderForGateway();
      if (!anthropicProvider) {
        throw new Error('no_claude_provider');
      }
      const claudeConfig = this.providerToClaudeConfig(anthropicProvider);
      await this.writeClaudeGateway(gatewayStatus.port, claudeConfig);
    } else {
      const active = this.getActiveClaudeProvider();
      if (!active || !this.isAnthropicProvider(active)) {
        throw new Error('no_claude_provider');
      }
      if (isOfficialSubscriptionProvider(active)) {
        applyClaudeOfficialSubscription(active.permissionMode);
        return this.getPublicStatus();
      }
      writeClaudeConfig(this.providerToClaudeConfig(active));
    }

    this.log('Claude config files synced');
    return this.getPublicStatus();
  }

  syncCodexConfigFiles(): Promise<AiCliGatewayPublicStatus> {
    return this.change(() => this.applyGatewayChange(() => this.syncCodex()));
  }

  private async syncCodex(): Promise<AiCliGatewayPublicStatus> {
    const routeCodex = this.isRouteCodexViaGateway();
    const gatewayStatus = this.gateway.getStatus();
    const mode = resolveManualConfigSyncMode(
      routeCodex,
      Boolean(gatewayStatus.running && gatewayStatus.port)
    );

    if (mode === 'gateway' && gatewayStatus.port) {
      const openaiActive = this.getOpenAiProviderForGateway();
      if (!openaiActive) {
        throw new Error('no_codex_provider');
      }
      await this.projectCodexProviderLive(openaiActive, gatewayStatus.port);
    } else {
      await this.releaseCodexProxyTakeover();
      const active = this.getActiveCodexProvider();
      if (!active) {
        throw new Error('no_codex_provider');
      }
      if (isOfficialSubscriptionProvider(active) && active.apiKind === 'openai') {
        applyCodexOfficialSubscription();
      } else if ((active.apiKind ?? inferApiKindFromBaseUrl(active.baseUrl)) === 'openai') {
        await this.projectCodexProviderLive(active);
      } else {
        throw new Error('no_codex_provider');
      }
    }

    this.log('Codex config files synced');
    return this.getPublicStatus();
  }

  setUsageChangeListener(listener: (() => void) | null): void {
    this.usageChangeListener = listener;
  }

  // ============ Usage tracking ============

  getBudgetStatus(): BudgetStatus | null {
    const saved = this.context.globalState.get<SavedBudget>(BUDGET_STATE_KEY);
    if (!saved || !isUsageBudget(saved)) {
      this.budgetCache = undefined;
      return null;
    }
    // The usage and pricing messages share the same immutable storage snapshots.
    const state = this.context.globalState;
    const records = state.get<StoredUsage>(USAGE_STATE_KEY, []);
    const custom = state.get<ModelPricingMap>(CUSTOM_PRICING_STATE_KEY);
    const remote = state.get<ModelPricingMap>(REMOTE_PRICING_STATE_KEY);
    const now = new Date();
    const day = localDateKey(now);
    const cache = this.budgetCache;
    if (cache && cache.records === records && cache.custom === custom && cache.remote === remote &&
        cache.day === day && cache.status.limitUsd === saved.limitUsd && cache.status.period === saved.period) {
      return cache.status;
    }
    const status = budgetStatus(saved, records, mergeModelPricing(remote ?? {}, custom ?? {}), now);
    this.budgetCache = { records, custom, remote, day, status };
    return status;
  }

  saveBudget(value: unknown): Promise<void> {
    return this.queueUsageWrite(async () => {
      if (value === null) {
        await this.context.globalState.update(BUDGET_STATE_KEY, undefined);
        this.budgetCache = undefined;
        return;
      }
      if (!isUsageBudget(value)) { throw Error('Invalid usage budget'); }
      const saved = this.context.globalState.get<SavedBudget>(BUDGET_STATE_KEY);
      if (saved?.period !== value.period || saved.limitUsd !== value.limitUsd) {
        await this.context.globalState.update(BUDGET_STATE_KEY, { period: value.period, limitUsd: value.limitUsd });
      }
      await this.checkBudget();
    });
  }

  // Run inside the usage queue. A notification failure must never retry a recorded charge.
  private async checkBudget(): Promise<void> {
    try {
      const status = this.getBudgetStatus();
      if (!status?.level) { return; }
      const { cycle, level, period, limitUsd, spent } = status;
      const saved = this.context.globalState.get<SavedBudget>(BUDGET_STATE_KEY);
      if (saved?.notified?.cycle === cycle && saved.notified.level >= level) { return; }
      await this.context.globalState.update(BUDGET_STATE_KEY, { period, limitUsd, notified: { cycle, level } });
      const action = localize('aiCliGateway.budgetOpen');
      const message = localize(level === 100 ? 'aiCliGateway.budgetReached' : 'aiCliGateway.budgetNear',
        localize(period === 'day' ? 'aiCliGateway.budgetDay' : 'aiCliGateway.budgetMonth'),
        formatCost(spent), formatCost(limitUsd));
      void Promise.resolve(vscode.window.showWarningMessage(message, action)).then(choice => {
        if (choice === action) { return vscode.commands.executeCommand('aiSocialScientist.showGatewayUsage'); }
      }).catch(error => this.log(`Budget notification failed: ${error}`));
    } catch (error) {
      this.log(`Budget notification failed: ${error}`);
    }
  }

  private storedUsage(): StoredUsage {
    return this.context.globalState.get<StoredUsage>(USAGE_STATE_KEY, []);
  }

  private addUsageRecord(record: TokenUsageRecord): void {
    this.sessionUsage.push(record);
    this.usageRetries = 0;
    this.scheduleUsageWrite(300);
  }

  private scheduleUsageWrite(delay: number): void {
    if (!this.usagePersistTimer) {
      this.usagePersistTimer = setTimeout(() => {
        this.usagePersistTimer = undefined;
        void this.persistUsage().then(() => {
          this.usageChangeListener?.();
        });
      }, delay);
    }
  }

  private queueUsageWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.usageWriteQueue.then(operation);
    // Propagate failures to this caller without poisoning later operations.
    this.usageWriteQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  syncSessionUsage(): Promise<number> {
    const enabled = enabledAgents(this.context.globalState);
    if (!enabled.length) { return Promise.resolve(0); }
    if (!this.sessionRefresh) {
      this.sessionRefresh = this.refreshSessionUsage(enabled)
        .finally(() => { this.sessionRefresh = undefined; });
    }
    return this.sessionRefresh;
  }

  private async refreshSessionUsage(enabled: ReturnType<typeof enabledAgents>): Promise<number> {
    await this.persistUsage();
    const cursor = readHistory(this.storedUsage()).cursor ?? {
      claude: this.context.globalState.get<Record<string, number>>('aiCliGateway.claudeSessionUsageCursor'),
    };
    // Keep disk reads outside the write queue so proxy requests can finish.
    const result = await scanSessionUsage(cursor, enabled, this.context.globalStorageUri.fsPath);
    return this.queueUsageWrite(async () => {
      const history = readHistory(this.storedUsage());
      const { clearedAt } = history;
      const records = clearedAt === undefined ? result.records
        : result.records.filter(record => Date.parse(record.ts) > clearedAt);
      if (!records.length && isDeepStrictEqual(cursor, result.cursor)) { return 0; }
      // Advance the cursor and the ledger in a single commit, including skipped rows after clear.
      const updated = records.length ? appendUsage(history, records, true) : history;
      await this.context.globalState.update(USAGE_STATE_KEY, { ...updated, cursor: result.cursor });
      if (records.length) { await this.checkBudget(); }
      return records.length;
    });
  }

  getSessionUsage(): TokenUsageRecord[] {
    return this.sessionUsage;
  }

  getPersistedUsage(): Promise<TokenUsageRecord[]> {
    return this.queueUsageWrite(async () => readHistory(this.storedUsage()).records);
  }

  persistUsage(): Promise<void> {
    const buffer = this.sessionUsage;
    return this.queueUsageWrite(async () => {
      if (!buffer.length) {
        return;
      }
      const pending = buffer.splice(0);
      try {
        const merged = appendUsage(this.storedUsage(), pending);
        await this.context.globalState.update(USAGE_STATE_KEY, merged);
        await this.checkBudget();
      } catch {
        buffer.unshift(...pending);
        if (buffer === this.sessionUsage && !this.disposed && this.usageRetries < 3) {
          this.scheduleUsageWrite(1000 * 2 ** this.usageRetries++);
        }
      }
    });
  }

  clearPersistedUsage(): Promise<void> {
    this.gateway?.clearRecentRoutes?.();
    if (this.usagePersistTimer) {
      clearTimeout(this.usagePersistTimer);
      this.usagePersistTimer = undefined;
    }
    // Detach synchronously. Writes already queued can only restore into the old
    // buffer, while requests arriving during clear belong to the new one.
    const clearedAt = Date.now();
    const previous = this.sessionUsage;
    const next: TokenUsageRecord[] = [];
    this.sessionUsage = next;
    return this.queueUsageWrite(async () => {
      try {
        // 会话文件可能尚未扫描。跨重启保留清空时间，避免下次扫描恢复旧账单。
        await this.context.globalState.update(USAGE_STATE_KEY, { ...readHistory([]), cursor: readHistory(this.storedUsage()).cursor, clearedAt });
        this.budgetCache = undefined;
      } catch (error) {
        next.unshift(...previous);
        throw error;
      }
      const budget = this.context.globalState.get<SavedBudget>(BUDGET_STATE_KEY);
      if (budget?.notified) {
        await this.context.globalState.update(BUDGET_STATE_KEY, { period: budget.period, limitUsd: budget.limitUsd });
      }
    });
  }

  // ============ Custom pricing ============

  getCustomPricing(): ModelPricingMap {
    return this.context.globalState.get<ModelPricingMap>(CUSTOM_PRICING_STATE_KEY) ?? {};
  }

  getFiblabPricing(): ModelPricingMap | undefined {
    return this.context.globalState.get<ModelPricingMap>(FIBLAB_PRICING_STATE_KEY);
  }

  getRemotePricing(): ModelPricingMap {
    return this.context.globalState.get<ModelPricingMap>(REMOTE_PRICING_STATE_KEY) ?? {};
  }

  getConfiguredPricingModelIds(): string[] {
    const ids = new Set<string>();
    for (const provider of this.getProviders()) {
      for (const modelId of [
        provider.model,
        provider.codexModel,
        provider.sonnetModel,
        provider.opusModel,
        provider.fableModel,
        provider.haikuModel,
      ]) {
        if (modelId?.trim()) {
          ids.add(modelId.trim());
        }
      }
    }
    return [...ids];
  }

  private getObservedPricingModelIds(): string[] {
    const ids = new Set(this.getConfiguredPricingModelIds());
    for (const record of this.sessionUsage) {
      if (record.model?.trim()) {
        ids.add(record.model.trim());
      }
    }
    const history = readHistory(this.storedUsage());
    for (const row of history.totals) { ids.add(row.model); }
    for (const [, , , model] of history.claude) { ids.add(model); }
    for (const record of history.records) {
      if (record.model?.trim()) {
        ids.add(record.model.trim());
      }
    }
    return [...ids];
  }

  getPricingSources(): readonly string[] | undefined {
    return this.pricingSources;
  }

  async refreshObservedRemotePricing(force = false): Promise<ModelPricingMap> {
    if (this.pricingRefresh) {
      return this.pricingRefresh;
    }
    this.pricingRefresh = Promise.all([this.refreshPublicPricing(force), this.refreshFiblabPricing(force)])
      .then(([prices]) => prices)
      .finally(() => { this.pricingRefresh = undefined; });
    return this.pricingRefresh;
  }

  private async refreshFiblabPricing(force: boolean): Promise<void> {
    if (!this.providersCache.some(p => isFiblabUpstream(p.baseUrl))) { return; }
    const now = Date.now();
    const state = this.context.globalState;
    if (!force && (now < this.fiblabRetryAt || now < state.get<number>(FIBLAB_PRICING_EXPIRES_AT_STATE_KEY, 0))) {
      return;
    }
    try {
      const prices = await fetchFiblabPricing(this.getOutboundProxy());
      if (!Object.keys(prices).length) { throw new Error('Empty Fiblab price list'); }
      await state.update(FIBLAB_PRICING_STATE_KEY, prices);
      await state.update(FIBLAB_PRICING_EXPIRES_AT_STATE_KEY, now + REMOTE_PRICING_TTL_MS);
      this.fiblabRetryAt = 0;
    } catch {
      this.fiblabRetryAt = now + REMOTE_PRICING_RETRY_MS;
      this.log('Fiblab pricing unavailable, keeping cached rates');
    }
  }

  private async refreshPublicPricing(force: boolean): Promise<ModelPricingMap> {
    const cached = this.getRemotePricing();
    const now = Date.now();
    if (!force && now < this.pricingRetryAt) {
      return cached;
    }
    const observed = this.getObservedPricingModelIds();
    if (!observed.length && !force) {
      return cached;
    }
    const expiresAt = this.context.globalState.get<number>(REMOTE_PRICING_EXPIRES_AT_STATE_KEY, 0);
    const fresh = !force && now < expiresAt;
    const missing = fresh ? observed.filter(id => !Object.prototype.hasOwnProperty.call(cached, id)) : observed;
    if (!missing.length && !force) {
      return cached;
    }
    const prices = await this.fetchObservedPricing(missing, cached, fresh ? this.pricingCatalog : undefined);
    if (prices !== cached) { await this.queueUsageWrite(() => this.checkBudget()); }
    return prices;
  }

  private async fetchObservedPricing(
    missing: string[], cached: ModelPricingMap, catalog?: ModelPricingMap
  ): Promise<ModelPricingMap> {
    try {
      // Keep the downloaded catalog in memory for the same TTL. Newly observed
      // models, including misses, do not require another pair of network calls.
      if (catalog) {
        const additional = selectObservedRemotePricing(catalog, missing);
        if (!Object.keys(additional).length) {
          return cached;
        }
        const next = { ...cached, ...additional };
        await this.context.globalState.update(REMOTE_PRICING_STATE_KEY, next);
        return next;
      }
      const remote = await fetchRemoteGatewayPricing(this.getOutboundProxy());
      this.pricingSources = remote.sources;
      if (!remote.sources.length) {
        throw new Error('No remote pricing source available');
      }
      const selected = selectObservedRemotePricing(remote.pricing, this.getObservedPricingModelIds());
      // A partial response cannot tell whether the missing source dropped a model.
      const complete = remote.sources.length === 2;
      const next = complete ? selected : { ...cached, ...selected };
      const ttl = complete ? REMOTE_PRICING_TTL_MS : PARTIAL_PRICING_TTL_MS;
      await this.context.globalState.update(REMOTE_PRICING_STATE_KEY, next);
      await this.context.globalState.update(REMOTE_PRICING_EXPIRES_AT_STATE_KEY, Date.now() + ttl);
      this.pricingCatalog = remote.pricing;
      this.pricingRetryAt = 0;
      this.log(
        `Pricing cache refreshed from ${remote.sources.join(', ')}: ${Object.keys(selected).length} model(s)`
      );
      return next;
    } catch (error) {
      this.pricingSources = [];
      this.pricingRetryAt = Date.now() + REMOTE_PRICING_RETRY_MS;
      this.log(`Pricing cache refresh skipped: ${error instanceof Error ? error.message : String(error)}`);
      return cached;
    }
  }

  async saveCustomPricing(pricing: ModelPricingMap): Promise<void> {
    await this.context.globalState.update(CUSTOM_PRICING_STATE_KEY, pricing);
    await this.queueUsageWrite(() => this.checkBudget());
  }

  // ============ Failover config ============

  private failoverSettings(): Record<'claude' | 'codex', boolean> {
    const saved = this.context.globalState.get<boolean | Record<'claude' | 'codex', boolean>>(FAILOVER_ENABLED_STATE_KEY, false);
    return typeof saved === 'boolean' ? { claude: saved, codex: saved } : saved;
  }

  async setFailoverEnabled(role: 'claude' | 'codex', enabled: boolean): Promise<void> {
    await this.context.globalState.update(FAILOVER_ENABLED_STATE_KEY, { ...this.failoverSettings(), [role]: enabled });
    this.syncGatewayUpstreams();
  }

  async queryProviderUsageById(providerId: string, force = false): Promise<ProviderUsageResult> {
    await this.initialize();
    const provider = providerId === CODEX_ACCOUNT_ID ? {
      id: CODEX_ACCOUNT_ID, baseUrl: OFFICIAL_OPENAI_BASE_URL, authMode: 'subscription' as const,
      apiKind: 'openai' as const, apiKey: '', usageQuery: undefined, authHeaderMode: undefined,
    } : this.providersCache.find(p => p.id === providerId);
    if (!provider) { return { ok: false, error: 'query_failed' }; }
    const apiKind = provider.apiKind ?? inferApiKindFromBaseUrl(provider.baseUrl);
    const authMode = inferProviderAuthMode({ ...provider, apiKind });
    const codex = authMode === 'subscription' && apiKind === 'openai';
    const options = { apiKind, authMode, usageQuery: provider.usageQuery,
      authHeaderMode: provider.authHeaderMode, proxy: this.getOutboundProxy(),
      proxyEnv: codex ? this.buildOutboundProxyEnv() : undefined };
    const login = codex ? this.codexLoginEpoch : undefined;
    const fingerprint = providerUsageCacheKey(this.providerUsageCacheSecret, [provider.apiKey, login],
      [codex ? CODEX_ACCOUNT_ID : provider.id, provider.baseUrl, options]);
    return this.providerUsageCache.query(fingerprint, () => queryProviderUsage(provider.baseUrl, provider.apiKey, options), force);
  }

  private gatewayRoutes() {
    const settings = this.failoverSettings();
    const forClient = (role: 'claude' | 'codex', active?: AiCliProviderConfig) => {
      if (!active) { return []; }
      const backups = settings[role] ? backupOptions(this.providersCache, role).selected.slice(0, MAX_BACKUPS) : [];
      return [active, ...backups].map(p => this.providerToGatewayUpstream(p));
    };
    return {
      claude: this.isRouteClaudeViaGateway() ? forClient('claude', this.getAnthropicProviderForGateway()) : [],
      codex: this.isRouteCodexViaGateway() ? forClient('codex', this.getOpenAiProviderForGateway()) : [],
    };
  }

  private syncGatewayUpstreams(): void {
    if (this.gateway.getStatus().running) { this.gateway.configureRoutes(this.gatewayRoutes()); }
  }

  private log(message: string): void {
    appendSharedOutputLine(OUTPUT_CHANNEL_GATEWAY, `${new Date().toISOString()} [gateway] ${message}`);
  }
}
