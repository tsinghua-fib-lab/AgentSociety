import { literatureGatewayHeaders, mcpJsonRpc, mcpSessionHeaders, normalizeMcpHttpEndpoint } from './services/mcpClient';
/**
 * 配置页视图提供者 (Config Page View Provider)
 *
 * 在首次启动时或用户手动打开时显示配置页，引导用户填写 LLM API 密钥等必要配置，
 * 避免让用户去 Settings 页面编写 JSON 配置。
 *
 * 模型连接保存在工作区的 .env 文件中。后端自动启动使用 VS Code 设置。
 *
 * 关联文件：
 * - @extension/src/extension.ts - 主入口，注册命令 'aiSocialScientist.openConfigPage'
 * - @extension/src/envManager.ts - .env文件读写管理
 * - @extension/src/services/llmValidator.ts - LLM配置验证服务
 * - @extension/src/services/backendManager.ts - 后端服务管理（配置保存后启动）
 * - @extension/src/webview/configPage/ - 前端React组件 (编译后为configPage.js)
 *
 * 后端API：
 * - @packages/agentsociety2/agentsociety2/backend/app.py - FastAPI后端
 */

import { parseSamplingTemperature } from './shared/samplingTemperature';
import * as vscode from 'vscode';
import { currentTheme, syncWebviewTheme } from './webviewTheme';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CLAUDE_SETTINGS_PATH,
  detectClaudeCli,
  isClaudeCodeEnvCustomized,
  readClaudeConfig,
  writeClaudeConfig,
} from './services/claudeCodeSettings';
import { fetchProviderModels } from './services/providerModels';
import { CodexDeviceLogin, type CodexDeviceLoginState } from './services/codexDeviceLogin';
import { inferApiKindFromBaseUrl } from './aiCli/officialEndpoints';
import type { AiCliGatewayManager, AiCliProviderConfig } from './services/aiCliGatewayManager';
import type { ClaudeCodeConfigValues } from './webview/configPage/claudeCodeTypes';
import type { WebImportGatewayProviderDraft } from './services/webConfigGatewayImport';
import { getCurrentLanguageCode, localize, syncWebviewLanguage } from './i18n';
import type { BackendStatus, ConfigValues, WorkspaceInfo, EasyPaperConfigValues } from './webview/configPage/types';
import { EnvManager } from './envManager';
import { LLMValidator, PythonValidator, LLMType } from './services/llmValidator';
import { fetchCompat, createTimeoutSignal } from './shared/fetchCompat';
import { CONFIG_PAGE_API_VALIDATE_TIMEOUT_MS } from './services/validateTimeouts';
import { AgentsocietyWebConfigService } from './services/agentsocietyWebConfig';
import type { ConfigHealthStatusBar } from './services/configHealthStatus';
import {
  discoverPythonEnvironments,
  resolveAgentsocietyPython,
} from './services/agentsocietyPythonResolver';
import { modelValidationInput } from './shared/defaultModelConfig';
import { ONBOARDING_KEYS, hasValidatedModel, validationDigest } from './onboardingState';
import {
  readEasyPaperConfig,
  writeEasyPaperConfig,
} from './services/easyPaperWorkspaceConfig';

const fetch = fetchCompat as unknown as typeof globalThis.fetch;

const DEFAULT_LLM_API_BASE = 'https://api.openai.com/v1';
const DEFAULT_LLM_MODEL = 'gpt-5.5';

export class ConfigPageViewProvider {
  public static currentPanel: ConfigPageViewProvider | undefined;
  private static gatewayManager: AiCliGatewayManager | null = null;
  private static configHealthStatus: ConfigHealthStatusBar | null = null;
  private validationRevision = 0;
  private static readonly viewType = 'aiSocialScientistConfigPage';

  public static attachGatewayManager(manager: AiCliGatewayManager): void {
    ConfigPageViewProvider.gatewayManager = manager;
    manager.setUsageChangeListener(() => {
      void ConfigPageViewProvider.currentPanel?._pushGatewayUsageData();
    });
  }

  public static attachConfigHealthStatus(status: ConfigHealthStatusBar): void {
    ConfigPageViewProvider.configHealthStatus = status;
  }

  public static getOutboundProxyEnv(): Record<string, string> | undefined {
    return ConfigPageViewProvider.gatewayManager?.buildOutboundProxyEnv();
  }

  private readonly _panel: vscode.WebviewPanel;
  private readonly _extensionPath: string;
  private readonly _context: vscode.ExtensionContext;
  private readonly _envManager: EnvManager;
  private readonly _codexDeviceLogin: CodexDeviceLogin;
  private _webConfigImport: AgentsocietyWebConfigService | undefined;
  private _pendingImportedGateway: WebImportGatewayProviderDraft | undefined;
  private _disposables: vscode.Disposable[] = [];

  private _webviewReady = false;
  private _pendingNavigation?: { command: 'showGatewayUsage' | 'openSetupWizard' } | { command: 'navigateAdvanced'; tab: string };

  public static showSetupWizard(context: vscode.ExtensionContext): void {
    ConfigPageViewProvider.createOrShow(context, vscode.ViewColumn.Beside);
    ConfigPageViewProvider.currentPanel?._navigate({ command: 'openSetupWizard' });
  }

  public static showGatewayUsage(context: vscode.ExtensionContext): void {
    ConfigPageViewProvider.createOrShow(context, vscode.ViewColumn.Beside);
    ConfigPageViewProvider.currentPanel?._navigate({ command: 'showGatewayUsage' });
  }

  private _navigate(target: NonNullable<ConfigPageViewProvider['_pendingNavigation']>): void {
    if (this._webviewReady) {
      void this._panel.webview.postMessage(target);
    } else {
      this._pendingNavigation = target;
    }
  }

  public static createOrShow(
    context: vscode.ExtensionContext,
    viewColumn: vscode.ViewColumn = vscode.ViewColumn.One
  ): void {
    if (ConfigPageViewProvider.currentPanel) {
      ConfigPageViewProvider.currentPanel._panel.reveal(viewColumn);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      ConfigPageViewProvider.viewType,
      localize('configPage.title'),
      viewColumn,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.file(path.join(context.extensionPath, 'out', 'webview'))
        ]
      }
    );

    ConfigPageViewProvider.currentPanel = new ConfigPageViewProvider(panel, context);
  }

  private constructor(
    panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext
  ) {
    this._panel = panel;
    this._context = context;
    this._extensionPath = context.extensionPath;
    this._envManager = new EnvManager();
    this._codexDeviceLogin = new CodexDeviceLogin(
      (state) => { void this._handleCodexDeviceLoginState(state); },
      String(context.extension.packageJSON.version)
    );

    syncWebviewTheme(this._panel);
    syncWebviewLanguage(this._panel, () => localize('configPage.title'));
    this._panel.webview.html = this._getHtmlForWebview(this._panel.webview);

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
    this._panel.onDidChangeViewState(
      ({ webviewPanel }) => {
        void webviewPanel.webview.postMessage({
          command: 'configPageVisibility',
          visible: webviewPanel.visible,
        });
      },
      null,
      this._disposables
    );

    this._disposables.push(vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('aiSocialScientist.backend.autoStart')) {
        this._postAutoStart();
      }
    }));

    this._panel.webview.onDidReceiveMessage(
      async (message: {
        command: string;
        action?: string;
        config?: Partial<ConfigValues> | ClaudeCodeConfigValues;
        llmType?: string;
        url?: string;
        baseUrl?: string;
        apiKey?: string;
        enabled?: boolean;
        routeTarget?: 'claude' | 'codex';
        providerId?: string;
        requestId?: number;
        role?: 'claude' | 'codex';
        provider?: unknown;
        apiKind?: 'anthropic' | 'openai';
        pricing?: Record<string, unknown>;
        budget?: unknown;
        dismissed?: boolean;
        username?: string;
        password?: string;
        settings?: Record<string, boolean>;
        fingerprint?: string;
        force?: boolean;
        guided?: boolean;
        applyClaude?: boolean;
        applyCodex?: boolean;
      }) => {
        switch (message.command) {
          case 'selectColorTheme':
            await vscode.commands.executeCommand('aiSocialScientist.selectColorTheme');
            break;
          case 'requestConfig':
            this._webviewReady = true;
            if (this._pendingNavigation) {
              void this._panel.webview.postMessage(this._pendingNavigation);
              this._pendingNavigation = undefined;
            }
            await this._sendInitialConfig();
            await this._panel.webview.postMessage({
              command: 'configPageVisibility',
              visible: this._panel.visible,
            });
            break;
          case 'setBackendAutoStart':
            if (typeof message.enabled === 'boolean') {
              await this._setAutoStart(message.enabled);
            }
            break;
          case 'requestBackendStatus':
            await this._postOverviewStatus();
            break;
          case 'saveLiteratureConfig': {
            try {
              const { literatureSearchMcpUrl, literatureSearchApiKey } = message.config as ConfigValues;
              this._envManager.writeEnv({
                literatureSearchMcpUrl: literatureSearchMcpUrl.trim(),
                literatureSearchApiKey: literatureSearchApiKey.trim(),
              });
              await this._panel.webview.postMessage({ command: 'literatureSaveResult', success: true });
            } catch (error) {
              await this._panel.webview.postMessage({ command: 'literatureSaveResult', success: false, error: String(error) });
            }
            break;
          }
          case 'saveConfig':
            await this._handleSaveConfig((message.config || {}) as Partial<ConfigValues>, message.guided === true);
            break;
          case 'initializeProject':
            await this._initializeProject();
            break;
          case 'startSavedBackend':
            await this._handleStartBackend();
            break;
          case 'startBackend':
            await this._handleStartBackend((message.config || {}) as Partial<ConfigValues>);
            break;
          case 'validateConfig':
            await this._handleValidateConfig((message.config || {}) as Partial<ConfigValues>, message.llmType, message.requestId);
            break;
          case 'validatePython':
            await this._handleValidatePython((message.config || {}) as Partial<ConfigValues>, message.requestId);
            break;
          case 'discoverPythonEnvironments':
            await this._handleDiscoverPythonEnvironments();
            break;
          case 'validateLiteratureSearch':
            await this._handleValidateLiteratureSearch((message.config || {}) as Partial<ConfigValues>, message.requestId);
            break;
          case 'closeConfigPage':
            this._panel.dispose();
            break;
          case 'openLiteratureLibrary':
            await vscode.commands.executeCommand('aiSocialScientist.viewLiteratureIndex');
            break;
          case 'openVscodeSettings':
            await vscode.commands.executeCommand('workbench.action.openSettings', '@aiSocialScientist');
            break;
          case 'openFolder':
            await vscode.commands.executeCommand('workbench.action.files.openFolder');
            break;
          case 'saveClaudeConfig':
            await this._handleSaveClaudeConfig((message.config || {}) as ClaudeCodeConfigValues);
            break;
          case 'fetchClaudeModels':
            await this._handleFetchClaudeModels(
              String(message.baseUrl ?? ''),
              String(message.apiKey ?? ''),
              message.providerId ? String(message.providerId) : undefined,
              message.apiKind === 'openai' || message.apiKind === 'anthropic'
                ? message.apiKind
                : undefined,
              typeof message.requestId === 'number' ? message.requestId : undefined
            );
            break;
          case 'gatewayUpdateProvider':
            await this._handleGatewayUpdateProvider(
              message.provider as AiCliProviderConfig
            );
            break;
          case 'gatewaySetRoute':
            await this._handleGatewaySetRoute(
              message.routeTarget === 'codex' ? 'codex' : 'claude',
              Boolean(message.enabled)
            );
            break;
          case 'gatewayListProviders':
            await this._handleGatewayListProviders();
            break;
          case 'gatewaySaveProvider':
            await this._handleGatewaySaveProvider(
              message.provider as Partial<AiCliProviderConfig>
            );
            break;
          case 'gatewayRemoveProvider':
            await this._handleGatewayRemoveProvider(String(message.providerId ?? ''));
            break;
          case 'gatewayActivateProvider':
            await this._handleGatewayActivateProvider(
              String(message.providerId ?? ''),
              message.role === 'codex' ? 'codex' : 'claude'
            );
            break;
          case 'gatewayToggleFailover':
            await this._handleGatewayToggleFailover(
              String(message.providerId ?? ''),
              message.role === 'codex' ? 'codex' : 'claude'
            );
            break;
          case 'gatewayCheckProvider':
          case 'gatewaySpeedtest':
            await this._handleGatewayCheckProvider(
              String(message.baseUrl ?? ''),
              String(message.apiKey ?? ''),
              message.apiKind === 'openai' || message.apiKind === 'anthropic'
                ? message.apiKind
                : undefined
            );
            break;
          case 'gatewayShowLog':
            ConfigPageViewProvider.gatewayManager?.showLogChannel();
            break;
          case 'gatewayGetUsage':
            await this._handleGatewayGetUsage();
            break;
          case 'gatewaySaveBudget': {
            const manager = ConfigPageViewProvider.gatewayManager;
            try {
              if (!manager) { throw Error('Gateway unavailable'); }
              await manager.saveBudget(message.budget);
              this._panel.webview.postMessage({ command: 'gatewayBudgetSaved', budget: manager.getBudgetStatus() });
            } catch {
              this._panel.webview.postMessage({ command: 'gatewayBudgetSaved', failed: true });
            }
            break;
          }
          case 'gatewayClearUsage':
            await this._handleGatewayClearUsage();
            break;
          case 'gatewayGetPricing':
            await this._handleGatewayGetPricing();
            break;
          case 'gatewayRefreshPricing':
            await this._handleGatewayGetPricing(true);
            break;
          case 'gatewaySavePricing':
            await this._handleGatewaySavePricing(message.pricing);
            break;
          case 'gatewayClearPricing':
            await this._handleGatewayClearPricing();
            break;
          case 'gatewaySetFailover':
            await this._handleGatewaySetFailover(Boolean(message.enabled));
            break;
          case 'gatewaySetOutboundProxy':
            await this._handleGatewaySetOutboundProxy(
              typeof message.url === 'string' ? message.url : '',
              typeof message.username === 'string' ? message.username : undefined,
              typeof message.password === 'string' ? message.password : undefined
            );
            break;
          case 'gatewaySetRectifier':
            await this._handleGatewaySetRectifier(
              message.settings && typeof message.settings === 'object'
                ? (message.settings as Record<string, boolean>)
                : {}
            );
            break;
          case 'gatewaySetOptimizer':
            await this._handleGatewaySetOptimizer(
              message.settings && typeof message.settings === 'object'
                ? (message.settings as Record<string, boolean>)
                : {}
            );
            break;
          case 'codexDeviceLogin':
            await this._handleCodexDeviceLoginAction(message.action ?? '');
            break;
          case 'refreshCodexOfficialLogin':
            await ConfigPageViewProvider.gatewayManager?.refreshCodexOfficialLogin();
            await this._postGatewayStatus();
            {
              const present =
                ConfigPageViewProvider.gatewayManager?.getPublicStatus().codexOfficialLoginPresent;
              vscode.window.showInformationMessage(
                present
                  ? localize('aiCliGateway.codexLoginDetected')
                  : localize('aiCliGateway.codexLoginNotDetected')
              );
            }
            break;
          case 'gatewayQueryProviderUsage':
            await this._handleGatewayQueryProviderUsage(String(message.providerId ?? ''), message.requestId ?? 0, message.force === true);
            break;
          case 'restartCodexCli':
            await this._handleRestartCodexCli();
            break;
          case 'restartClaudeCli':
            await this._handleRestartClaudeCli();
            break;
          case 'syncClaudeConfigFiles':
            await this._handleSyncClaudeConfigFiles();
            break;
          case 'syncCodexConfigFiles':
            await this._handleSyncCodexConfigFiles();
            break;
          case 'startCasdoorDeviceAuth':
            await this._handleStartCasdoorDeviceAuth();
            break;
          case 'cancelCasdoorDeviceAuth':
            this._cancelCasdoorDeviceAuth();
            break;
          case 'gatewayUpsertWebImportProvider':
            await this._handleGatewayUpsertWebImportProvider({ claude: message.applyClaude === true, codex: message.applyCodex === true });
            break;
          case 'dismissWebConfigImport':
            this._clearPendingImportedGateway();
            break;
          case 'markInitialSetupCompleted':
            await this._context.globalState.update(ONBOARDING_KEYS.hasCompletedInitialSetup, true);
            break;
          case 'persistDefaultLlmValidation': {
            const fingerprint =
              typeof message.fingerprint === 'string' ? message.fingerprint.trim() : '';
            if (!fingerprint) {
              break;
            }
            const revision = ++this.validationRevision;
            const digest = await validationDigest(fingerprint);
            if (revision === this.validationRevision) {
              await this._context.workspaceState.update(ONBOARDING_KEYS.defaultLlmValidation, digest);
            }
            break;
          }
          case 'clearDefaultLlmValidation':
            this.validationRevision++;
            await this._context.workspaceState.update(ONBOARDING_KEYS.defaultLlmValidation, undefined);
            break;
          case 'saveEasyPaperConfig':
            await this._handleSaveEasyPaperConfig(
              message.config as EasyPaperConfigValues | undefined
            );
            break;
          case 'openBackendInBrowser':
            await vscode.commands.executeCommand('aiSocialScientist.openBackendInBrowser');
            break;
          case 'openUrl':
            if (message.url) {
              await vscode.env.openExternal(vscode.Uri.parse(message.url));
            }
            break;
        }
      },
      null,
      this._disposables
    );
  }

  private async _sendInitialConfig(): Promise<void> {
    // Read from .env file instead of VSCode settings
    const envConfig = this._envManager.readEnv();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    const workspacePath = workspaceFolder?.uri.fsPath;
    const envPath = this._envManager.getEnvPath();
    let envFilePath: string | undefined;
    if (workspacePath && envPath) {
      envFilePath = path.relative(workspacePath, envPath) || path.basename(envPath);
    }

    const hasLlmKey = Boolean(envConfig.llmApiKey?.trim());
    const setupFlag = Boolean(
      this._context.globalState.get<boolean>(ONBOARDING_KEYS.hasCompletedInitialSetup)
    );
    // Completed = flag set (wizard finish / prior save) OR workspace already has a simulation LLM key.
    const hasCompletedInitialSetup = setupFlag || hasLlmKey;

    const workspaceInfo: WorkspaceInfo = {
      hasWorkspace: Boolean(workspaceFolder),
      hasTopic: !!workspacePath && fs.existsSync(path.join(workspacePath, 'TOPIC.md')),
      workspacePath,
      envFilePath,
      hasCompletedInitialSetup,
    };

    const configValues: Partial<ConfigValues> = {
      llmApiKey: envConfig.llmApiKey || '',
      backendHost: envConfig.backendHost || '127.0.0.1',
      backendPort: envConfig.backendPort ?? 8001,
      pythonPath: envConfig.pythonPath || '',
      llmApiBase: envConfig.llmApiBase || DEFAULT_LLM_API_BASE,
      llmModel: envConfig.llmModel || DEFAULT_LLM_MODEL,
      backendLogLevel: envConfig.backendLogLevel || 'info',
      llmThinking: envConfig.llmThinking || '',
      llmTemperature: envConfig.llmTemperature ?? '',
      llmThinkingFormat: envConfig.llmThinkingFormat || '',
      llmApiType: envConfig.llmApiType === 'anthropic' ? 'anthropic' : 'openai',
      coderLlmApiKey: envConfig.coderLlmApiKey || '',
      coderLlmApiBase: envConfig.coderLlmApiBase || '',
      coderLlmModel: envConfig.coderLlmModel || '',
      coderLlmThinking: envConfig.coderLlmThinking || '',
      coderLlmTemperature: envConfig.coderLlmTemperature ?? '',
      coderLlmThinkingFormat: envConfig.coderLlmThinkingFormat || '',
      coderLlmApiType: envConfig.coderLlmApiType as ConfigValues['coderLlmApiType'] || '',
      embeddingApiKey: envConfig.embeddingApiKey || '',
      embeddingApiBase: envConfig.embeddingApiBase || '',
      embeddingModel: envConfig.embeddingModel || 'text-embedding-3-large',
      embeddingDims: envConfig.embeddingDims ?? 1024,
      literatureSearchMcpUrl:
        envConfig.literatureSearchMcpUrl || 'https://llmapi.fiblab.net/mcp/',
      literatureSearchApiKey: envConfig.literatureSearchApiKey || '',
    };

    this._postAutoStart();
    const modelValidated = await hasValidatedModel(this._context.workspaceState, modelValidationInput(configValues));

    if (modelValidated) {
      void vscode.commands.executeCommand('setContext', 'aiSocialScientist.modelSaved', true);
    }
    this._panel.webview.postMessage({
      command: 'initialConfig',
      config: configValues,
      modelValidated,
    });

    this._panel.webview.postMessage({
      command: 'workspaceInfo',
      workspaceInfo: workspaceInfo
    });

    const webAuthPath = path.join(os.homedir(), '.fiblab', 'agentsociety2-auth.json');
    if (fs.existsSync(webAuthPath)) {
      this._panel.webview.postMessage({
        command: 'webConfigAuthCached',
        authPath: webAuthPath,
      });
    }

    await this._sendClaudeInitialConfig();
    await this._sendEasyPaperInitialConfig();
    await this._postOverviewStatus();
  }

  private async _handleDiscoverPythonEnvironments(): Promise<void> {
    try {
      const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
      const envConfig = this._envManager.readEnv();
      const environments = discoverPythonEnvironments({
        configuredPath: envConfig.pythonPath,
        workspacePath: workspaceFolder?.uri.fsPath,
        extensionPath: this._context.extensionPath,
      });
      this._panel.webview.postMessage({
        command: 'pythonEnvironmentsResult',
        environments,
      });
    } catch (error) {
      this._panel.webview.postMessage({
        command: 'pythonEnvironmentsResult',
        environments: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  public navigateToAdvancedTab(tab: 'models' | 'python' | 'literature' | 'claude' | 'easypaper'): void {
    this._navigate({ command: 'navigateAdvanced', tab });
  }

  public refreshBackendStatus(): void {
    void this._postOverviewStatus();
  }

  public static refreshBackendStatusIfOpen(): void {
    void ConfigPageViewProvider.currentPanel?.refreshBackendStatus();
  }

  private async _sendClaudeInitialConfig(): Promise<void> {
    const cliStatus = await detectClaudeCli();
    await ConfigPageViewProvider.gatewayManager?.initialize();
    const claudeConfig = ConfigPageViewProvider.gatewayManager?.claudeConfigForUi() ?? readClaudeConfig();
    claudeConfig.permissionMode = vscode.workspace.getConfiguration('claudeCode').get<string>('initialPermissionMode', '');
    const codexStatus = ConfigPageViewProvider.gatewayManager?.getCodexRoutingStatus();
    this._panel.webview.postMessage({
      command: 'initialClaudeConfig',
      config: claudeConfig,
      settingsPath: CLAUDE_SETTINGS_PATH,
      cliStatus,
      gatewayStatus: ConfigPageViewProvider.gatewayManager?.getPublicStatus(),
      codexRouting: codexStatus,
      failoverEnabled: ConfigPageViewProvider.gatewayManager?.isFailoverEnabled() ?? false,
    });
  }

  private async _postGatewayStatus(): Promise<void> {
    if (!ConfigPageViewProvider.gatewayManager) {
      return;
    }
    const manager = ConfigPageViewProvider.gatewayManager;
    this._panel.webview.postMessage({
      command: 'aiCliGatewayStatus',
      status: manager.getPublicStatus(),
    });
    this._panel.webview.postMessage({
      command: 'codexRoutingStatus',
      codexRouting: manager.getCodexRoutingStatus(),
    });
  }

  private async _handleGatewaySetRoute(
    target: 'claude' | 'codex',
    enabled: boolean
  ): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    try {
      await manager.setGatewayRoute(target, enabled);
      await this._postGatewayStatus();
      if (target === 'codex' && enabled) {
        await this._offerCodexRestart(localize('aiCliGateway.codexRestartNeeded'));
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const localized =
        message === 'route_requires_api'
          ? localize(
            target === 'claude'
              ? 'aiCliGateway.routeClaudeRequiresApi'
              : 'aiCliGateway.routeCodexRequiresApi'
          )
          : message === 'gateway_no_route_selected'
            ? localize('aiCliGateway.noRouteSelected')
          : localize('aiCliGateway.toggleFailed', message);
      vscode.window.showWarningMessage(localized);
      await this._postGatewayStatus();
    }
  }

  private async _handleFetchClaudeModels(
    baseUrl: string,
    apiKey: string,
    providerId?: string,
    apiKind?: 'anthropic' | 'openai',
    requestId?: number
  ): Promise<void> {
    const result = await fetchProviderModels(baseUrl, apiKey, apiKind);
    if (result.ok) {
      const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, '');
      this._panel.webview.postMessage({
        command: 'claudeModelsResult',
        requestId,
        success: true,
        models: result.models,
        providerId,
        apiKind: result.apiKind,
        baseUrl: normalizedBaseUrl,
      });
      return;
    }
    this._panel.webview.postMessage({
      command: 'claudeModelsResult',
      requestId,
      success: false,
      baseUrl: baseUrl.trim().replace(/\/+$/, ''),
      error: result.error,
      detail: result.detail,
      status: result.status,
      providerId,
    });
  }

  private async _handleGatewayListProviders(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    let providers: AiCliProviderConfig[] = [];
    if (manager) {
      await manager.initialize();
      providers = manager.getProviders();
      await manager.syncGatewayRoutesWithProviders();
    }
    this._panel.webview.postMessage({
      command: 'gatewayProvidersList',
      providers,
    });
    if (manager) {
      const active = manager.getActiveClaudeProvider();
      if (active) {
        this._panel.webview.postMessage({
          command: 'activeProviderConfig',
          config: manager.providerToClaudeConfig(active),
        });
      }
    }
  }

  private async _handleGatewaySaveProvider(provider: Partial<AiCliProviderConfig>): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      this._panel.webview.postMessage({ command: 'gatewayProvidersList', providers: [] });
      return;
    }
    const created = await manager.addProvider({
      name: provider.name?.trim() || provider.baseUrl?.trim() || 'Provider',
      baseUrl: provider.baseUrl?.trim() ?? '',
      apiKey: provider.apiKey?.trim() ?? '',
      apiKind: provider.apiKind ?? inferApiKindFromBaseUrl(provider.baseUrl ?? ''),
      authMode: provider.authMode,
      authHeaderMode: provider.authHeaderMode,
      activeClaude: provider.activeClaude,
      activeCodex: provider.activeCodex,
      failoverClaude: provider.failoverClaude,
      failoverCodex: provider.failoverCodex,
      model: provider.model,
      sonnetModel: provider.sonnetModel,
      opusModel: provider.opusModel,
      fableModel: provider.fableModel,
      haikuModel: provider.haikuModel,
      sonnetDisplayName: provider.sonnetDisplayName,
      opusDisplayName: provider.opusDisplayName,
      fableDisplayName: provider.fableDisplayName,
      haikuDisplayName: provider.haikuDisplayName,
      declareSonnet1m: provider.declareSonnet1m,
      declareOpus1m: provider.declareOpus1m,
      declareFable1m: provider.declareFable1m,
      codexEnable1m: provider.codexEnable1m,
      codexContextWindow: provider.codexContextWindow,
      codexAutoCompactLimit: provider.codexAutoCompactLimit,
      permissionMode: provider.permissionMode,
    });
    await this._postProvidersAndActiveConfig();
    await this._postGatewayStatus();
    if (created.activeClaude) {
      vscode.window.showInformationMessage(localize('aiCliGateway.claudeHotSwitchHint'));
    }
    if (created.activeCodex) {
      await this._offerCodexRestart(localize('aiCliGateway.codexRestartNeeded'));
    }
  }

  private async _handleGatewayUpdateProvider(provider: AiCliProviderConfig): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager || !provider.id) {
      return;
    }
    const updated = await manager.updateProvider(provider.id, provider);
    await this._postGatewayStatus();
    await this._postProvidersAndActiveConfig();
    if (updated.activeClaude) {
      vscode.window.showInformationMessage(localize('aiCliGateway.claudeHotSwitchHint'));
    }
    if (updated.activeCodex) {
      await this._offerCodexRestart(localize('aiCliGateway.codexRestartNeeded'));
    }
  }

  private async _postProvidersAndActiveConfig(includeClaude = true): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    this._panel.webview.postMessage({
      command: 'gatewayProvidersList',
      providers: manager.getProviders(),
    });
    const active = manager.getActiveClaudeProvider();
    if (includeClaude && active) {
      this._panel.webview.postMessage({
        command: 'activeProviderConfig',
        config: manager.providerToClaudeConfig(active),
      });
    }
  }

  private async _handleGatewayRemoveProvider(id: string): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    await manager.removeProvider(id);
    this._panel.webview.postMessage({
      command: 'gatewayProvidersList',
      providers: manager.getProviders(),
    });
  }

  private async _handleCodexDeviceLoginAction(action: string): Promise<void> {
    if (action === 'start') {
      this._codexDeviceLogin.start(ConfigPageViewProvider.gatewayManager?.buildOutboundProxyEnv());
      return;
    }
    if (action === 'cancel') { this._codexDeviceLogin.cancel(); return; }
    if (action === 'status') { await this._handleCodexDeviceLoginState(this._codexDeviceLogin.snapshot()); return; }
    const state = this._codexDeviceLogin.snapshot();
    if (action !== 'help' && (state.status !== 'waiting' || !state.userCode || !state.verificationUrl)) { return; }
    if (action === 'copy' || action === 'copyAndOpen' || action === 'copyUrl') {
      try {
        await vscode.env.clipboard.writeText(action === 'copyUrl' ? state.verificationUrl! : state.userCode!);
        await this._panel.webview.postMessage({ command: 'codexDeviceLoginCopied', target: action === 'copyUrl' ? 'url' : 'code' });
      } catch {
        await this._panel.webview.postMessage({ command: 'codexDeviceLoginActionError', action: 'copy' });
      }
    }
    if (action === 'open' || action === 'copyAndOpen' || action === 'help') {
      try {
        const url = action === 'help' ? 'https://developers.openai.com/codex/auth' : state.verificationUrl!;
        if (!await vscode.env.openExternal(vscode.Uri.parse(url))) { throw new Error('browser_unavailable'); }
      } catch {
        await this._panel.webview.postMessage({ command: 'codexDeviceLoginActionError', action: 'open' });
      }
    }
  }

  private async _handleCodexDeviceLoginState(state: CodexDeviceLoginState): Promise<void> {
    await this._panel.webview.postMessage({ command: 'codexDeviceLoginState', state });
    if (state.status === 'success') {
      // Refresh detection only; an explicit provider or gateway selection remains the user's choice.
      try {
        await ConfigPageViewProvider.gatewayManager?.refreshCodexOfficialLogin();
        await this._postGatewayStatus();
      } catch {
        vscode.window.showWarningMessage(localize('aiCliGateway.codexLoginRefreshFailed'));
      }
    }
  }

  private async _handleGatewayActivateProvider(
    id: string,
    role: 'claude' | 'codex'
  ): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    try {
      await manager.activateProvider(id, role);
      await this._postGatewayStatus();
      await this._postProvidersAndActiveConfig();
      if (role === 'claude') {
        vscode.window.showInformationMessage(localize('aiCliGateway.claudeHotSwitchHint'));
      } else {
        await this._offerCodexRestart(localize('aiCliGateway.codexRestartNeeded'));
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(localize('aiCliGateway.toggleFailed', message));
      await this._postGatewayStatus();
      await this._postProvidersAndActiveConfig();
    }
  }

  private async _handleGatewaySetOutboundProxy(
    url: string,
    username?: string,
    password?: string
  ): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    await manager.setOutboundProxy(
      url.trim()
        ? { url: url.trim(), username: username?.trim() || undefined, password: password?.trim() || undefined }
        : null
    );
    await this._postGatewayStatus();
    vscode.window.showInformationMessage(
      url.trim()
        ? localize('aiCliGateway.outboundProxySaved')
        : localize('aiCliGateway.outboundProxyCleared')
    );
  }

  private async _handleGatewaySetRectifier(settings: Record<string, boolean>): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    await manager.setRectifierSettings(settings);
    await this._postGatewayStatus();
  }

  private async _handleGatewaySetOptimizer(settings: Record<string, boolean>): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    await manager.setOptimizerSettings(settings);
    await this._postGatewayStatus();
  }


  private async _handleGatewayToggleFailover(
    id: string,
    role: 'claude' | 'codex'
  ): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    try {
      await manager.toggleFailover(id, role);
      await this._postGatewayStatus();
      await this._postProvidersAndActiveConfig();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(message);
      await this._postGatewayStatus();
    }
  }

  private async _handleGatewayCheckProvider(
    baseUrl: string,
    apiKey: string,
    apiKind?: 'anthropic' | 'openai'
  ): Promise<void> {
    const normalized = baseUrl.trim().replace(/\/+$/, '');
    const result = await fetchProviderModels(normalized, apiKey, apiKind);
    const availability = result.ok
      ? { ok: true as const, models: result.models.length, apiKind: result.apiKind }
      : { ok: false as const, models: 0, error: result.error, detail: result.detail };
    this._panel.webview.postMessage({
      command: 'gatewayCheckProviderResult',
      baseUrl: normalized,
      result: availability,
    });
  }

  private async _handleGatewayGetUsage(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      this._panel.webview.postMessage({ command: 'gatewayUsageData', records: [] });
      return;
    }
    await manager.syncClaudeSessionUsage();
    await this._postStoredGatewayUsage(manager);
  }

  private async _postStoredGatewayUsage(manager: AiCliGatewayManager): Promise<void> {
    const persisted = await manager.getPersistedUsage();
    const session = manager.getSessionUsage();
    const records = session.length > 0 ? [...persisted, ...session] : persisted;
    this._panel.webview.postMessage({
      command: 'gatewayUsageData',
      budget: manager.getBudgetStatus(),
      records,
      prices: { custom: manager.getCustomPricing(), remote: manager.getRemotePricing() },
      gatewayStatus: manager.getPublicStatus(),
    });
  }

  async _pushGatewayUsageData(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager || !this._panel.visible) {
      return;
    }
    // Gateway records are already persisted by the manager before this listener
    // fires. Avoid rescanning external CLI session files for every live request.
    await this._postStoredGatewayUsage(manager);
  }

  private async _handleGatewayClearUsage(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    await manager.clearPersistedUsage();
    await this._postStoredGatewayUsage(manager);
  }

  private async _handleGatewayGetPricing(force = false): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      this._panel.webview.postMessage({ command: 'gatewayPricingData', remote: {}, custom: {} });
      return;
    }
    await manager.refreshObservedRemotePricing(force);
    this._panel.webview.postMessage({
      command: 'gatewayPricingData',
      budget: manager.getBudgetStatus(),
      remote: manager.getRemotePricing(),
      custom: manager.getCustomPricing(),
      sources: manager.getPricingSources(),
    });
  }

  private async _handleGatewaySavePricing(pricing: unknown): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager || !pricing || typeof pricing !== 'object') {
      return;
    }
    const typed = JSON.parse(JSON.stringify(pricing)) as Record<string, { inputPerMillion: number; outputPerMillion: number; cacheReadPerMillion?: number; cacheCreationPerMillion?: number; cacheCreationLongPerMillion?: number }>;
    await manager.saveCustomPricing(typed);
    await this._handleGatewayGetPricing();
  }

  private async _handleGatewayClearPricing(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    await manager.clearCustomPricing();
    await this._handleGatewayGetPricing();
  }

  private async _handleGatewaySetFailover(enabled: boolean): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    await manager.setFailoverEnabled(enabled);
    this._panel.webview.postMessage({
      command: 'gatewayFailoverStatus',
      enabled,
    });
  }

  private async _handleGatewayQueryProviderUsage(providerId: string, requestId: number, force = false): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager || !providerId) {
      return;
    }
    const provider = manager.getProviders().find((p) => p.id === providerId);
    if (!provider) {
      return;
    }
    const fingerprint = JSON.stringify(provider);
    const result = await manager.queryProviderUsageById(providerId, force);
    if (JSON.stringify(manager.getProviders().find((item) => item.id === providerId)) !== fingerprint) { return; }
    this._panel.webview.postMessage({
      command: 'gatewayProviderUsageResult',
      providerId,
      requestId,
      baseUrl: provider.baseUrl,
      result,
    });
  }

  private async _offerCodexRestart(message: string): Promise<void> {
    const action = localize('aiCliGateway.restartCodexAction');
    const picked = await vscode.window.showInformationMessage(message, action);
    if (picked === action) {
      await this._restartCodexCli(false);
    }
  }

  /**
   * Write Claude Code permission defaults to user settings.
   * These keys are machine-scoped and cannot be stored in workspace settings.
   */
  private async _applyClaudeCodePermissionSettings(permissionMode?: string): Promise<void> {
    const mode = (permissionMode || '').trim();
    if (!mode) { return; }
    const claudeCfg = vscode.workspace.getConfiguration('claudeCode');
    const target = vscode.ConfigurationTarget.Global;
    if (mode === 'bypassPermissions') {
      await claudeCfg.update('allowDangerouslySkipPermissions', true, target);
      await claudeCfg.update('initialPermissionMode', 'bypassPermissions', target);
      return;
    }
    await claudeCfg.update('allowDangerouslySkipPermissions', undefined, target);
    await claudeCfg.update('initialPermissionMode', undefined, target);
  }

  private async _handleRestartCodexCli(): Promise<void> {
    await this._restartCodexCli(true);
  }

  private async _restartCodexCli(confirm: boolean): Promise<void> {
    const action = localize('aiCliGateway.restartCodexAction');
    if (confirm) {
      const picked = await vscode.window.showWarningMessage(
        localize('aiCliGateway.restartCodexConfirm'),
        { modal: true },
        action
      );
      if (picked !== action) {
        return;
      }
    }

    for (const terminal of vscode.window.terminals) {
      if (/\bcodex\b/i.test(terminal.name)) {
        terminal.dispose();
      }
    }

    const manager = ConfigPageViewProvider.gatewayManager;
    const terminal = vscode.window.createTerminal({
      name: 'Codex',
      env: manager?.buildOutboundProxyEnv(),
    });
    terminal.show(true);
    terminal.sendText('codex');
    vscode.window.showInformationMessage(localize('aiCliGateway.restartCodexStarted'));
  }

  private async _handleRestartClaudeCli(): Promise<void> {
    await this._restartClaudeCli(true);
  }

  private async _restartClaudeCli(confirm: boolean): Promise<void> {
    const action = localize('aiCliGateway.restartClaudeAction');
    if (confirm) {
      const picked = await vscode.window.showWarningMessage(
        localize('aiCliGateway.restartClaudeConfirm'),
        { modal: true },
        action
      );
      if (picked !== action) {
        return;
      }
    }

    for (const terminal of vscode.window.terminals) {
      if (/\bclaude\b/i.test(terminal.name)) {
        terminal.dispose();
      }
    }

    const terminal = vscode.window.createTerminal('Claude Code');
    terminal.show(true);
    terminal.sendText('claude');
    vscode.window.showInformationMessage(localize('aiCliGateway.restartClaudeStarted'));
  }

  private async _handleSyncClaudeConfigFiles(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    try {
      await manager.syncClaudeConfigFiles();
      await this._postGatewayStatus();
      vscode.window.showInformationMessage(localize('aiCliGateway.syncClaudeConfigDone'));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'no_claude_provider') {
        vscode.window.showErrorMessage(localize('aiCliGateway.syncClaudeConfigNoProvider'));
        return;
      }
      if (code === 'gateway_not_running') {
        vscode.window.showErrorMessage(localize('aiCliGateway.syncConfigGatewayStopped'));
        return;
      }
      vscode.window.showErrorMessage(localize('aiCliGateway.syncClaudeConfigFailed'));
    }
  }

  private async _handleSyncCodexConfigFiles(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    try {
      await manager.syncCodexConfigFiles();
      await this._postGatewayStatus();
      vscode.window.showInformationMessage(localize('aiCliGateway.syncCodexConfigDone'));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'no_codex_provider') {
        vscode.window.showErrorMessage(localize('aiCliGateway.syncCodexConfigNoProvider'));
        return;
      }
      if (code === 'gateway_not_running') {
        vscode.window.showErrorMessage(localize('aiCliGateway.syncConfigGatewayStopped'));
        return;
      }
      vscode.window.showErrorMessage(localize('aiCliGateway.syncCodexConfigFailed'));
    }
  }

  private async _handleSaveClaudeConfig(config: ClaudeCodeConfigValues): Promise<void> {
    try {
      const manager = ConfigPageViewProvider.gatewayManager;
      const active = manager?.getActiveClaudeProvider();
      if (active && manager) {
        await manager.updateProvider(active.id, {
          ...active,
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: config.model,
          sonnetModel: config.sonnetModel,
          opusModel: config.opusModel,
          fableModel: config.fableModel,
          haikuModel: config.haikuModel,
          permissionMode: config.permissionMode,
        });
      } else if (manager?.getPublicStatus().enabled) {
        await manager.syncUpstreamFromClaudeConfig(config);
      } else {
        writeClaudeConfig(config);
      }

      await this._applyClaudeCodePermissionSettings(config.permissionMode);

      this._panel.webview.postMessage({ command: 'claudeSaveResult', success: true });
      await this._postGatewayStatus();
      await this._postOverviewStatus();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this._panel.webview.postMessage({
        command: 'claudeSaveResult',
        success: false,
        error: message,
      });
    }
  }

  private async _handleStartCasdoorDeviceAuth(): Promise<void> {
    this._cancelCasdoorDeviceAuth();
    const service = new AgentsocietyWebConfigService();
    this._webConfigImport = service;
    try {
      const imported = await service.importConfig({
        onDeviceAuthStarted: (info) => {
          if (this._webConfigImport !== service) { return; }
          this._panel.webview.postMessage({
            command: 'casdoorDeviceAuthStarted',
            ...info,
          });
        },
        onPolling: () => {
          if (this._webConfigImport !== service) { return; }
          this._panel.webview.postMessage({ command: 'casdoorDeviceAuthPolling' });
        },
      });
      if (this._webConfigImport !== service) {
        return;
      }
      this._pendingImportedGateway = imported.gatewayProvider;
      this._panel.webview.postMessage({
        command: 'webConfigImported',
        config: imported.config,
        claudeConfig: imported.claudeConfig,
        easyPaperConfig: imported.easyPaperConfig,
        gatewayProvider: imported.gatewayProvider
          ? { ...imported.gatewayProvider, apiKey: '' }
          : undefined,
        gatewayProviderHasApiKey: Boolean(imported.gatewayProvider?.apiKey?.trim()),
        modelOptions: imported.modelOptions,
        defaults: imported.defaults,
        authPath: imported.authPath,
      });
    } catch (err) {
      if (this._webConfigImport !== service) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this._panel.webview.postMessage({
        command: 'casdoorDeviceAuthFailed',
        error: message,
      });
    } finally {
      if (this._webConfigImport === service) {
        this._webConfigImport = undefined;
      }
    }
  }

  private _cancelCasdoorDeviceAuth(): void {
    if (this._webConfigImport) {
      this._webConfigImport.cancel();
      this._webConfigImport = undefined;
    }
    this._clearPendingImportedGateway();
  }

  private _clearPendingImportedGateway(): void {
    this._pendingImportedGateway = undefined;
  }

  private async _handleGatewayUpsertWebImportProvider(targets: { claude: boolean; codex: boolean }): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    const draft = this._pendingImportedGateway;
    if (
      !manager ||
      !draft?.name?.trim() ||
      !draft.baseUrl?.trim() ||
      !draft.apiKey?.trim() ||
      (targets.claude && !draft.model?.trim()) ||
      (targets.codex && !draft.codexModel?.trim())
    ) {
      this._panel.webview.postMessage({
        command: 'webConfigApplyResult',
        success: false,
        error: '导入数据缺少 Gateway 供应商、API 地址、API Key 或 Claude 角色模型。',
      });
      return;
    }
    try {
      // Web import must not start/reconcile the local gateway here — that path can hang
      // Confirm import. Inventory + direct CLI config is enough; wizard CLI step starts it later.
      const provider = await manager.upsertImportedGatewayProvider(draft, {
        targets,
      });
      this._pendingImportedGateway = undefined;
      await this._postProvidersAndActiveConfig(targets.claude);
      await this._postGatewayStatus();
      this._panel.webview.postMessage({
        command: 'webConfigApplyResult',
        success: true,
        provider: {
          name: provider.name,
          baseUrl: provider.baseUrl,
          hasApiKey: Boolean(provider.apiKey.trim()),
          model: provider.model,
          sonnetModel: provider.sonnetModel,
          opusModel: provider.opusModel,
          fableModel: provider.fableModel,
          haikuModel: provider.haikuModel,
          activeClaude: provider.activeClaude,
          activeCodex: provider.activeCodex,
        },
      });
    } catch (error) {
      this._panel.webview.postMessage({
        command: 'webConfigApplyResult',
        success: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async _sendEasyPaperInitialConfig(): Promise<void> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      this._panel.webview.postMessage({ command: 'initialEasyPaperConfig', config: undefined });
      return;
    }
    try {
      const config = readEasyPaperConfig(path.join(workspaceFolder.uri.fsPath, 'easypaper_config.yaml'));
      this._panel.webview.postMessage({ command: 'initialEasyPaperConfig', config });
    } catch (error) {
      this._panel.webview.postMessage({ command: 'initialEasyPaperConfig', error: String(error) });
    }
  }

  private async _handleSaveEasyPaperConfig(config: EasyPaperConfigValues | undefined): Promise<void> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      this._panel.webview.postMessage({
        command: 'easyPaperSaveResult',
        success: false,
        error: 'No workspace open',
      });
      return;
    }
    if (!config) {
      this._panel.webview.postMessage({
        command: 'easyPaperSaveResult',
        success: false,
        error: 'Missing EasyPaper config',
      });
      return;
    }
    try {
      const configPath = path.join(workspaceFolder.uri.fsPath, 'easypaper_config.yaml');
      const templatePath = path.join(this._context.extensionPath, 'plugins', 'easypaper', 'skills', 'easypaper-setup-environment', 'config.example.yaml');
      writeEasyPaperConfig(configPath, config, templatePath);
      this._panel.webview.postMessage({ command: 'easyPaperSaveResult', success: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._panel.webview.postMessage({
        command: 'easyPaperSaveResult',
        success: false,
        error: message,
      });
    }
  }

  private _autoStartSetting() {
    const settings = vscode.workspace.getConfiguration('aiSocialScientist');
    return {
      enabled: settings.get<boolean>('backend.autoStart', false),
      workspace: settings.inspect<boolean>('backend.autoStart')?.workspaceValue !== undefined,
    };
  }

  private _postAutoStart(error?: string): void {
    void this._panel.webview.postMessage({
      command: 'backendAutoStart', ...this._autoStartSetting(), error,
    });
  }

  private async _setAutoStart(enabled: boolean): Promise<void> {
    // Respect existing project overrides without copying them to user settings.
    const target = this._autoStartSetting().workspace
      ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    try {
      await vscode.workspace.getConfiguration('aiSocialScientist').update('backend.autoStart', enabled, target);
      this._postAutoStart();
    } catch (error) {
      this._postAutoStart(error instanceof Error ? error.message : String(error));
    }
  }

  private async _postOverviewStatus(): Promise<void> {
    const backendStatus = await vscode.commands.executeCommand<BackendStatus>('aiSocialScientist.getBackendStatus');
    this._panel.webview.postMessage({
      command: 'backendStatus',
      backendStatus,
      claudeCodeCustomized: isClaudeCodeEnvCustomized(),
    });
  }

  private async _initializeProject(): Promise<void> {
    const command = 'projectInitializationResult';
    try {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!folder) { throw new Error(localize('configPage.noWorkspace')); }
      const success = fs.existsSync(path.join(folder, 'TOPIC.md')) ||
        await vscode.commands.executeCommand<boolean>('aiSocialScientist.initProject');
      this._panel.webview.postMessage({ command, success: success === true });
    } catch (err) {
      this._panel.webview.postMessage({ command, success: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async _handleSaveConfig(config: Partial<ConfigValues>, guided: boolean): Promise<void> {
    try {
      await this._saveConfigInternal(config);
      if (config.llmModel?.trim() && await hasValidatedModel(this._context.workspaceState, modelValidationInput(config))) {
        void vscode.commands.executeCommand('setContext', 'aiSocialScientist.modelSaved', true);
      }
      const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const hasTopic = !!(workspacePath && fs.existsSync(path.join(workspacePath, 'TOPIC.md')));
      this._panel.webview.postMessage({
        command: 'saveResult',
        success: true,
        needsInit: !hasTopic,
      });
      if (!guided && !hasTopic && (config.llmApiKey ?? '').trim()) {
        void vscode.window
          .showInformationMessage(
            localize('extension.onboarding.afterSaveInit'),
            localize('extension.onboarding.initNow'),
            localize('extension.onboarding.later')
          )
          .then((choice) => {
            if (choice === localize('extension.onboarding.initNow')) {
              void vscode.commands.executeCommand('aiSocialScientist.initProject');
            }
          });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this._panel.webview.postMessage({
        command: 'saveResult',
        success: false,
        error: message
      });
    }
  }


  private async _handleStartBackend(config?: Partial<ConfigValues>): Promise<void> {
    try {
      if (config) { await this._saveConfigInternal(config); }

      const success = await vscode.commands.executeCommand<boolean>(
        'aiSocialScientist.startBackend',
        { silent: true }
      );

      await this._postOverviewStatus();

      this._panel.webview.postMessage({
        command: 'startBackendResult',
        success: success === true,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this._panel.webview.postMessage({
        command: 'startBackendResult',
        success: false,
        error: message
      });
    }
  }

  private async _saveConfigInternal(config: Partial<ConfigValues>): Promise<void> {
    // 检查是否有工作区
    if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
      throw new Error(localize('configPage.noWorkspace'));
    }

    parseSamplingTemperature(config.llmTemperature);
    parseSamplingTemperature(config.coderLlmTemperature);
    // Write to .env file instead of VSCode settings
    this._envManager.writeEnv({
      llmApiKey: config.llmApiKey,
      backendHost: config.backendHost,
      backendPort: config.backendPort,
      pythonPath: config.pythonPath,
      llmApiBase: config.llmApiBase,
      llmModel: (config.llmModel ?? '').trim() || DEFAULT_LLM_MODEL,
      backendLogLevel: config.backendLogLevel,
      llmThinking: config.llmThinking,
      llmTemperature: config.llmTemperature,
      llmThinkingFormat: config.llmThinkingFormat,
      llmApiType: config.llmApiType,
      coderLlmApiKey: config.coderLlmApiKey,
      coderLlmApiBase: config.coderLlmApiBase,
      coderLlmModel: config.coderLlmModel,
      coderLlmThinking: config.coderLlmThinking,
      coderLlmTemperature: config.coderLlmTemperature,
      coderLlmThinkingFormat: config.coderLlmThinkingFormat,
      coderLlmApiType: config.coderLlmApiType,
      embeddingApiKey: config.embeddingApiKey,
      embeddingApiBase: config.embeddingApiBase,
      embeddingModel: config.embeddingModel,
      embeddingDims: config.embeddingDims,
      literatureSearchMcpUrl: config.literatureSearchMcpUrl,
      literatureSearchApiKey: config.literatureSearchApiKey,
    });

    const llmKey = (config.llmApiKey ?? '').trim();
    if (llmKey) {
      await this._context.globalState.update(ONBOARDING_KEYS.hasCompletedInitialSetup, true);
    }
  }

  /**
   * 处理 LLM 配置验证请求
   */
  private async _handleValidateConfig(config: Partial<ConfigValues>, llmType: string = 'default', requestId?: number): Promise<void> {
    const validator = new LLMValidator();
    const defaultModel = (config.llmModel ?? '').trim() || DEFAULT_LLM_MODEL;

    let apiKey: string = '';
    let apiBase: string = '';
    let model: string = '';
    let validationType: LLMType = LLMType.Chat;

    switch (llmType) {
      case 'coder':
        apiKey = config.coderLlmApiKey || '';
        apiBase = config.coderLlmApiBase || '';
        model = config.coderLlmModel || defaultModel;
        break;
      case 'embedding':
        apiKey = config.embeddingApiKey || '';
        apiBase = config.embeddingApiBase || '';
        model = config.embeddingModel || 'text-embedding-3-large';
        validationType = LLMType.Embedding;
        break;
      default: // default LLM
        apiKey = config.llmApiKey || '';
        apiBase = config.llmApiBase || '';
        model = defaultModel;
        break;
    }

    // 对非默认模型：若 API Key 或 Base URL 为空，则回落到默认 LLM 配置
    if (!apiKey && llmType !== 'default') {
      apiKey = config.llmApiKey || '';
    }
    if (!apiBase) {
      apiBase = config.llmApiBase || '';
    }

    const saved = this._envManager.readEnv();
    const coder = llmType === 'coder';
    const apiType = coder ? config.coderLlmApiType || config.llmApiType || 'openai' : config.llmApiType || 'openai';
    const thinking = coder ? config.coderLlmThinking || config.llmThinking : config.llmThinking;
    const effort = coder ? saved.coderLlmReasoningEffort || saved.llmReasoningEffort : saved.llmReasoningEffort;
    const extra = coder ? saved.coderLlmExtraBody || saved.llmExtraBody : saved.llmExtraBody;
    const temperature = coder ? config.coderLlmTemperature?.trim() || config.llmTemperature : config.llmTemperature;
    const result = await validator.validate({
      apiKey, apiBase, model, apiType, thinking, temperature,
      thinkingFormat: coder ? config.coderLlmThinkingFormat || config.llmThinkingFormat : config.llmThinkingFormat,
      reasoningEffort: effort, extraBody: extra,
    }, validationType);

    if (llmType === 'default') {
      ConfigPageViewProvider.configHealthStatus?.updateFromValidation(
        result.success,
        model,
        result.error
      );
    }

    this._panel.webview.postMessage({
      command: 'validationResult',
      llmType,
      requestId,
      success: result.success,
      error: result.error || null,
    });
  }

  /**
   * 处理 Python 环境验证请求
   */
  private async _handleValidatePython(config: Partial<ConfigValues>, requestId?: number): Promise<void> {
    const validator = new PythonValidator();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    const resolved = resolveAgentsocietyPython({
      configuredPath: config.pythonPath,
      workspacePath: workspaceFolder?.uri.fsPath,
      extensionPath: this._context.extensionPath,
    });
    const pythonPath = config.pythonPath?.trim() || resolved || '';

    const result = await validator.validate({ pythonPath });

    this._panel.webview.postMessage({
      command: 'validationResult',
      llmType: 'python',
      requestId,
      success: result.success,
      error: result.error || null,
    });
  }

  private _mcpJsonRpc(endpoint: string, headers: Record<string, string> | undefined, payload: Record<string, unknown>): ReturnType<typeof mcpJsonRpc> {
    return mcpJsonRpc(endpoint, headers, payload, CONFIG_PAGE_API_VALIDATE_TIMEOUT_MS);
  }

  private _literatureAuthError(status: number, apiKey: string): string {
    if (status === 401 || status === 403) {
      return apiKey.trim()
        ? localize('configPage.validation.literatureAuthInvalid')
        : localize('configPage.validation.literatureAuthRequired');
    }
    return localize('configPage.validation.literatureGatewayError', String(status));
  }

  private static readonly LITERATURE_MCP_TOOL_SUFFIXES = [
    'literature_search', 'literature_status', 'literature_get_paper', 'literature_read',
    'literature_list_journals', 'literature_resolve_dois', 'literature_search_passages', 'literature_find_evidence',
  ] as const;

  private async _handleValidateLiteratureSearch(config: Partial<ConfigValues>, requestId?: number): Promise<void> {
    const mcpUrl = config.literatureSearchMcpUrl || '';
    const apiKey = config.literatureSearchApiKey || '';
    let authHeaders = literatureGatewayHeaders(mcpUrl, apiKey);

    if (!mcpUrl.trim()) {
      this._panel.webview.postMessage({
        command: 'literatureValidationResult', requestId,
        success: false,
        error: localize('configPage.validation.literatureUrl'),
      });
      return;
    }

    if (!apiKey.trim()) {
      this._panel.webview.postMessage({
        command: 'literatureValidationResult', requestId,
        success: false,
        error: localize('configPage.validation.literatureAuthRequired'),
      });
      return;
    }

    const endpoint = normalizeMcpHttpEndpoint(mcpUrl.trim().replace(/\/mcp$/, '/mcp/'));
    const gateway = endpoint ? new URL(endpoint) : null;
    const name = gateway?.hostname.toLowerCase().replace(/\.$/, '') ?? '';
    if (!endpoint || gateway?.protocol !== 'https:' || gateway.search ||
        !/^\/(?:[A-Za-z0-9._-]+\/)?mcp\/?$|^\/mcp\/[A-Za-z0-9._-]+\/?$/.test(gateway.pathname) ||
        /^(?:localhost|.*\.localhost|.*\.local|\[.*\]|\d+\.\d+\.\d+\.\d+)$/.test(name)) {
      this._panel.webview.postMessage({ command: 'literatureValidationResult', requestId, success: false, error: localize('configPage.validation.literaturePublicUrl') });
      return;
    }

    const rpcErrorOf = (data: unknown): string | null => {
      const msg = (data as { error?: { message?: unknown } } | null)?.error?.message;
      return typeof msg === 'string' ? msg : null;
    };

    try {
      // 1) initialize 握手
      const init = await this._mcpJsonRpc(endpoint, authHeaders, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'agentsociety-ext', version: '1' },
        },
      });
      if (!init.ok) {
        this._panel.webview.postMessage({
          command: 'literatureValidationResult', requestId,
          success: false,
          error: rpcErrorOf(init.data) ?? this._literatureAuthError(init.status, apiKey),
        });
        return;
      }

      authHeaders = mcpSessionHeaders(init, authHeaders);

      // 2) 发送 initialized 通知（无需响应）
      await this._mcpJsonRpc(endpoint, authHeaders, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });

      // 3) tools/list，确认提供文献检索工具
      const toolNames = new Set<string>();
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const list = await this._mcpJsonRpc(endpoint, authHeaders, {
          jsonrpc: '2.0', id: 2 + seenCursors.size, method: 'tools/list',
          params: cursor ? { cursor } : {},
        });
        if (!list.ok || rpcErrorOf(list.data)) {
          throw new Error(rpcErrorOf(list.data) ?? this._literatureAuthError(list.status, apiKey));
        }
        const result = (list.data as {result?: {tools?: Array<{name: string}>; nextCursor?: string}})?.result;
        for (const tool of result?.tools ?? []) {
          toolNames.add(tool.name);
        }
        cursor = result?.nextCursor;
        if (cursor && seenCursors.has(cursor)) {
          throw new Error(localize('configPage.validation.literatureCursor'));
        }
        if (cursor) {
          seenCursors.add(cursor);
        }
      } while (cursor);
      const anchor = 'literature_get_paper';
      const groups = [...toolNames].filter(name => name === anchor || name.endsWith('-' + anchor))
        .map(name => name.slice(0, -anchor.length))
        .filter(prefix => ConfigPageViewProvider.LITERATURE_MCP_TOOL_SUFFIXES.every(
          suffix => toolNames.has(prefix + suffix)));
      if (!groups.length) {
        throw new Error(localize('configPage.validation.literatureAccess'));
      }
      if (groups.length > 1) {
        throw new Error(localize('configPage.validation.literatureMultiple'));
      }
      const statusTool = groups[0] + 'literature_status';
      const call = await this._mcpJsonRpc(endpoint, authHeaders, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: statusTool, arguments: {} },
      });
      if (!call.ok) {
        this._panel.webview.postMessage({
          command: 'literatureValidationResult', requestId,
          success: false,
          error: rpcErrorOf(call.data) ?? this._literatureAuthError(call.status, apiKey),
        });
        return;
      }
      const reply = (call.data as { result?: {
        isError?: boolean; structuredContent?: { searchable_records?: number };
        content?: Array<{ type: string; text?: string }>;
      } } | null)?.result;
      if (!reply || reply.isError) { throw new Error(localize('configPage.validation.literatureStatusFailed')); }
      const status = reply.structuredContent ?? JSON.parse(
        reply.content?.find(block => block.type === 'text')?.text ?? 'null'
      );
      if (!Number.isSafeInteger(status?.searchable_records) || status.searchable_records < 0) {
        throw new Error(localize('configPage.validation.literatureCountInvalid'));
      }
      this._panel.webview.postMessage({
        command: 'literatureValidationResult', requestId, success: true,
        statusTool, toolCount: ConfigPageViewProvider.LITERATURE_MCP_TOOL_SUFFIXES.length,
        records: status.searchable_records,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : localize('configPage.validation.literatureStatusFailed');
      this._panel.webview.postMessage({
        command: 'literatureValidationResult', requestId,
        success: false,
        error: errorMessage,
      });
    }
  }

  private _getHtmlForWebview(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.file(path.join(this._extensionPath, 'out', 'webview', 'configPage.js'))
    );

    const nonce = Array.from({ length: 32 }, () => Math.random().toString(36)[2]).join('');
    const lang = getCurrentLanguageCode();
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src ${webview.cspSource} 'nonce-${nonce}'`,
      `connect-src ${webview.cspSource} http://127.0.0.1:* http://localhost:*`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <title>${localize('configPage.title')}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      height: 100vh;
      overflow: auto;
    }
    #root { min-height: 100vh; }
  </style>
</head>
<body data-as-theme="${currentTheme()}">
  <div id="root"></div>
  <script nonce="${nonce}">window.__AS_LANG__=${JSON.stringify(lang)};</script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  public dispose(): void {
    ConfigPageViewProvider.currentPanel = undefined;
    this._codexDeviceLogin.dispose();
    this._cancelCasdoorDeviceAuth();
    this._envManager.dispose();
    while (this._disposables.length) {
      const d = this._disposables.pop();
      if (d) { d.dispose(); }
    }
  }
}
