import { isDeepStrictEqual } from 'node:util';
import { isValidPrice, type ModelPricingMap } from './shared/gatewayModelPricing';
import { DEFAULT_ENV_CONFIG } from './shared/configDefaults';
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
import { currentTheme, saveColorTheme, syncWebviewTheme } from './webviewTheme';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fetchProviderModels } from './services/providerModels';
import { GatewayUsageFeed } from './services/gatewayUsageFeed';
import { readAntigravityAccount, readAntigravityReport } from './services/antigravityAccount';
import { accountLinks, agents, isGeminiProvider, agentTools, enabledAgents, CODEX_ACCOUNT_ID, type AccountSite, type AgentStatus, type AgentTool } from './aiCli/agentTools';
import { openAgentTerminal } from './services/agentLauncher';
import { agentCommand, agentExecutable } from './services/agentTerminal';
import { agentMaintenance } from './services/agentMaintenance';
import { needsTranslation, switchChoices } from './aiCli/providerSetup';
import { CLAUDE_ACCOUNT_ARGS, CLAUDE_LOGIN_ENV, detectClaudeOfficialLogin } from './services/claudeOfficialLogin';
import { CodexDeviceLogin, type CodexDeviceLoginState } from './services/codexDeviceLogin';
import { inferApiKindFromBaseUrl } from './aiCli/officialEndpoints';
import type { AiCliGatewayManager, AiCliProviderConfig } from './services/aiCliGatewayManager';
import { withCliFileRollback } from './services/cliConfigFiles';
import type { WebImportTargets } from './webview/configPage/types';
import { getCurrentLanguageCode, localize, syncWebviewLanguage } from './i18n';
import type { BackendStatus, ConfigValues, WorkspaceInfo, EasyPaperConfigValues } from './webview/configPage/types';
import { EnvManager } from './envManager';
import { LLMValidator, PythonValidator, LLMType, type ValidationResult } from './services/llmValidator';
import { CONFIG_PAGE_API_VALIDATE_TIMEOUT_MS } from './services/validateTimeouts';
import { AgentsocietyWebConfigService, type ImportedWebConfig } from './services/agentsocietyWebConfig';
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

export class ConfigPageViewProvider {
  public static currentPanel: ConfigPageViewProvider | undefined;
  private static gatewayManager: AiCliGatewayManager | null = null;
  private static configHealthStatus: ConfigHealthStatusBar | null = null;
  private validationRevision = 0;
  private static readonly viewType = 'aiSocialScientistConfigPage';

  public static attachGatewayManager(manager: AiCliGatewayManager): void {
    ConfigPageViewProvider.gatewayManager = manager;
    manager.setUsageChangeListener(() => {
      ConfigPageViewProvider.currentPanel?._usageFeed.changed();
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
  private readonly _usageFeed = new GatewayUsageFeed(() => this._pushGatewayUsageData());
  private _usageRead?: Promise<void>;
  private _usageRevision = 0;
  private _postedUsage?: Awaited<ReturnType<AiCliGatewayManager['getPersistedUsage']>>;
  private _claudeStatusCheck?: ReturnType<typeof detectClaudeOfficialLogin>;
  private readonly _loginTerminals = new Map<'claude' | 'antigravity', vscode.Terminal>();
  private _antigravityCheck?: ReturnType<typeof readAntigravityAccount>;
  private readonly _codexDeviceLogin: CodexDeviceLogin;
  private _webConfigImport: AgentsocietyWebConfigService | undefined;
  private _pendingImport?: { data: ImportedWebConfig; workspace?: string; repairId?: string; duplicateIds?: string[] };
  private _applyingImport = false;
  private _disposables: vscode.Disposable[] = [];

  private _webviewReady = false;
  private _pendingNavigation?: { command: 'showGatewayUsage' | 'openSetupWizard' } | { command: 'navigateAdvanced'; tab: string };

  public static showSetupWizard(context: vscode.ExtensionContext): void {
    ConfigPageViewProvider.createOrShow(context, vscode.ViewColumn.Beside);
    ConfigPageViewProvider.currentPanel?._navigate({ command: 'openSetupWizard' });
  }

  public static async pickGatewayProvider(state: vscode.Memento): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) { return; }
    await manager.initialize();
    const routes = { claude: manager.isRouteClaudeViaGateway(), codex: manager.isRouteCodexViaGateway() };
    const enabled = enabledAgents(state);
    const rows = switchChoices(manager.getProviders(), routes).filter(row => enabled.includes(row.role));
    const openSettings = () => vscode.commands.executeCommand('aiSocialScientist.openClaudeCodeConfig');
    if (!rows.length) { await openSettings(); return; }
    type Item = vscode.QuickPickItem & { choice?: typeof rows[number] };
    const items: Item[] = rows.map(choice => ({
      choice,
      label: (choice.active ? '$(check) ' : '') + choice.label,
      description: [
        choice.role === 'claude' ? 'Claude Code' : 'Codex',
        choice.subscription ? localize('aiCliGateway.subscription') : choice.model,
        choice.requiresProxy ? localize('aiCliGateway.proxyRequired') : '',
      ].filter(Boolean).join(' · '),
    }));
    items.push({ label: '$(gear) ' + localize('aiCliGateway.manage') });
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: localize('aiCliGateway.chooseProvider'), matchOnDescription: true,
    });
    if (!picked) { return; }
    const choice = picked.choice;
    if (!choice) { await openSettings(); return; }
    if (choice.active && !choice.requiresProxy) { return; }
    const panel = ConfigPageViewProvider.currentPanel;
    if (panel) { await panel._handleGatewayActivateProvider(choice.id, choice.role); return; }
    try {
      await manager.activateProvider(choice.id, choice.role);
      vscode.window.setStatusBarMessage(localize(choice.role === 'codex'
        ? 'aiCliGateway.codexRestartNeeded' : 'aiCliGateway.claudeHotSwitchHint'), 6000);
    } catch {
      void vscode.window.showErrorMessage(localize('aiCliGateway.switchFailed'));
    }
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

    this._disposables.push(vscode.window.onDidCloseTerminal(terminal => {
      for (const [role, active] of this._loginTerminals) {
        if (active !== terminal) { continue; }
        this._loginTerminals.delete(role);
        if (role === 'antigravity') {
          this._antigravityCheck = undefined;
          void this._antigravity('status');
        } else {
          // Discard a status check that may have started before credentials were written.
          this._claudeStatusCheck = undefined;
          void this._postClaudeLoginStatus();
        }
      }
    }));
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
        value?: string;
        action?: string;
        order?: string[];
        visible?: boolean;
        tool?: AgentTool;
        expected?: string;
        site?: string;
        config?: Partial<ConfigValues>;
        llmType?: string;
        url?: string;
        baseUrl?: string;
        apiKey?: string;
        keyRef?: string;
        enabled?: boolean;
        routeTarget?: 'claude' | 'codex';
        providerId?: string;
        requestId?: number;
        role?: AgentTool;
        provider?: unknown;
        apiKind?: 'anthropic' | 'openai';
        pricing?: ModelPricingMap;
        budget?: unknown;
        dismissed?: boolean;
        username?: string;
        password?: string;
        settings?: Record<string, boolean>;
        fingerprint?: string;
        force?: boolean;
        guided?: boolean;
        targets?: WebImportTargets;
      }) => {
        switch (message.command) {
          case 'saveColorTheme':
            try {
              if (typeof message.value === 'string') { await saveColorTheme(message.value); }
            } finally {
              this._panel.webview.postMessage({ type: 'extensionThemeChanged', theme: currentTheme() });
            }
            break;
          case 'requestConfig':
            this._webviewReady = true;
            this.validationRevision++;
            this._postedUsage = undefined;
            this._usageRevision++;
            this._postAgentPreferences();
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
          case 'fetchClaudeModels':
            await this._handleFetchClaudeModels(
              String(message.baseUrl ?? ''),
              String(message.apiKey ?? ''),
              message.providerId ? String(message.providerId) : undefined,
              message.apiKind === 'openai' || message.apiKind === 'anthropic'
                ? message.apiKind
                : undefined,
              message.requestId, message.keyRef
            );
            break;
          case 'gatewaySetRoute':
            await this._handleGatewaySetRoute(
              message.routeTarget === 'codex' ? 'codex' : 'claude',
              Boolean(message.enabled),
              message.providerId
            );
            break;
          case 'gatewaySaveProvider':
          case 'gatewayUpdateProvider':
            try {
              if (message.command === 'gatewaySaveProvider') {
                await this._handleGatewaySaveProvider(message.provider as Partial<AiCliProviderConfig>, message.requestId);
              } else {
                await this._handleGatewayUpdateProvider(message.provider as AiCliProviderConfig);
              }
            } catch {
              this._panel.webview.postMessage({ command: 'gatewayProviderSaveFailed', requestId: message.requestId });
            }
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
          case 'gatewayShowLog':
            ConfigPageViewProvider.gatewayManager?.showLogChannel();
            break;
          case 'gatewayUsageVisibility':
            this._usageFeed.setVisible(message.visible === true);
            break;
          case 'gatewaySetAgentEnabled':
            if (message.tool && agentTools.includes(message.tool) && typeof message.enabled === 'boolean') {
              await this._setAgentEnabled(message.tool, message.enabled);
            }
            break;
          case 'gatewaySelectClient':
            if (message.role && enabledAgents(this._context.globalState).includes(message.role)) {
              await this._context.globalState.update('gatewayClient', message.role);
            }
            break;
          case 'gatewayAgentStatus':
            await this._agentStatus(message.force === true, message.requestId);
            break;
          case 'gatewayChangeAgent':
            await this._changeAgent(message.tool, message.action, message.expected);
            break;
          case 'gatewayAntigravity':
            await this._antigravity(message.action, message.providerId);
            break;
          case 'gatewayLaunchAgent':
            await this._launchAgent(message.tool, message.providerId);
            break;
          case 'gatewayAgentGuide':
          case 'gatewayAccountSite': {
            const { site, tool } = message;
            const link = message.command === 'gatewayAgentGuide'
              ? tool && agentTools.includes(tool) && agents[tool].guide
              : typeof site === 'string' && Object.hasOwn(accountLinks, site) && accountLinks[site as AccountSite];
            if (link) {
              const opened = await vscode.env.openExternal(vscode.Uri.parse(link)).then(ok => ok, () => false);
              if (!opened) { void this._panel.webview.postMessage({ command: 'gatewayAccountSiteFailed' }); }
            }
            break;
          }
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
          case 'gatewaySetFailover':
            if (message.role === 'codex' || message.role === 'claude') {
              await this._handleGatewaySetFailover(message.role, message.order, message.enabled);
            }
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
          case 'claudeOfficialLogin':
            if (message.action === 'start') { this._openClaudeLoginTerminal(); }
            else if (message.action === 'status') { await this._postClaudeLoginStatus(); }
            break;
          case 'codexDeviceLogin':
            await this._handleCodexDeviceLoginAction(message.action ?? '');
            break;
          case 'checkCodexLogin':
            await ConfigPageViewProvider.gatewayManager?.checkCodexLogin();
            if (this._webviewReady) { await this._postGatewayStatus(true); }
            break;
          case 'refreshCodexOfficialLogin':
            await ConfigPageViewProvider.gatewayManager?.refreshCodexOfficialLogin();
            await this._panel.webview.postMessage({ command: 'codexAccountChanged' });
            await this._postGatewayStatus();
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
          case 'applyWebImport':
            if (message.targets) { await this._applyWebImport(message.targets); }
            break;
          case 'dismissWebConfigImport':
            this._pendingImport = undefined;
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
          case 'openBackendDocs':
            await vscode.commands.executeCommand('aiSocialScientist.openApiDocs');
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
      llmApiBase: envConfig.llmApiBase || DEFAULT_ENV_CONFIG.llmApiBase,
      llmModel: envConfig.llmModel || DEFAULT_ENV_CONFIG.llmModel,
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
      embeddingModel: envConfig.embeddingModel || DEFAULT_ENV_CONFIG.embeddingModel,
      embeddingDims: envConfig.embeddingDims ?? DEFAULT_ENV_CONFIG.embeddingDims,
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

    void new AgentsocietyWebConfigService(this._context.secrets).hasLogin().then(cached => {
      if (cached) { this._panel.webview.postMessage({ command: 'webConfigAuthCached' }); }
    }).catch(() => { /* A locked keychain should not prevent opening the configuration page. */ });

    try {
      await ConfigPageViewProvider.gatewayManager?.initialize();
      this._postProviders();
      await this._postGatewayStatus();
    } catch {
      this._gatewayFeedback(localize('aiCliGateway.loadFailed'), true);
    }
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

  public navigateToAdvancedTab(tab: 'models' | 'python' | 'literature' | 'claude' | 'agents' | 'easypaper'): void {
    this._navigate({ command: 'navigateAdvanced', tab });
  }

  public refreshBackendStatus(): void {
    void this._postOverviewStatus();
  }

  public static refreshBackendStatusIfOpen(): void {
    void ConfigPageViewProvider.currentPanel?.refreshBackendStatus();
  }

  private async _postGatewayStatus(background = false): Promise<void> {
    if (!ConfigPageViewProvider.gatewayManager) {
      return;
    }
    const manager = ConfigPageViewProvider.gatewayManager;
    this._panel.webview.postMessage({
      command: 'aiCliGatewayStatus',
      background,
      status: manager.getPublicStatus(),
    });
  }

  private async _handleGatewaySetRoute(
    target: 'claude' | 'codex',
    enabled: boolean,
    providerId?: string
  ): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    try {
      const status = await manager.setGatewayRoute(target, enabled, providerId);
      this._postProviders();
      await this._postGatewayStatus();
      if (status.restoredDirect !== undefined) {
        this._gatewayFeedback(localize(status.restoredDirect ? 'aiCliGateway.directRestored' : 'aiCliGateway.keptExternal',
          agents[target].name));
      } else if (target === 'codex' && enabled) {
        this._gatewaySwitchFeedback(false, true);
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
            : this._gatewayChangeError(message);
      this._gatewayFeedback(localized, true);
      await this._postGatewayStatus();
    }
  }

  private async _handleFetchClaudeModels(
    baseUrl: string,
    apiKey: string,
    providerId?: string,
    apiKind?: 'anthropic' | 'openai',
    requestId?: number, keyRef?: string
  ): Promise<void> {
    const key = keyRef && providerId
      ? ConfigPageViewProvider.gatewayManager?.resolveProviderKey(providerId, baseUrl, keyRef)
      : apiKey;
    const result = await fetchProviderModels(baseUrl, key ?? '', apiKind);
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

  private async _handleGatewaySaveProvider(provider: Partial<AiCliProviderConfig>, requestId?: number): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) { throw new Error('gateway_unavailable'); }
    const created = await manager.addProvider({
      name: provider.name?.trim() || provider.baseUrl?.trim() || 'Provider',
      baseUrl: provider.baseUrl?.trim() ?? '',
      apiKey: provider.apiKey?.trim() ?? '',
      apiKind: provider.apiKind ?? inferApiKindFromBaseUrl(provider.baseUrl ?? ''),
      authMode: provider.authMode,
      authHeaderMode: provider.authHeaderMode,
      usageQuery: provider.usageQuery,
      codexWire: provider.codexWire,
      codexModel: provider.codexModel,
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
    this._postProviders(created.id, requestId);
    await this._postGatewayStatus();
    this._gatewaySwitchFeedback(created.activeClaude, created.activeCodex);
  }

  private async _handleGatewayUpdateProvider({ keyRef, ...provider }: AiCliProviderConfig & { keyRef?: string }): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager || !provider.id) {
      return;
    }
    if (provider.authMode !== 'subscription' && !provider.apiKey.trim()) {
      const saved = keyRef && manager.resolveProviderKey(provider.id, provider.baseUrl, keyRef);
      if (!saved) { throw new Error('missing_api_key'); }
      provider.apiKey = saved;
    }
    const updated = await manager.updateProvider(provider.id, provider);
    await this._postGatewayStatus();
    this._postProviders();
    const enabled = enabledAgents(this._context.globalState);
    this._gatewaySwitchFeedback(updated.activeClaude && enabled.includes('claude'), updated.activeCodex && enabled.includes('codex'));
  }

  private _postProviders(createdId?: string, requestId?: number): void {
    this._panel.webview.postMessage({
      createdId, requestId,
      command: 'gatewayProvidersList',
      providers: ConfigPageViewProvider.gatewayManager?.getProviderViews() ?? [],
    });
  }

  private async _handleGatewayRemoveProvider(id: string): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    await manager.removeProvider(id);
    this._postProviders();
    await this._postGatewayStatus();
  }

  private async _postClaudeLoginStatus(): Promise<void> {
    if (this._claudeStatusCheck) { return; }
    const check = this._claudeStatusCheck = detectClaudeOfficialLogin();
    const status = await check.catch(() => 'unknown' as const);
    if (this._claudeStatusCheck !== check) { return; }
    this._claudeStatusCheck = undefined;
    await this._panel.webview.postMessage({
      command: 'claudeOfficialLoginStatus', status, terminalOpen: this._loginTerminals.has('claude'),
    });
  }

  private _openClaudeLoginTerminal(): void {
    const role = 'claude';
    const existing = this._loginTerminals.get(role);
    if (existing && existing.exitStatus === undefined) { existing.show(); return; }
    // A dedicated interactive terminal keeps browser links and one-time codes
    // inside the official CLI. Never type into an existing user terminal.
    const args = [...CLAUDE_ACCOUNT_ARGS, 'login'];
    const windows = process.platform === 'win32';
    try {
      const terminal = vscode.window.createTerminal({
        name: 'Claude Code · Login',
        cwd: os.homedir(),
        isTransient: true,
        shellPath: windows ? 'cmd.exe' : agentCommand(role),
        shellArgs: windows ? ['/d', '/c', role, ...args] : args,
        env: {
          ...ConfigPageViewProvider.getOutboundProxyEnv(),
          ...CLAUDE_LOGIN_ENV,
        },
      });
      this._loginTerminals.set(role, terminal);
      terminal.show();
      void this._postClaudeLoginStatus();
    } catch {
      this._loginTerminals.delete(role);
      void this._panel.webview.postMessage({ command: 'claudeOfficialLoginStatus', status: 'unknown', terminalOpen: false });
    }
  }

  private async _refreshCodexAfterLogin(): Promise<void> {
    try {
      await ConfigPageViewProvider.gatewayManager?.refreshCodexOfficialLogin();
      await this._panel.webview.postMessage({ command: 'codexAccountChanged' });
      await this._postGatewayStatus();
    } catch {
      this._gatewayFeedback(localize('aiCliGateway.codexLoginRefreshFailed'), true);
    }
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
      await this._refreshCodexAfterLogin();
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
      this._postProviders();
      this._gatewaySwitchFeedback(role === 'claude', role === 'codex');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this._gatewayFeedback(this._gatewayChangeError(message), true);
      await this._postGatewayStatus();
      this._postProviders();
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
    this._gatewayFeedback(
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


  private async _handleGatewayGetUsage(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      this._panel.webview.postMessage({ command: 'gatewayUsageData', records: [] });
      return;
    }
    if (!this._usageRead) {
      this._usageRead = (async () => {
        try {
          await manager.syncSessionUsage();
          await this._postStoredGatewayUsage(manager, Date.now());
          // Resolve newly observed models after a scan, not on every live proxy event.
          void this._refreshUsagePricing(manager);
        } catch {
          void this._panel.webview.postMessage({ command: 'gatewayUsageFailed' });
        } finally { this._usageRead = undefined; }
      })();
    }
    await this._usageRead;
  }

  private async _postStoredGatewayUsage(manager: AiCliGatewayManager, scannedAt?: number): Promise<void> {
    const revision = ++this._usageRevision;
    const persisted = await manager.getPersistedUsage();
    if (revision !== this._usageRevision) { return; }
    const session = manager.getSessionUsage();
    const records = session.length ? [...persisted, ...session] : persisted;
    // The ledger replaces the array on every change. Keep the last delivered snapshot in the
    // webview instead of sending up to 10,000 unchanged details on each background scan.
    const delivered = await this._panel.webview.postMessage({
      command: 'gatewayUsageData',
      scannedAt,
      budget: manager.getBudgetStatus(),
      ...(records !== this._postedUsage && { records, prices: this._gatewayPrices(manager) }),
      gatewayStatus: manager.getPublicStatus(),
    });
    if (delivered && revision === this._usageRevision) { this._postedUsage = records; }
  }

  async _pushGatewayUsageData(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager || !this._panel.visible) { return; }
    // A usage event may land after a scan captured its snapshot but before delivery.
    if (this._usageRead) { await this._usageRead; }
    if (!this._webviewReady || !this._panel.visible) { return; }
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

  private async _refreshUsagePricing(manager: AiCliGatewayManager): Promise<void> {
    const before = manager.getRemotePricing();
    const yuan = manager.getFiblabPricing();
    const sources = manager.getPricingSources();
    const after = await manager.refreshObservedRemotePricing();
    if (this._webviewReady && (sources !== manager.getPricingSources() ||
      !isDeepStrictEqual(before, after) || !isDeepStrictEqual(yuan, manager.getFiblabPricing()))) {
      this._postGatewayPrices(manager, 'gatewayPricingData');
    }
  }

  private async _handleGatewayGetPricing(force = false): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      this._panel.webview.postMessage({ command: 'gatewayPricingData', refreshed: force, sources: [], remote: {}, custom: {} });
      return;
    }
    await manager.refreshObservedRemotePricing(force);
    this._postGatewayPrices(manager, 'gatewayPricingData', force);
  }

  private _postGatewayPrices(manager: AiCliGatewayManager, command: 'gatewayPricingData' | 'gatewayPricingSaved', refreshed = false): void {
    this._panel.webview.postMessage({ command, refreshed, budget: manager.getBudgetStatus(), ...this._gatewayPrices(manager) });
  }

  private _gatewayPrices(manager: AiCliGatewayManager) {
    return {
      remote: manager.getRemotePricing(),
      fiblab: manager.getFiblabPricing(),
      custom: manager.getCustomPricing(),
      sources: manager.getPricingSources(),
      configured: manager.getConfiguredPricingModelIds(),
    };
  }

  private async _handleGatewaySavePricing(pricing?: ModelPricingMap): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    try {
      if (!manager || !pricing || typeof pricing !== 'object' || Array.isArray(pricing) ||
          Object.entries(pricing).some(([id, price]) => !id.trim() || !isValidPrice(price))) {
        throw new Error('Invalid gateway pricing');
      }
      // Local saves must not wait for either remote catalog.
      await manager.saveCustomPricing(pricing);
      this._postGatewayPrices(manager, 'gatewayPricingSaved');
    } catch {
      this._panel.webview.postMessage({ command: 'gatewayPricingSaved', failed: true });
    }
  }

  private async _handleGatewaySetFailover(role: 'claude' | 'codex', order?: string[], enabled?: boolean): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) { return; }
    try {
      if (order) { await manager.setBackupOrder(role, order); }
      else if (typeof enabled === 'boolean') { await manager.setFailoverEnabled(role, enabled); }
    } catch {
      this._gatewayFeedback(localize('aiCliGateway.switchFailed'), true);
    }
    if (order) { this._postProviders(); }
    await this._postGatewayStatus();
  }

  private _startCli(tool: 'claude' | 'codex', env?: Record<string, string>): void {
    const command = agentCommand(tool);
    const direct = path.isAbsolute(command);
    const terminal = vscode.window.createTerminal({
      name: agents[tool].name, env, ...(direct && { shellPath: command, shellArgs: [] }),
    });
    terminal.show(true);
    if (!direct) { terminal.sendText(command); }
  }

  private _postAgentPreferences(): void {
    const { globalState } = this._context;
    void this._panel.webview.postMessage({
      command: 'gatewayAgentPreferences',
      enabled: enabledAgents(globalState),
      client: globalState.get('gatewayClient'),
    });
  }

  private async _setAgentEnabled(tool: AgentTool, enabled: boolean): Promise<void> {
    const { globalState } = this._context;
    const manager = ConfigPageViewProvider.gatewayManager;
    const routed = (tool === 'claude' && manager?.isRouteClaudeViaGateway()) ||
      (tool === 'codex' && manager?.isRouteCodexViaGateway());
    if (enabled || !routed) {
      const current = enabledAgents(globalState);
      await globalState.update('enabledAgents', agentTools.filter(id => id === tool ? enabled : current.includes(id)));
    }
    this._postAgentPreferences();
    if (tool === 'codex' && enabled) {
      await manager?.refreshCodexOfficialLogin();
      await this._postGatewayStatus();
    }
  }

  private async _agentStatus(force: boolean, requestId?: number): Promise<void> {
    const trusted = vscode.workspace.isTrusted;
    const host = os.hostname();
    const enabled = enabledAgents(this._context.globalState);
    if (!trusted || !enabled.length) {
      await this._panel.webview.postMessage({ command: 'gatewayAgentStatus', trusted, host, requestId });
      return;
    }
    const proxy = ConfigPageViewProvider.gatewayManager?.getOutboundProxy() ?? null;
    await Promise.all(enabled.map(async tool => {
      const status = await agentMaintenance.inspect(tool, proxy, force)
        .catch((): AgentStatus => ({ problem: 'version' }));
      await this._panel.webview.postMessage({ command: 'gatewayAgentStatus', tool, status, trusted, host, requestId });
    }));
  }

  private async _changeAgent(tool?: AgentTool, action?: string, expected?: string): Promise<void> {
    if (!tool || !enabledAgents(this._context.globalState).includes(tool)) { return; }
    if (action !== 'install' && action !== 'update') { return; }
    if (!vscode.workspace.isTrusted) { await this._agentStatus(false); return; }
    const proxy = ConfigPageViewProvider.gatewayManager?.getOutboundProxy() ?? null;
    const problem = await agentMaintenance.change(tool, action, expected, proxy);
    const panel = ConfigPageViewProvider.currentPanel ?? this;
    const status = await agentMaintenance.inspect(tool, proxy)
      .catch((): AgentStatus => ({ problem: 'version' }));
    await panel._panel.webview.postMessage({ command: 'gatewayAgentChanged', tool, status, problem });
    if (!problem && tool === 'claude') {
      panel._claudeStatusCheck = undefined;
      await panel._postClaudeLoginStatus();
    } else if (!problem && tool === 'codex') {
      await panel._refreshCodexAfterLogin();
    }
  }

  private async _antigravity(action?: string, providerId?: string): Promise<void> {
    if (!enabledAgents(this._context.globalState).includes('antigravity')) { return; }
    const reply = (data: object) => this._panel.webview.postMessage({ command: 'gatewayAntigravityAccount', ...data });
    if (!vscode.workspace.isTrusted) { await reply({ status: 'untrusted' }); return; }
    try {
      const executable = await agentExecutable('antigravity');
      if (!executable) { await reply({ status: 'missing' }); return; }
      if (action === 'status') {
        if (this._antigravityCheck) { return; }
        const check = this._antigravityCheck = readAntigravityAccount(executable);
        const account = await check;
        if (check !== this._antigravityCheck) { return; }
        this._antigravityCheck = undefined;
        await reply(account);
      } else if (action === 'login') {
        const previous = this._loginTerminals.get('antigravity');
        if (previous) { previous.show(); return; }
        this._loginTerminals.set('antigravity', openAgentTerminal('antigravity', executable, ['login', '--no-browser']));
      } else if (action === 'models' || action === 'usage') {
        const report = await readAntigravityReport(executable, action);
        await reply(report ? { report } : { error: 'loadFailed' });
      } else if (action === 'gemini' && providerId) {
        const provider = ConfigPageViewProvider.gatewayManager?.getProviders().find(p => p.id === providerId);
        if (!provider || !isGeminiProvider(provider) || !provider.apiKey.trim()) { await reply({ error: 'invalid' }); return; }
        openAgentTerminal('antigravity', executable, [],
          { GEMINI_API_KEY: provider.apiKey });
      }
    } catch { await reply({ error: 'invalid' }); }
  }

  private async _launchAgent(tool: AgentTool | undefined, providerId?: string): Promise<void> {
    const reply = (error?: string) => this._panel.webview.postMessage({ command: 'gatewayAgentStarted', tool, error });
    if (!vscode.workspace.isTrusted) { await reply('untrusted'); return; }
    if (!tool || !enabledAgents(this._context.globalState).includes(tool) || providerId !== undefined) { await reply('invalid'); return; }
    try {
      const executable = await agentExecutable(tool);
      if (!executable) { await reply('missing'); return; }
      openAgentTerminal(tool, executable);
      await reply();
    } catch { await reply('invalid'); }
  }

  private async _handleGatewayQueryProviderUsage(providerId: string, requestId: number, force = false): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    const identity = () => {
      if (providerId === CODEX_ACCOUNT_ID) { return CODEX_ACCOUNT_ID; }
      const p = manager?.getProviders().find(item => item.id === providerId);
      return p && JSON.stringify([p.baseUrl, p.apiKey, p.apiKind, p.authMode, p.authHeaderMode, p.usageQuery]);
    };
    const before = identity();
    let result: import('./shared/providerUsage').ProviderUsageResult = { ok: false, error: 'query_failed' };
    if (manager && before) {
      try {
        const value = await manager.queryProviderUsageById(providerId, force);
        if (identity() === before) { result = value; }
      } catch { /* Every request must settle even on removal or a storage failure. */ }
    }
    await this._panel.webview.postMessage({ command: 'gatewayProviderUsageResult', providerId, requestId, result });
  }

  private _gatewayChangeError(message: string): string {
    if (message === 'gateway_owner_changed') { return localize('aiCliGateway.ownerChanged'); }
    if (message.includes('settings.json') || message.includes('config.toml')) {
      return localize('aiCliGateway.fileError', message.includes('settings.json') ? 'settings.json' : 'config.toml');
    }
    return localize('aiCliGateway.toggleFailed');
  }

  private _gatewayFeedback(text: string, error = false): void {
    void this._panel.webview.postMessage({ command: 'gatewayFeedback', text, error });
  }

  private _gatewaySwitchFeedback(claude?: boolean, codex?: boolean): void {
    const hints = [];
    if (claude) { hints.push(localize('aiCliGateway.claudeHotSwitchHint')); }
    if (codex) { hints.push(localize('aiCliGateway.codexRestartNeeded')); }
    if (hints.length) { this._gatewayFeedback(hints.join(' ')); }
  }

  private async _handleRestartCodexCli(): Promise<void> {
    const action = localize('aiCliGateway.restartCodexAction');
    const picked = await vscode.window.showWarningMessage(
      localize('aiCliGateway.restartCodexConfirm'),
      { modal: true },
      action
    );
    if (picked !== action) {
      return;
    }

    for (const terminal of vscode.window.terminals) {
      if (/\bcodex\b/i.test(terminal.name)) {
        terminal.dispose();
      }
    }

    const manager = ConfigPageViewProvider.gatewayManager;
    this._startCli('codex', manager?.buildOutboundProxyEnv());
    this._gatewayFeedback(localize('aiCliGateway.restartCodexStarted'));
  }

  private async _handleRestartClaudeCli(): Promise<void> {
    const action = localize('aiCliGateway.restartClaudeAction');
    const picked = await vscode.window.showWarningMessage(
      localize('aiCliGateway.restartClaudeConfirm'),
      { modal: true },
      action
    );
    if (picked !== action) {
      return;
    }

    for (const terminal of vscode.window.terminals) {
      if (/\bclaude\b/i.test(terminal.name)) {
        terminal.dispose();
      }
    }

    this._startCli('claude');
    this._gatewayFeedback(localize('aiCliGateway.restartClaudeStarted'));
  }

  private async _handleSyncClaudeConfigFiles(): Promise<void> {
    const manager = ConfigPageViewProvider.gatewayManager;
    if (!manager) {
      return;
    }
    try {
      await manager.syncClaudeConfigFiles();
      await this._postGatewayStatus();
      this._gatewayFeedback(localize('aiCliGateway.syncClaudeConfigDone'));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'no_claude_provider') {
        this._gatewayFeedback(localize('aiCliGateway.syncClaudeConfigNoProvider'), true);
        return;
      }
      if (code === 'gateway_not_running') {
        this._gatewayFeedback(localize('aiCliGateway.syncConfigGatewayStopped'), true);
        return;
      }
      this._gatewayFeedback(localize('aiCliGateway.syncClaudeConfigFailed'), true);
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
      this._gatewayFeedback(localize('aiCliGateway.syncCodexConfigDone'));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'no_codex_provider') {
        this._gatewayFeedback(localize('aiCliGateway.syncCodexConfigNoProvider'), true);
        return;
      }
      if (code === 'gateway_not_running') {
        this._gatewayFeedback(localize('aiCliGateway.syncConfigGatewayStopped'), true);
        return;
      }
      this._gatewayFeedback(localize('aiCliGateway.syncCodexConfigFailed'), true);
    }
  }

  private async _handleStartCasdoorDeviceAuth(): Promise<void> {
    if (this._applyingImport) { return; }
    this._cancelCasdoorDeviceAuth();
    const service = new AgentsocietyWebConfigService(this._context.secrets);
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
      const manager = ConfigPageViewProvider.gatewayManager;
      await manager?.initialize();
      if (this._webConfigImport !== service) {
        return;
      }
      const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const { config, easyPaperConfig, gatewayProvider, substituted } = imported;
      const match = manager?.previewGatewayImport(gatewayProvider);
      this._pendingImport = {
        data: imported, workspace, repairId: match?.repair ? match.provider?.id : undefined,
        duplicateIds: match?.duplicates,
      };
      const trusted = !!workspace && vscode.workspace.isTrusted;
      let literatureSearchMcpUrl: string | undefined;
      try {
        const endpoint = new URL(config.literatureSearchMcpUrl ?? '');
        if (endpoint.protocol === 'http:' || endpoint.protocol === 'https:') {
          literatureSearchMcpUrl = endpoint.origin + endpoint.pathname;
        }
      } catch { /* The preview can still show that literature search is included. */ }
      // 预览只发送配置摘要，确认前凭据留在扩展宿主中。
      this._panel.webview.postMessage({
        command: 'webConfigImported', substituted,
        hasWorkspace: trusted,
        existingFiles: trusted ? {
          simulation: fs.existsSync(path.join(workspace, '.env')),
          paper: fs.existsSync(path.join(workspace, 'easypaper_config.yaml')),
        } : undefined,
        config: {
          llmModel: config.llmModel, coderLlmModel: config.coderLlmModel,
          embeddingModel: config.embeddingModel, embeddingDims: config.embeddingDims,
          literatureSearchMcpUrl,
        },
        easyPaperConfig: { llmModelName: easyPaperConfig.llmModelName, vlmModel: easyPaperConfig.vlmModel },
        gatewayExists: !!match?.provider && !match.repair,
        gatewayRepair: match?.repair,
        gatewayDuplicates: match?.duplicates.length,
        gatewayProxyTargets: {
          claude: !manager?.isRouteClaudeViaGateway() && needsTranslation(match?.provider ?? gatewayProvider, 'claude'),
          codex: !manager?.isRouteCodexViaGateway() && needsTranslation(match?.provider ?? gatewayProvider, 'codex'),
        },
        gatewayProvider: { ...gatewayProvider, name: match?.provider?.name || gatewayProvider.name,
          apiKey: undefined, webAccountRef: undefined },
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
    this._pendingImport = undefined;
  }

  private async _applyWebImport(targets: WebImportTargets): Promise<void> {
    if (this._applyingImport) { return; }
    const pending = this._pendingImport;
    const manager = ConfigPageViewProvider.gatewayManager;
    const simulation = targets.simulation === true;
    const paper = targets.paper === true;
    const gateway = targets.gateway === true;
    const claude = targets.claude === true;
    const codex = targets.codex === true;
    const fail = () => this._panel.webview.postMessage({ command: 'webConfigApplyResult', success: false });
    if (!pending || (!simulation && !paper && !gateway) || (gateway && !manager)
        || (claude && (!gateway || !pending.data.gatewayProvider.model))
        || (codex && (!gateway || !pending.data.gatewayProvider.codexModel))) {
      fail();
      return;
    }
    const { data, workspace } = pending;
    if ((simulation || paper) && (!workspace || !vscode.workspace.isTrusted ||
        workspace !== vscode.workspace.workspaceFolders?.[0]?.uri.fsPath)) {
      fail();
      return;
    }
    this._applyingImport = true;
    try {
      await withCliFileRollback(async () => {
        if (workspace && (simulation || paper)) {
          const files = [simulation && '.env', paper && 'easypaper_config.yaml'];
          for (const file of files) {
            if (!file) { continue; }
            const info = fs.lstatSync(path.join(workspace, file), { throwIfNoEntry: false });
            if (info && !info.isFile()) { throw new Error('Expected a workspace file'); }
          }
        }
        if (simulation) { this._envManager.writeEnv(data.config); }
        if (paper && workspace) {
          this._writeEasyPaper(workspace, data.easyPaperConfig);
        }
        if (gateway && manager) {
          await manager.upsertImportedGatewayProvider(data.gatewayProvider, {
            targets: { claude, codex }, repairId: pending.repairId,
            mergeIds: targets.mergeDuplicates === true ? pending.duplicateIds : undefined,
          });
        }
      });
      this._pendingImport = undefined;
      this._panel.webview.postMessage({
        command: 'webConfigApplyResult', success: true,
        config: simulation ? data.config : undefined,
        models: simulation ? data.modelOptions.openaiCompatible : undefined,
        easyPaperConfig: paper ? data.easyPaperConfig : undefined,
      });
    } catch {
      fail();
      return;
    } finally {
      this._applyingImport = false;
    }
    if (gateway) {
      this._postProviders();
      await this._postGatewayStatus();
    }
  }

  private _writeEasyPaper(workspace: string, config: EasyPaperConfigValues): void {
    const template = path.join(this._context.extensionPath, 'plugins', 'easypaper', 'skills', 'easypaper-setup-environment', 'config.example.yaml');
    writeEasyPaperConfig(path.join(workspace, 'easypaper_config.yaml'), config, template);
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
      this._writeEasyPaper(workspaceFolder.uri.fsPath, config);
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
      llmModel: (config.llmModel ?? '').trim() || DEFAULT_ENV_CONFIG.llmModel,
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
    const revision = llmType === 'default' ? ++this.validationRevision : undefined;
    let result: ValidationResult;
    try {
      result = await this._validateModel(config, llmType);
    } catch {
      // An unreadable workspace file can fail before the HTTP validator runs.
      // Return the request ID so the form can retry without exposing configuration values.
      result = { success: false };
    }
    this._panel.webview.postMessage({
      command: 'validationResult', llmType, requestId, success: result.success, error: result.error || null,
    });
    if (revision === this.validationRevision) {
      ConfigPageViewProvider.configHealthStatus?.updateFromValidation(
        result.success, config.llmModel?.trim() || DEFAULT_ENV_CONFIG.llmModel, result.error
      );
    }
  }

  private async _validateModel(config: Partial<ConfigValues>, llmType: string): Promise<ValidationResult> {
    const validator = new LLMValidator();
    const defaultModel = (config.llmModel ?? '').trim() || DEFAULT_ENV_CONFIG.llmModel;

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
        model = config.embeddingModel || DEFAULT_ENV_CONFIG.embeddingModel;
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
    return validator.validate({
      apiKey, apiBase, model, apiType, thinking, temperature,
      thinkingFormat: coder ? config.coderLlmThinkingFormat || config.llmThinkingFormat : config.llmThinkingFormat,
      reasoningEffort: effort, extraBody: extra,
    }, validationType);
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
    this._webviewReady = false;
    this.validationRevision++;
    this._usageFeed.setVisible(false);
    this._postedUsage = undefined;
    this._usageRevision++;
    this._claudeStatusCheck = undefined;
    this._loginTerminals.clear();
    this._codexDeviceLogin.dispose();
    this._cancelCasdoorDeviceAuth();
    this._envManager.dispose();
    while (this._disposables.length) {
      const d = this._disposables.pop();
      if (d) { d.dispose(); }
    }
  }
}
