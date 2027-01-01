import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { requestJson } from './httpClient';
import type {
  ConfigValues,
  ImportedModelOptions,
  ImportedModelDefaults,
  EasyPaperConfigValues,
} from '../webview/configPage/types';
import {
  buildGatewayProviderFromWebImport,
  selectModel,
  type WebImportGatewayProviderDraft,
} from './webConfigGatewayImport';

const DEFAULT_CASDOOR_ISSUER = 'https://login.fiblab.net';
const DEFAULT_WEB_BASE_URL = 'https://agentsociety2.fiblab.net';
const DEFAULT_CLIENT_ID = '7ffcbfe4ae0fcb2c0d63';
const LEGACY_AUTH = path.join(os.homedir(), '.fiblab', 'agentsociety2-auth.json');
const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
const TOKEN_EXPIRY_SKEW_MS = 60_000;

function checkEndpoint(value: string): void {
  const url = new URL(value);
  if (url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('服务地址不能包含凭据、查询参数或片段。');
  }
  if (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('请使用 HTTPS 地址或本机服务。');
  }
}

interface AuthCache {
  issuer: string;
  webBaseUrl: string;
  clientId: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scope?: string;
  savedAt: number;
}

interface OidcMetadata {
  device_authorization_endpoint?: string;
  token_endpoint?: string;
}

interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval?: number;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface UserResponse {
  id?: string;
  approval_status?: 'PENDING' | 'APPROVED' | 'REJECTED';
  litellm_api_key?: string | null;
  litellm_api_base?: string | null;
  search_api_url?: string | null;
  search_api_key?: string | null;
}

interface LiteLLMStatus {
  api_base?: string | null;
  models?: string[];
}

interface ModelPricing {
  name: string;
  interface?: string;
  available?: boolean;
  mode?: string;
  capabilities?: { chat?: boolean; vision?: boolean; embedding?: boolean };
}

interface ModelPricingResponse {
  data?: ModelPricing[];
  defaults?: Partial<ImportedModelDefaults>;
}

export interface DeviceAuthStarted {
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
  interval: number;
}

export interface ImportedWebConfig {
  config: Partial<ConfigValues>;
  easyPaperConfig: EasyPaperConfigValues;
  gatewayProvider: WebImportGatewayProviderDraft;
  modelOptions: ImportedModelOptions;
  substituted: boolean;
}

export interface ImportCallbacks {
  onDeviceAuthStarted?: (info: DeviceAuthStarted) => void | Promise<void>;
  onPolling?: () => void | Promise<void>;
}

export class AgentsocietyWebConfigService {
  private readonly issuer: string;
  private readonly webBaseUrl: string;
  private readonly clientId: string;
  private readonly scope: string;
  private cancelled = false;

  constructor(private readonly secrets: vscode.SecretStorage) {
    const cfg = vscode.workspace.getConfiguration('aiSocialScientist.webConfigImport');
    this.issuer = this.trimTrailingSlash(cfg.get<string>('casdoorIssuer') || DEFAULT_CASDOOR_ISSUER);
    this.webBaseUrl = this.trimTrailingSlash(cfg.get<string>('webBaseUrl') || DEFAULT_WEB_BASE_URL);
    this.clientId = cfg.get<string>('clientId') || DEFAULT_CLIENT_ID;
    this.scope = cfg.get<string>('scope') || 'openid profile email offline_access';
  }

  cancel(): void {
    this.cancelled = true;
  }

  async importConfig(callbacks: ImportCallbacks = {}): Promise<ImportedWebConfig> {
    this.cancelled = false;
    checkEndpoint(this.webBaseUrl);
    checkEndpoint(this.issuer);
    const accessToken = await this.getAccessToken(callbacks);
    this.throwIfCancelled();
    const user = await this.getApi<UserResponse>('/api/users/me', accessToken);

    if (user.approval_status && user.approval_status !== 'APPROVED') {
      throw new Error(`当前账号状态为 ${user.approval_status}，审批通过后才能导入 LiteLLM 配置。`);
    }
    if (!user.litellm_api_key) {
      throw new Error('当前账号尚未分配 LiteLLM API Key。');
    }

    const [litellm, pricing] = await Promise.all([
      this.getApi<LiteLLMStatus>('/api/users/me/litellm', accessToken),
      this.getApi<ModelPricingResponse>('/api/users/models/pricing', accessToken),
    ]);

    return this.buildImportedConfig(user, litellm, pricing);
  }

  private async getAccessToken(callbacks: ImportCallbacks): Promise<string> {
    const cached = await this.readCache();
    if (cached && this.isAccessTokenUsable(cached)) { return cached.accessToken; }
    const metadata = await this.getMetadata();
    this.throwIfCancelled();
    if (cached?.refreshToken && metadata.token_endpoint) {
      const refreshed = await this.refreshToken(metadata.token_endpoint, cached.refreshToken).catch(() => null);
      this.throwIfCancelled();
      if (refreshed) {
        await this.writeCache(refreshed);
        return refreshed.accessToken;
      }
    }
    const authenticated = await this.deviceFlow(metadata, callbacks, 1);
    this.throwIfCancelled();
    await this.writeCache(authenticated);
    return authenticated.accessToken;
  }

  private async getMetadata(): Promise<OidcMetadata> {
    const response = await requestJson<OidcMetadata>(`${this.issuer}/.well-known/openid-configuration`, {
      timeoutMs: 15_000,
      redirect: 'error',
    });
    if (!response.ok) {
      throw new Error(`读取 Casdoor OIDC 配置失败（HTTP ${response.status}）。`);
    }
    const deviceEndpoint = response.data.device_authorization_endpoint || `${this.issuer}/api/login/oauth/device/code`;
    const tokenEndpoint = response.data.token_endpoint;
    checkEndpoint(deviceEndpoint);
    if (tokenEndpoint) { checkEndpoint(tokenEndpoint); }
    return {
      device_authorization_endpoint: this.checkIssuerUrl(deviceEndpoint),
      token_endpoint: tokenEndpoint ? this.checkIssuerUrl(tokenEndpoint) : undefined,
    };
  }

  private async deviceFlow(metadata: OidcMetadata, callbacks: ImportCallbacks, remainingRestarts: number): Promise<AuthCache> {
    if (!metadata.device_authorization_endpoint || !metadata.token_endpoint) {
      throw new Error('Casdoor OIDC 配置缺少 Device Flow 端点。');
    }

    const device = await this.postForm<DeviceCodeResponse>(metadata.device_authorization_endpoint, {
      client_id: this.clientId,
      scope: this.scope,
    });
    const interval = Math.max(device.interval ?? 5, 1);
    const verificationUri = this.checkIssuerUrl(device.verification_uri);
    const verificationUriComplete = device.verification_uri_complete
      ? this.checkIssuerUrl(device.verification_uri_complete)
      : undefined;
    await callbacks.onDeviceAuthStarted?.({
      userCode: device.user_code,
      verificationUri,
      verificationUriComplete,
      expiresIn: device.expires_in,
      interval,
    });

    const expiresAt = Date.now() + device.expires_in * 1000;
    let pollIntervalMs = interval * 1000;
    while (Date.now() < expiresAt) {
      this.throwIfCancelled();
      await this.wait(pollIntervalMs);
      this.throwIfCancelled();
      await callbacks.onPolling?.();
      const token = await this.postFormRaw<TokenResponse>(metadata.token_endpoint, {
        grant_type: DEVICE_GRANT_TYPE,
        client_id: this.clientId,
        device_code: device.device_code,
      });
      if (token.ok && token.data.access_token) {
        return this.toCache(token.data);
      }
      const error = token.data?.error;
      if (error === 'authorization_pending') {
        continue;
      }
      if (error === 'slow_down') {
        pollIntervalMs += 5_000;
        continue;
      }
      if (error === 'expired_token') {
        return this.restartDeviceFlow(metadata, callbacks, remainingRestarts);
      }
      throw new Error(token.data?.error_description || error || `Device Flow 失败（HTTP ${token.status}）。`);
    }
    return this.restartDeviceFlow(metadata, callbacks, remainingRestarts);
  }

  private async restartDeviceFlow(
    metadata: OidcMetadata,
    callbacks: ImportCallbacks,
    remainingRestarts: number
  ): Promise<AuthCache> {
    if (remainingRestarts <= 0) {
      throw new Error('Device Code 已过期，请重新导入。');
    }
    this.throwIfCancelled();
    return this.deviceFlow(metadata, callbacks, remainingRestarts - 1);
  }

  private async refreshToken(tokenEndpoint: string, refreshToken: string): Promise<AuthCache> {
    const token = await this.postForm<TokenResponse>(tokenEndpoint, {
      grant_type: 'refresh_token',
      client_id: this.clientId,
      refresh_token: refreshToken,
    });
    if (!token.access_token) {
      throw new Error(token.error_description || token.error || '刷新登录凭据失败。');
    }
    return this.toCache(token, refreshToken);
  }

  private async getApi<T>(apiPath: string, accessToken: string): Promise<T> {
    const response = await requestJson<T>(`${this.webBaseUrl}${apiPath}`, {
      headers: { Authorization: `Bearer ${accessToken}` }, redirect: 'manual',
      timeoutMs: 30_000,
    });
    if (response.status === 401 && apiPath === '/api/users/me') {
      // A later sign-in in another window must survive this failed request.
      const saved = await this.secrets.get(this.secretKey);
      if (saved && JSON.parse(saved).accessToken === accessToken) {
        await this.secrets.delete(this.secretKey);
      }
      throw new Error('登录已失效，请重新登录。');
    }
    if (!response.ok) {
      throw new Error(`请求 ${apiPath} 失败（HTTP ${response.status}）。`);
    }
    return response.data;
  }

  private buildImportedConfig(
    user: UserResponse,
    litellm: LiteLLMStatus,
    pricing: ModelPricingResponse
  ): ImportedWebConfig {
    const visible = new Set(litellm.models);
    const models = (pricing.data ?? []).filter(m => m.name && visible.has(m.name) && m.available !== false);
    const embedding = (m: ModelPricing) => m.mode === 'embedding' || m.capabilities?.embedding === true;
    const chat = models.filter(m => !embedding(m) && (m.capabilities?.chat ?? m.mode === 'chat'));
    const names = (items: ModelPricing[]) => [...new Set(items.map(m => m.name))];
    const modelOptions = {
      openaiCompatible: names(chat),
      claudeCode: names(chat.filter(m => m.interface === 'claude_code')),
      embedding: names(models.filter(embedding)),
      vision: names(chat.filter(m => m.capabilities?.vision)),
    };
    if (!chat.length) { throw new Error('当前账号没有可用的对话模型，请检查网关授权。'); }
    const defaults = pricing.defaults ?? {};
    const rawBase = user.litellm_api_base || litellm.api_base || '';
    const apiKey = user.litellm_api_key?.trim();
    if (!rawBase.trim() || !apiKey) { throw new Error('AgentSociety Web 未返回网关地址或密钥。'); }
    checkEndpoint(rawBase);
    const root = this.trimTrailingSlash(rawBase).replace(/\/v1$/, '');
    const apiBase = root + '/v1';
    const searchUrl = user.search_api_url || root + '/mcp';
    checkEndpoint(searchUrl);
    const simulation = selectModel(modelOptions.openaiCompatible, defaults.simulation);
    const coder = selectModel(modelOptions.openaiCompatible, defaults.coder, simulation);
    const paper = selectModel(modelOptions.openaiCompatible, defaults.easyPaperLlm, simulation);
    const vision = defaults.easyPaperVlm && modelOptions.vision.includes(defaults.easyPaperVlm) ? defaults.easyPaperVlm : '';
    // A different embedding model can change index dimensions. Never substitute one silently.
    const vector = defaults.embedding && modelOptions.embedding.includes(defaults.embedding) ? defaults.embedding : '';
    const dims = defaults.embeddingDims;
    const useVector = vector && dims && Number.isInteger(dims) && dims > 0 && dims <= 65536;
    const gatewayProvider = buildGatewayProviderFromWebImport(apiKey, apiBase, modelOptions, defaults);
    // Keep a stable account reference when the browser's SecretStorage is empty.
    if (user.id) {
      gatewayProvider.webAccountRef = createHash('sha256')
        .update(JSON.stringify([this.webBaseUrl, user.id])).digest('hex');
    }
    const substituted = !defaults.simulation || !defaults.codex || !defaults.claudeCode || [
      [defaults.simulation, simulation], [defaults.coder, coder], [defaults.easyPaperLlm, paper],
      [defaults.easyPaperVlm, vision], [defaults.embedding, useVector ? vector : ''], [defaults.codex, gatewayProvider.codexModel],
      [defaults.claudeCode, gatewayProvider.model], [defaults.claudeCodeSonnet, gatewayProvider.sonnetModel],
      [defaults.claudeCodeOpus, gatewayProvider.opusModel], [defaults.claudeCodeHaiku, gatewayProvider.haikuModel],
      [defaults.claudeCodeFable, gatewayProvider.fableModel],
    ].some(([preferred, selected]) => preferred && preferred !== selected);
    return {
      config: {
        llmApiKey: apiKey, llmApiBase: apiBase, llmModel: simulation, llmApiType: 'openai',
        coderLlmApiKey: '', coderLlmApiBase: '', coderLlmModel: coder, coderLlmApiType: '',
        ...(useVector ? {
          embeddingApiKey: '', embeddingApiBase: '', embeddingModel: vector, embeddingDims: dims,
        } : {}),
        literatureSearchMcpUrl: this.trimTrailingSlash(searchUrl) + '/',
        literatureSearchApiKey: user.search_api_key || apiKey,
      },
      easyPaperConfig: {
        llmModelName: paper, llmApiKey: apiKey, llmBaseUrl: apiBase,
        vlmEnabled: !!vision, vlmProvider: 'openai', vlmModel: vision,
        vlmApiKey: vision ? apiKey : '', vlmBaseUrl: vision ? apiBase : '',
      },
      gatewayProvider, modelOptions, substituted,
    };
  }

  private toCache(token: TokenResponse, fallbackRefreshToken?: string): AuthCache {
    return {
      issuer: this.issuer,
      webBaseUrl: this.webBaseUrl,
      clientId: this.clientId,
      accessToken: token.access_token || '',
      refreshToken: token.refresh_token || fallbackRefreshToken,
      expiresAt: token.expires_in ? Date.now() + token.expires_in * 1000 : undefined,
      scope: token.scope || this.scope,
      savedAt: Date.now(),
    };
  }

  private get secretKey(): string {
    return `agentSociety.webAuth:${this.issuer}:${this.clientId}:${this.webBaseUrl}`;
  }

  async hasLogin(): Promise<boolean> {
    return Boolean(await this.secrets.get(this.secretKey));
  }

  private async readCache(): Promise<AuthCache | null> {
    const stored = await this.secrets.get(this.secretKey);
    if (stored) {
      const cache: AuthCache = JSON.parse(stored);
      return this.cacheMatches(cache) ? cache : null;
    }
    if (!fs.existsSync(LEGACY_AUTH)) { return null; }
    const raw = fs.readFileSync(LEGACY_AUTH, 'utf8');
    let cached: AuthCache;
    try { cached = JSON.parse(raw); } catch { return null; }
    if (!cached?.accessToken || !this.cacheMatches(cached)) { return null; }
    await this.writeCache(cached);
    if (await this.secrets.get(this.secretKey) !== JSON.stringify(cached)) {
      throw new Error('无法确认 VS Code 凭据存储已写入，原登录文件已保留。');
    }
    if (fs.existsSync(LEGACY_AUTH) && fs.readFileSync(LEGACY_AUTH, 'utf8') === raw) {
      fs.rmSync(LEGACY_AUTH, { force: true });
    }
    return cached;
  }

  private async writeCache(cache: AuthCache): Promise<void> {
    await this.secrets.store(this.secretKey, JSON.stringify(cache));
  }

  private cacheMatches(cache: AuthCache): boolean {
    return cache.issuer === this.issuer && cache.webBaseUrl === this.webBaseUrl && cache.clientId === this.clientId;
  }

  private isAccessTokenUsable(cache: AuthCache): boolean {
    return Boolean(cache.accessToken && (!cache.expiresAt || cache.expiresAt - TOKEN_EXPIRY_SKEW_MS > Date.now()));
  }

  private async postForm<T>(url: string, body: Record<string, string>): Promise<T> {
    const response = await this.postFormRaw<T>(url, body);
    if (!response.ok) {
      const data = response.data as TokenResponse;
      throw new Error(data?.error_description || data?.error || `请求失败（HTTP ${response.status}）。`);
    }
    return response.data;
  }

  private async postFormRaw<T>(url: string, body: Record<string, string>): Promise<{ ok: boolean; status: number; data: T }> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let data: T;
    try {
      data = text ? JSON.parse(text) as T : ({} as T);
    } catch {
      throw new Error(`登录服务返回格式错误（HTTP ${response.status}）。`);
    }
    return { ok: response.ok, status: response.status, data };
  }

  private async wait(ms: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  private throwIfCancelled(): void {
    if (this.cancelled) {
      throw new Error('已取消 AgentSociety Web 导入。');
    }
  }

  private trimTrailingSlash(value: string): string {
    return value.trim().replace(/\/+$/, '');
  }

  private checkIssuerUrl(value: string): string {
    const url = new URL(value);
    if (url.origin !== new URL(this.issuer).origin || url.username || url.password) {
      throw new Error('设备授权地址必须与 Casdoor 服务地址匹配，且不能包含凭据。');
    }
    return url.toString();
  }
}
