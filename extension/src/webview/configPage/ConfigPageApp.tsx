import { DEFAULT_ENV_CONFIG } from '../../shared/configDefaults';
import * as React from 'react';
import { useSaveShortcut } from '../useSaveShortcut';
import {
  ConfigProvider,
  Modal,
  Layout,
  Form,
  Input,
  Button,
  Alert,
  notification,
  Tabs,
  Tooltip,
  Dropdown,
  Switch,
} from 'antd';
import type { BudgetStatus } from '../../shared/gatewayBudget';
import { GatewayUsagePanel } from './GatewayUsagePanel';
import { ArrowLeftOutlined, BarChartOutlined, SaveOutlined, RocketOutlined, ReloadOutlined, MoreOutlined, CompassOutlined, SkinOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  AiCliGatewayStatus,
  ClaudeModelOption,
} from './claudeCodeTypes';
import type { TokenUsageRecord } from './gatewayUsageTypes';
import type { GatewayPrices, ModelPricingMap, PricingEditorState } from './modelPricing';
import type { VSCodeAPI, ConfigValues, WorkspaceInfo, BackendStatus, ValidationState, WebImportTargets, EasyPaperConfigValues } from './types';
import { AdvancedConfigSection, type AdvancedTopTab } from './AdvancedConfigSection';
import type { PythonEnvironmentOption } from './PythonEnvironmentPicker';
import { DefaultLlmConfigCard } from './DefaultLlmConfigCard';
import { LiteratureConfigSection } from './LiteratureConfigSection';
import { CodexDeviceLoginProvider } from './CodexDeviceLoginPanel';
import { inferProviderAuthMode } from '../../aiCli/providerAuth';
import { agentTools, CODEX_ACCOUNT_ID, type AgentTool } from '../../aiCli/agentTools';
import { AgentPreferences } from './agentPreferences';
import type { SetupClient } from '../../aiCli/providerSetup';
import { subscriptionTarget } from '../../aiCli/providerSetup';
import { ClaudeAccountProvider } from './ClaudeAccountPanel';
import type { AgentSection } from './AgentHub';
import { AiCliConfigSection } from './AiCliConfigSection';
import {
  WebConfigImportPanel,
  type DeviceAuthState,
  type PendingWebImport,
} from './WebConfigImportPanel';
import { FeatureWalkthrough } from './FeatureWalkthrough';
import { ConfigSetupWizard, type GuideTarget, type WizardStep } from './ConfigSetupWizard';
import { ConfigStatusDashboard } from './ConfigStatusDashboard';
import { ENV_LLM_SLOT } from './envLlmSlots';
import { supportsProviderUsageQuery } from '../../shared/providerUsage';
import {
  ADVANCED_VALIDATION_KEYS,
  type AdvancedValidationKey,
  getAdvancedKeyFingerprint,
} from './advancedValidation';
import { modelValidationInput } from '../../shared/defaultModelConfig';
import { PageHeading } from '../PageHeading';
import { ThemePicker } from './ThemePicker';
import { useVscodeTheme } from '../theme';
import 'antd/dist/reset.css';

const { Content } = Layout;

// The toolbar can wrap under the save hint. Keep adjacent actions clickable.
const saveHintStyles = { root: { pointerEvents: 'none' } } as const;

function modelListConnection({ llmApiBase, llmApiKey, llmApiType }: ConfigValues): string {
  return JSON.stringify([llmApiBase?.trim(), llmApiKey, llmApiType || 'openai']);
}

const DEFAULT_VALUES: ConfigValues = {
  ...DEFAULT_ENV_CONFIG,
  llmApiKey: '',
  pythonPath: '',
  llmThinking: '',
  llmApiType: 'openai',
  llmTemperature: '',
  llmThinkingFormat: '',
  coderLlmApiKey: '',
  coderLlmApiBase: '',
  coderLlmModel: '',
  coderLlmThinking: '',
  coderLlmApiType: '',
  coderLlmTemperature: '',
  coderLlmThinkingFormat: '',
  embeddingApiKey: '',
  embeddingApiBase: '',
  literatureSearchApiKey: '',
};

const DEFAULT_EASYPAPER_VALUES: EasyPaperConfigValues = {
  llmModelName: '',
  llmApiKey: '',
  llmBaseUrl: '',
  vlmEnabled: false,
  vlmProvider: 'openai',
  vlmModel: '',
  vlmApiKey: '',
  vlmBaseUrl: '',
};

type ConfigPageTab = 'overview' | 'simulation' | 'specialized' | 'literature' | 'cli';

interface ConfigPageAppProps {
  vscode: VSCodeAPI;
}

export const ConfigPageApp: React.FC<ConfigPageAppProps> = ({ vscode }) => {
  const { t, i18n } = useTranslation();
  const { palette, themeConfig } = useVscodeTheme();
  const [form] = Form.useForm<ConfigValues>();
  const [easyPaperForm] = Form.useForm<EasyPaperConfigValues>();
  const watchedValues = Form.useWatch([], { form, preserve: true }) as Partial<ConfigValues> | undefined;
  const currentValues = watchedValues || {};
  const [savedEnvConfig, setSavedEnvConfig] = React.useState<Partial<ConfigValues>>({});
  const hasText = (value?: string) => Boolean(value && value.trim());

  const effectiveConfigValues = React.useMemo(
    (): ConfigValues =>
      ({
        ...DEFAULT_VALUES,
        ...savedEnvConfig,
        ...form.getFieldsValue(true),
        ...currentValues,
      }) as ConfigValues,
    [currentValues, form, savedEnvConfig]
  );

  const effectiveConfigRef = React.useRef(effectiveConfigValues);
  effectiveConfigRef.current = effectiveConfigValues;

  const getConfigValuesForValidation = React.useCallback((): ConfigValues => effectiveConfigValues, [effectiveConfigValues]);

  const defaultLlmModel = (effectiveConfigValues.llmModel || DEFAULT_VALUES.llmModel || '').trim();
  const defaultLlmApiBase = (effectiveConfigValues.llmApiBase || DEFAULT_VALUES.llmApiBase || '').trim();
  const hasDefaultLlmKey = hasText(effectiveConfigValues.llmApiKey);

  const getEffectiveApiKey = (values: Partial<ConfigValues>, llmType: string): string => {
    switch (llmType) {
      case 'coder':
        return (values.coderLlmApiKey || values.llmApiKey || '').trim();
      case 'embedding':
        return (values.embeddingApiKey || values.llmApiKey || '').trim();
      default:
        return (values.llmApiKey || '').trim();
    }
  };

  const getEffectiveApiBase = (values: Partial<ConfigValues>, llmType: string): string => {
    switch (llmType) {
      case 'coder':
        return (values.coderLlmApiBase || values.llmApiBase || '').trim();
      case 'embedding':
        return (values.embeddingApiBase || values.llmApiBase || '').trim();
      default:
        return (values.llmApiBase || '').trim();
    }
  };

  const getValidationDisabledReason = (llmType: string, values: Partial<ConfigValues>): string | null => {
    if (llmType === 'default') {
      if (!hasText(values.llmApiKey)) {
        return t('configPage.notifications.apiKeyMissing');
      }
      if (!hasText(values.llmApiBase)) {
        return t('configPage.notifications.apiBaseMissing');
      }
      return null;
    }

    if (llmType === 'literature') {
      if (!hasText(values.literatureSearchMcpUrl)) { return t('configPage.validation.literatureUrlRequired'); }
      return hasText(values.literatureSearchApiKey) ? null : t('configPage.validation.literatureAuthRequired');
    }

    const apiKey = getEffectiveApiKey(values, llmType);
    if (!hasText(apiKey)) {
      return t('configPage.validation.needsApiKey');
    }

    const apiBase = getEffectiveApiBase(values, llmType);
    if (!hasText(apiBase)) {
      return t('configPage.validation.needsApiBase');
    }

    return null;
  };

  const defaultValidateDisabledReason = getValidationDisabledReason('default', effectiveConfigValues);
  const coderValidateDisabledReason = getValidationDisabledReason('coder', effectiveConfigValues);
  const embeddingValidateDisabledReason = getValidationDisabledReason('embedding', effectiveConfigValues);
  const pythonValidateDisabledReason = null;
  const literatureValidateDisabledReason = getValidationDisabledReason('literature', effectiveConfigValues);
  const [loading, setLoading] = React.useState(false);
  const [savingEasyPaper, setSavingEasyPaper] = React.useState(false);
  const [startingBackend, setStartingBackend] = React.useState(false);
  const [workspaceInfo, setWorkspaceInfo] = React.useState<WorkspaceInfo>({ hasWorkspace: false });

  // Validation status for each LLM type
  const [validationState, setValidationState] = React.useState<Record<string, ValidationState>>({
    default: { validating: false, valid: null, error: null },
    coder: { validating: false, valid: null, error: null },
    embedding: { validating: false, valid: null, error: null },
    python: { validating: false, valid: null, error: null },
    literature: { validating: false, valid: null, error: null },
  });

  const [autoStart, setAutoStart] = React.useState<{ enabled: boolean; workspace: boolean }>();
  const [updatingAutoStart, setUpdatingAutoStart] = React.useState(false);
  const [backendStatus, setBackendStatus] = React.useState<BackendStatus>({ isRunning: false });
  const [aiCliGatewayStatus, setAiCliGatewayStatus] = React.useState<AiCliGatewayStatus>({
    enabled: false,
    running: false,
    routeClaude: false,
    routeCodex: false,
  });
  const [gatewayToggling, setGatewayToggling] = React.useState(false);
  const [claudeProviders, setClaudeProviders] = React.useState<import('./aiCliProviderTypes').AiCliProviderRecord[]>([]);
  const modelRequestIds = React.useRef<Record<string, number>>({});
  // Keep only the current connection in memory across wizard steps.
  const [defaultModelsConnection, setDefaultModelsConnection] = React.useState('');
  const nextModelRequestId = React.useRef(0);
  const [modelsByProvider, setModelsByProvider] = React.useState<Record<string, ClaudeModelOption[]>>({});
  const [modelsLoadingByProvider, setModelsLoadingByProvider] = React.useState<Record<string, boolean>>({});
  const [modelsErrorByProvider, setModelsErrorByProvider] = React.useState<Record<string, string | null>>({});
  const [claudeProvidersLoading, setClaudeProvidersLoading] = React.useState(false);
  const [gatewaySection, setGatewaySection] = React.useState<AgentSection>('providers');
  const [enabled, setEnabledAgents] = React.useState<readonly AgentTool[]>(agentTools);
  const [selectedClient, setSelectedClient] = React.useState<AgentTool>();
  const clients = enabled.filter((tool): tool is SetupClient => tool !== 'antigravity');
  const tool = selectedClient && enabled.includes(selectedClient) ? selectedClient : enabled[0];
  const client = tool === 'antigravity' ? clients[0] : tool;
  const selectClient = (role: AgentTool) => {
    setSelectedClient(role);
    vscode.postMessage({ command: 'gatewaySelectClient', role });
  };
  const [usageOpen, setUsageOpen] = React.useState(false);
  const [gatewayNotice, setGatewayNotice] = React.useState<{ text: string; error?: boolean }>();
  const [usageNotice, setUsageNotice] = React.useState<{ text: string; error?: boolean }>();
  const usagePage = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (!usageOpen) { return; }
    const source = document.activeElement;
    const scrollTop = window.scrollY;
    usagePage.current?.focus();
    window.scrollTo(0, 0);
    return () => {
      window.requestAnimationFrame(() => {
        if (source instanceof HTMLElement) { source.focus({preventScroll: true}); }
        window.scrollTo(0, scrollTop);
      });
    };
  }, [usageOpen]);
  React.useEffect(() => {
    if (!gatewayNotice || gatewayNotice.error) { return; }
    const timer = window.setTimeout(() => setGatewayNotice(undefined), 8000);
    return () => window.clearTimeout(timer);
  }, [gatewayNotice]);
  const [budget, setBudget] = React.useState<BudgetStatus | null>();
  const [savingBudget, setSavingBudget] = React.useState(false);
  const [gatewayUsageRecords, setGatewayUsageRecords] = React.useState<TokenUsageRecord[]>([]);
  const visibleUsage = React.useMemo(() => enabled.length
    ? gatewayUsageRecords.filter(row => enabled.includes(row.app)) : gatewayUsageRecords, [gatewayUsageRecords, enabled]);
  const [lastUsageScan, setLastUsageScan] = React.useState<number>();
  const [gatewayUsageLoading, setGatewayUsageLoading] = React.useState(false);
  const [pageVisible, setPageVisible] = React.useState(true);
  const [providerUsage, setProviderUsage] = React.useState<
    Record<string, import('./claudeCodeTypes').ProviderUsageQueryResult & { loading?: boolean }>
  >({});
  const usageRequestCounter = React.useRef(0);
  const latestUsageRequest = React.useRef(new Map<string, number>());
  const [refreshingPricing, setRefreshingPricing] = React.useState(false);
  const [pricingEditor, setPricingEditor] = React.useState<PricingEditorState>('closed');
  const [gatewayPrices, setGatewayPrices] = React.useState<GatewayPrices>({ custom: {}, remote: {} });
  const [advancedTopTab, setAdvancedTopTab] = React.useState<AdvancedTopTab>('models');
  const [pageTab, setPageTab] = React.useState<ConfigPageTab>('overview');
  const [pythonEnvironmentOptions, setPythonEnvironmentOptions] = React.useState<PythonEnvironmentOption[]>([]);
  const [pythonEnvironmentScanning, setPythonEnvironmentScanning] = React.useState(false);
  const [pickTheme, setPickTheme] = React.useState(false);
  const [resetOpen, setResetOpen] = React.useState(false);
  const [guideTarget, setGuideTarget] = React.useState<GuideTarget | null>(null);
  const [wizardMode, setWizardMode] = React.useState(false);
  const [wizardStep, setWizardStep] = React.useState<WizardStep>('import');
  const [wizardError, setWizardError] = React.useState<string | null>(null);
  const [deviceAuth, setDeviceAuth] = React.useState<DeviceAuthState>({ status: 'idle' });
  const [pendingWebImport, setPendingWebImport] = React.useState<PendingWebImport | null>(null);
  const [webImportApplying, setWebImportApplying] = React.useState(false);
  const wizardBusy = loading || startingBackend || validationState.default.validating || webImportApplying;
  const webImportApplyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const WEB_IMPORT_APPLY_TIMEOUT_MS = 30_000;
  const pageSectionRef = React.useRef<HTMLDivElement>(null);
  const pythonSectionRef = React.useRef<HTMLDivElement>(null);
  const claudeSectionRef = React.useRef<HTMLDivElement>(null);
  const pendingStartBackendRef = React.useRef(false);
  const advancedKeyPrevFingerprintRef = React.useRef<Partial<Record<AdvancedValidationKey, string>>>({});
  const advancedKeyValidFingerprintRef = React.useRef<Partial<Record<AdvancedValidationKey, string>>>({});
  const defaultValidFingerprintRef = React.useRef<string | null>(null);
  const validationSequenceRef = React.useRef(0);
  const pendingValidationRef = React.useRef<Record<string, { requestId: number; fingerprint: string }>>({});
  const advancedKeyValidateTimersRef = React.useRef<
    Partial<Record<AdvancedValidationKey, ReturnType<typeof setTimeout>>>
  >({});
  const ADVANCED_CHANGE_VALIDATE_DELAY_MS = 1500;
  const cancelScheduledValidation = React.useCallback((key: AdvancedValidationKey) => {
    clearTimeout(advancedKeyValidateTimersRef.current[key]);
    delete advancedKeyValidateTimersRef.current[key];
  }, []);

  const getDefaultLlmFingerprint = React.useCallback(
    (values = effectiveConfigValues) => modelValidationInput(values),
    [effectiveConfigValues.llmApiBase, effectiveConfigValues.llmApiKey, effectiveConfigValues.llmModel, effectiveConfigValues.llmApiType, effectiveConfigValues.llmThinking, effectiveConfigValues.llmThinkingFormat, effectiveConfigValues.llmTemperature]
  );

  React.useEffect(() => {
    const fingerprint = getDefaultLlmFingerprint();
    if (pendingValidationRef.current.default?.fingerprint !== fingerprint) {
      delete pendingValidationRef.current.default;
    }
    const valid = defaultValidFingerprintRef.current === fingerprint ? true : null;
    setValidationState((previous) => {
      const current = previous.default;
      if (current.valid === valid && !current.validating && !current.error) { return previous; }
      return { ...previous, default: { validating: false, valid, error: null } };
    });
  }, [getDefaultLlmFingerprint]);

  const markValidFingerprint = React.useCallback(
    (kind: string) => {
      if (kind === 'default') {
        defaultValidFingerprintRef.current = getDefaultLlmFingerprint();
        return;
      }
      if ((ADVANCED_VALIDATION_KEYS as readonly string[]).includes(kind)) {
        const key = kind as AdvancedValidationKey;
        advancedKeyValidFingerprintRef.current[key] = getAdvancedKeyFingerprint(
          key,
          effectiveConfigValues
        );
      }
    },
    [effectiveConfigValues, getDefaultLlmFingerprint]
  );

  const isStillValid = React.useCallback(
    (kind: string): boolean => {
      const state = validationState[kind];
      if (state?.valid !== true) {
        return false;
      }
      if (kind === 'default') {
        return defaultValidFingerprintRef.current === getDefaultLlmFingerprint();
      }
      if ((ADVANCED_VALIDATION_KEYS as readonly string[]).includes(kind)) {
        const key = kind as AdvancedValidationKey;
        return (
          advancedKeyValidFingerprintRef.current[key] ===
          getAdvancedKeyFingerprint(key, effectiveConfigValues)
        );
      }
      return false;
    },
    [effectiveConfigValues, getDefaultLlmFingerprint, validationState]
  );

  const jumpToPage = React.useCallback((tab: ConfigPageTab, subTab?: AdvancedTopTab) => {
    setGuideTarget(null);
    setPageTab(tab);
    if (tab === 'specialized' && subTab) {
      setAdvancedTopTab(subTab);
    }
    window.requestAnimationFrame(() => pageSectionRef.current?.scrollIntoView({ block: 'nearest' }));
  }, []);

  const jumpToAdvanced = React.useCallback((tab: AdvancedTopTab | 'literature' | 'claude' = 'models') => {
    if (tab === 'literature') {
      jumpToPage('literature');
      return;
    }
    if (tab === 'claude') {
      setUsageOpen(false);
      setGatewaySection(enabled.length ? 'providers' : 'agents');
      jumpToPage('cli');
      return;
    }
    jumpToPage('specialized', tab);
  }, [enabled.length, jumpToPage]);

  const saveDisabledReason = React.useMemo((): string | null => {
    if (!workspaceInfo.hasWorkspace) {
      return t('configPage.noWorkspaceHint');
    }
    if (!hasText(effectiveConfigValues.llmApiKey)) {
      return t('configPage.notifications.apiKeyMissing');
    }
    if (!hasText(effectiveConfigValues.llmApiBase)) {
      return t('configPage.notifications.apiBaseMissing');
    }
    return null;
  }, [effectiveConfigValues.llmApiBase, effectiveConfigValues.llmApiKey, t, workspaceInfo.hasWorkspace]);

  const editingGateway = pageTab === 'cli' && !wizardMode;
  const editingLiterature = pageTab === 'literature' && !wizardMode;
  const literatureDirty = (['literatureSearchMcpUrl', 'literatureSearchApiKey'] as const)
    .some(key => effectiveConfigValues[key] !== (savedEnvConfig[key] ?? DEFAULT_VALUES[key]));
  const pendingConfig = React.useRef<ConfigValues | null>(null);
  const pendingLiterature = React.useRef<Pick<ConfigValues, 'literatureSearchMcpUrl' | 'literatureSearchApiKey'> | null>(null);
  const canSave = !saveDisabledReason;
  const canSaveAndStart = canSave && !startingBackend;

  const hasPersistedLlmConfig =
    hasDefaultLlmKey && hasText(effectiveConfigValues.llmApiBase);

  const isReadyForDashboard = React.useMemo(
    () => workspaceInfo.hasWorkspace && hasPersistedLlmConfig,
    [hasPersistedLlmConfig, workspaceInfo.hasWorkspace]
  );

  const overviewVisible = !wizardMode && pageTab === 'overview';
  const showUsageChart =
    isReadyForDashboard &&
    overviewVisible &&
    aiCliGatewayStatus.enabled;

  const handleWizardStepChange = React.useCallback((nextStep: WizardStep) => {
    setWizardError(null);
    setWizardStep(nextStep);
  }, []);

  const handleCompleteWizard = React.useCallback(() => {
    setWizardMode(false);
    setPageTab('overview');
    vscode.postMessage({ command: 'markInitialSetupCompleted' });
  }, [vscode]);

  const handleExitWizard = React.useCallback(() => setWizardMode(false), []);

  const openWizard = React.useCallback((step: WizardStep = 'import') => {
    setGuideTarget(null);
    setWizardMode(true);
    handleWizardStepChange(step);
  }, [handleWizardStepChange]);

  const firstConnection = overviewVisible && workspaceInfo.hasWorkspace &&
    !workspaceInfo.hasCompletedInitialSetup && !hasPersistedLlmConfig;

  const watchBackend = pageVisible && (startingBackend ||
    (overviewVisible && workspaceInfo.hasWorkspace && !firstConnection) ||
    (wizardMode && ['save', 'backend', 'done'].includes(wizardStep)));

  React.useEffect(() => {
    if (!watchBackend) { return; }
    const refresh = () => vscode.postMessage({ command: 'requestBackendStatus' });
    refresh();
    const intervalId = window.setInterval(refresh, startingBackend ? 1000 : 3000);
    return () => window.clearInterval(intervalId);
  }, [watchBackend, startingBackend, vscode]);

  const handleScanPythonEnvironments = React.useCallback(() => {
    setPythonEnvironmentScanning(true);
    vscode.postMessage({ command: 'discoverPythonEnvironments' });
  }, [vscode]);

  React.useEffect(() => {
    if (!wizardMode && pageTab === 'specialized' && advancedTopTab === 'python') {
      handleScanPythonEnvironments();
    }
  }, [handleScanPythonEnvironments, wizardMode, pageTab, advancedTopTab]);

  const resetWorkspaceValidationState = () => {
    for (const key of ADVANCED_VALIDATION_KEYS) {
      const timer = advancedKeyValidateTimersRef.current[key];
      if (timer) {
        clearTimeout(timer);
      }
    }
    advancedKeyValidateTimersRef.current = {};
    pendingValidationRef.current = {};
    advancedKeyPrevFingerprintRef.current = {};
    advancedKeyValidFingerprintRef.current = {};
    defaultValidFingerprintRef.current = null;
    setValidationState({
      default: { validating: false, valid: null, error: null },
      coder: { validating: false, valid: null, error: null },
      embedding: { validating: false, valid: null, error: null },
      python: { validating: false, valid: null, error: null },
      literature: { validating: false, valid: null, error: null },
    });
    vscode.postMessage({ command: 'clearDefaultLlmValidation' });
  };

  const handleResetWorkspaceDefaults = () => {
    resetWorkspaceValidationState();
    setSavedEnvConfig({});
    form.setFieldsValue(DEFAULT_VALUES);
    notification.info({
      message: t('configPage.resetWorkspaceDefaults'),
      placement: 'top',
    });
  };

  const clearWebImportApplyTimer = React.useCallback(() => {
    if (webImportApplyTimerRef.current) {
      clearTimeout(webImportApplyTimerRef.current);
      webImportApplyTimerRef.current = null;
    }
  }, []);

  const applyImportedWebConfig = React.useCallback((targets: WebImportTargets) => {
    setWebImportApplying(true);
    clearWebImportApplyTimer();
    webImportApplyTimerRef.current = setTimeout(() => {
      setWebImportApplying(false);
      notification.error({ message: t('configPage.webImport.applyTimeout') });
    }, WEB_IMPORT_APPLY_TIMEOUT_MS);
    vscode.postMessage({ command: 'applyWebImport', targets });
  }, [clearWebImportApplyTimer, t, vscode]);

  const saveEasyPaperConfig = React.useCallback(() => {
    setSavingEasyPaper(true);
    easyPaperForm
      .validateFields()
      .then(() => {
        vscode.postMessage({ command: 'saveEasyPaperConfig', config: easyPaperForm.getFieldsValue(true) });
      })
      .catch(() => {
        setSavingEasyPaper(false);
        notification.warning({
          message: t('easyPaperConfig.validationFailed'),
          placement: 'top',
        });
      });
  }, [easyPaperForm, t, vscode]);

  const handleStartWebConfigImport = React.useCallback(() => {
    if (firstConnection) { openWizard(); }
    setDeviceAuth({ status: 'starting' });
    vscode.postMessage({ command: 'startCasdoorDeviceAuth' });
  }, [firstConnection, openWizard, vscode]);

  const handleCancelWebConfigImport = React.useCallback(() => {
    vscode.postMessage({ command: 'cancelCasdoorDeviceAuth' });
    setDeviceAuth({ status: 'idle' });
  }, [vscode]);

  const webImportPanel = React.useCallback(
    (variant: 'wizard' | 'header') => (
      <WebConfigImportPanel
        t={t}
        vscode={vscode}
        deviceAuth={deviceAuth}
        pendingImport={pendingWebImport}
        applying={webImportApplying}
        onStart={handleStartWebConfigImport}
        onCancel={handleCancelWebConfigImport}
        onConfirm={applyImportedWebConfig}
        guided={variant === 'wizard'}
        onDismissConfirm={() => {
          vscode.postMessage({ command: 'dismissWebConfigImport' });
          clearWebImportApplyTimer();
          setWebImportApplying(false);
          setPendingWebImport(null);
          setDeviceAuth({ status: 'idle', cached: true });
        }}
      />
    ),
    [
      applyImportedWebConfig,
      clearWebImportApplyTimer,
      deviceAuth,
      handleCancelWebConfigImport,
      handleStartWebConfigImport,
      pendingWebImport,
      t,
      vscode,
      webImportApplying,
    ]
  );

  const resolveClaudeModelsFetchError = React.useCallback(
    (code: string) => {
      const key = `claudeCodeConfig.modelsFetchErrors.${code}`;
      const translated = t(key);
      return translated === key ? t('claudeCodeConfig.modelsFetchErrors.unknown') : translated;
    },
    [t]
  );

  const handleGatewayRouteToggle = React.useCallback(
    (target: 'claude' | 'codex', enabled: boolean, providerId?: string) => {
      setGatewayToggling(true);
      vscode.postMessage({ command: 'gatewaySetRoute', routeTarget: target, enabled, ...(providerId && { providerId }) });
    },
    [vscode]
  );

  const handleQueryProviderUsage = React.useCallback(
    (providerId: string, force = false) => {
      if (latestUsageRequest.current.has(providerId)) { return; }
      const requestId = ++usageRequestCounter.current;
      latestUsageRequest.current.set(providerId, requestId);
      setProviderUsage((prev) => ({
        ...prev,
        [providerId]: { ...(prev[providerId] ?? { ok: false }), loading: true },
      }));
      vscode.postMessage({ command: 'gatewayQueryProviderUsage', providerId, force, requestId });
    },
    [vscode]
  );

  const handleSaveClaudeProvider = React.useCallback(
    (provider: import('./aiCliProviderTypes').AiCliProviderRecord) => {
      setClaudeProvidersLoading(true);
      vscode.postMessage({ command: 'gatewayUpdateProvider', provider });
      latestUsageRequest.current.delete(provider.id);
      setProviderUsage((previous) => {
        const next = { ...previous };
        delete next[provider.id];
        return next;
      });
    },
    [vscode]
  );

  const addRequest = React.useRef(0);
  const pendingAdd = React.useRef<{ requestId: number; created?: (id: string) => void } | undefined>(undefined);
  const handleAddClaudeProvider = React.useCallback(
    (draft: Omit<import('./aiCliProviderTypes').AiCliProviderRecord, 'id'>, created?: (id: string) => void) => {
      if (pendingAdd.current) { return; }
      const requestId = ++addRequest.current;
      pendingAdd.current = { requestId, created };
      setClaudeProvidersLoading(true);
      vscode.postMessage({ command: 'gatewaySaveProvider', provider: draft, requestId });
    },
    [vscode]
  );

  const handleRemoveClaudeProvider = React.useCallback(
    (id: string) => {
      vscode.postMessage({ command: 'gatewayRemoveProvider', providerId: id });
    },
    [vscode]
  );

  const handleActivateClaudeProvider = React.useCallback(
    (id: string, role: 'claude' | 'codex') => {
      setClaudeProvidersLoading(true);
      setGatewayToggling(true);
      vscode.postMessage({ command: 'gatewayActivateProvider', providerId: id, role });
    },
    [vscode]
  );

  const activateSubscription = (role: 'claude' | 'codex') => {
    const target = subscriptionTarget(claudeProviders, role);
    if (target.draft) { handleAddClaudeProvider(target.draft); }
    else { handleActivateClaudeProvider(target.existingId, role); }
  };

  const handleFailoverChange = React.useCallback(
    (role: SetupClient, change: { order: string[] } | { enabled: boolean }) => {
      setGatewayToggling(true);
      vscode.postMessage({ command: 'gatewaySetFailover', role, ...change });
    },
    [vscode]
  );

  const handleFetchProviderModels = React.useCallback(
    (providerId: string, baseUrl: string, apiKey: string, apiKind?: 'anthropic' | 'openai', keyRef?: string) => {
      const requestId = ++nextModelRequestId.current;
      modelRequestIds.current[providerId] = requestId;
      setModelsByProvider((prev) => ({ ...prev, [providerId]: [] }));
      setModelsErrorByProvider((prev) => ({ ...prev, [providerId]: null }));
      const canFetch = Boolean((keyRef || apiKey?.trim()) && baseUrl?.trim());
      setModelsLoadingByProvider((prev) => ({ ...prev, [providerId]: canFetch }));
      if (canFetch) {
        vscode.postMessage({ command: 'fetchClaudeModels', baseUrl, apiKey, providerId, apiKind, requestId, keyRef });
      }
    },
    [vscode]
  );

  const handleFetchEnvModels = React.useCallback(
    (slotId: string, baseUrl: string, apiKey: string, apiKind: 'openai' | 'anthropic' = 'openai') => {
      handleFetchProviderModels(slotId, baseUrl, apiKey, apiKind);
    },
    [handleFetchProviderModels]
  );

  const currentConnection = modelListConnection(effectiveConfigValues);
  const handleFetchDefaultLlmModels = React.useCallback(() => {
    setDefaultModelsConnection(currentConnection);
    handleFetchEnvModels(
      ENV_LLM_SLOT.default,
      effectiveConfigValues.llmApiBase,
      effectiveConfigValues.llmApiKey,
      effectiveConfigValues.llmApiType || 'openai'
    );
  }, [currentConnection, effectiveConfigValues.llmApiBase, effectiveConfigValues.llmApiKey, effectiveConfigValues.llmApiType, handleFetchEnvModels]);

  const handleShowClaudeGatewayLog = React.useCallback(() => {
    vscode.postMessage({ command: 'gatewayShowLog' });
  }, [vscode]);

  const handleRefreshUsage = React.useCallback(() => {
    setGatewayUsageLoading(true);
    vscode.postMessage({ command: 'gatewayGetUsage' });
  }, [vscode]);

  const checkCodex = pageVisible && editingGateway && enabled.includes('codex') &&
    (gatewaySection === 'providers' || gatewaySection === 'accounts');
  React.useEffect(() => {
    if (checkCodex) { vscode.postMessage({ command: 'checkCodexLogin' }); }
  }, [checkCodex, vscode]);

  const providerUsageVisible = pageVisible && !wizardMode && (showUsageChart || pageTab === 'cli');
  const inlineUsage = editingGateway && gatewaySection === 'usage';
  const usageVisible = pageVisible && (showUsageChart || usageOpen || inlineUsage);
  React.useEffect(() => {
    if (!usageOpen && gatewaySection !== 'usage') { setUsageNotice(undefined); }
  }, [gatewaySection, usageOpen]);
  React.useEffect(() => {
    if (!usageVisible) {
      return;
    }
    const refresh = () => {
      vscode.postMessage({ command: 'gatewayUsageVisibility', visible: !document.hidden });
      if (!document.hidden) { handleRefreshUsage(); }
    };
    refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) { vscode.postMessage({ command: 'gatewayGetUsage' }); }
    }, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      vscode.postMessage({ command: 'gatewayUsageVisibility', visible: false });
    };
  }, [usageVisible, handleRefreshUsage, vscode]);

  const handleClearUsage = React.useCallback(() => {
    vscode.postMessage({ command: 'gatewayClearUsage' });
  }, [vscode]);

  React.useEffect(() => {
    if (!providerUsageVisible) { return; }
    const refresh = () => {
      if (document.hidden) { return; }
      for (const provider of claudeProviders) {
        const active = (provider.activeClaude && enabled.includes('claude')) ||
          (provider.activeCodex && enabled.includes('codex'));
        if (active && supportsProviderUsageQuery(provider.baseUrl, {
          apiKind: provider.apiKind, authMode: inferProviderAuthMode(provider), usageQuery: provider.usageQuery,
        })) { handleQueryProviderUsage(provider.id); }
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [providerUsageVisible, enabled, claudeProviders, handleQueryProviderUsage]);

  const handleGetPricing = React.useCallback(() => {
    setPricingEditor('editing');
    vscode.postMessage({ command: 'gatewayGetPricing' });
  }, [vscode]);

  const handleRefreshPricing = React.useCallback(() => {
    setRefreshingPricing(true);
    vscode.postMessage({ command: 'gatewayRefreshPricing' });
  }, [vscode]);

  const handleSavePricing = React.useCallback((pricing: ModelPricingMap) => {
    setPricingEditor('saving');
    vscode.postMessage({ command: 'gatewaySavePricing', pricing });
  }, [vscode]);

  const handleRestartCodex = React.useCallback(() => {
    vscode.postMessage({ command: 'restartCodexCli' });
  }, [vscode]);

  const handleRestartClaude = React.useCallback(() => {
    vscode.postMessage({ command: 'restartClaudeCli' });
  }, [vscode]);

  const handleSyncClaudeConfig = React.useCallback(() => {
    vscode.postMessage({ command: 'syncClaudeConfigFiles' });
  }, [vscode]);

  const handleSyncCodexConfig = React.useCallback(() => {
    vscode.postMessage({ command: 'syncCodexConfigFiles' });
  }, [vscode]);

  const handleSaveOutboundProxy = React.useCallback((url: string) => {
    vscode.postMessage({ command: 'gatewaySetOutboundProxy', url });
  }, [vscode]);

  const handleRectifierChange = React.useCallback((settings: Record<string, boolean>) => {
    vscode.postMessage({ command: 'gatewaySetRectifier', settings });
  }, [vscode]);

  const handleOptimizerChange = React.useCallback((settings: Record<string, boolean>) => {
    vscode.postMessage({ command: 'gatewaySetOptimizer', settings });
  }, [vscode]);

  const handleRefreshCodexOfficialLogin = React.useCallback(() => {
    vscode.postMessage({ command: 'refreshCodexOfficialLogin' });
  }, [vscode]);

  const submitValidation = React.useCallback(
    (llmType: string, values: ConfigValues, options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      const sendValidation = (command: 'validateConfig' | 'validatePython' | 'validateLiteratureSearch') => {
        const requestId = ++validationSequenceRef.current;
        const fingerprint = llmType === 'default' ? getDefaultLlmFingerprint(values) : getAdvancedKeyFingerprint(llmType as AdvancedValidationKey, values);
        pendingValidationRef.current[llmType] = { requestId, fingerprint };
        vscode.postMessage({ command, config: values, llmType, requestId });
      };
      const failLocal = (error: string) => {
        setValidationState((prev) => ({
          ...prev,
          [llmType]: { validating: false, valid: false, error },
        }));
        if (!silent) {
          notification.warning({
            message: t('configPage.validationFailed'),
            description: error,
            placement: 'top',
          });
        }
      };

      if (llmType === 'python') {
        setValidationState((prev) => ({
          ...prev,
          python: { validating: true, valid: null, error: null },
        }));
        sendValidation('validatePython');
        return;
      }

      if (['coder', 'embedding'].includes(llmType)) {
        const effectiveApiKey = getEffectiveApiKey(values, llmType);
        if (!effectiveApiKey) {
          failLocal(t('configPage.validation.needsApiKey'));
          return;
        }
        const effectiveApiBase = getEffectiveApiBase(values, llmType);
        if (!effectiveApiBase) {
          failLocal(t('configPage.validation.needsApiBase'));
          return;
        }
        setValidationState((prev) => ({
          ...prev,
          [llmType]: { validating: true, valid: null, error: null },
        }));
        sendValidation('validateConfig');
        return;
      }

      if (llmType === 'default') {
        const missingField = !values.llmApiKey
          ? t('configPage.notifications.apiKeyMissing')
          : !values.llmApiBase
            ? t('configPage.notifications.apiBaseMissing')
            : '';
        if (missingField) {
          failLocal(missingField);
          return;
        }
        setValidationState((prev) => ({
          ...prev,
          default: { validating: true, valid: null, error: null },
        }));
        sendValidation('validateConfig');
        return;
      }

      if (llmType === 'literature') {
        const reason = getValidationDisabledReason('literature', values);
        if (reason) {
          failLocal(reason);
          return;
        }
        setValidationState((prev) => ({
          ...prev,
          literature: { validating: true, valid: null, error: null },
        }));
        sendValidation('validateLiteratureSearch');
      }
    },
    [t, vscode, getDefaultLlmFingerprint]
  );

  const validateAdvancedItem = React.useCallback(
    (key: AdvancedValidationKey, options?: { silent?: boolean; manual?: boolean }) => {
      const silent = options?.silent ?? !options?.manual;
      const manual = options?.manual ?? false;
      cancelScheduledValidation(key);
      if (!manual && isStillValid(key)) {
        return;
      }
      const configValues = getConfigValuesForValidation();
      submitValidation(key, configValues, { silent });
    },
    [cancelScheduledValidation, getConfigValuesForValidation, isStillValid, submitValidation]
  );

  const handleValidate = (llmType: string) => {
    const configValues = getConfigValuesForValidation();
    if (ADVANCED_VALIDATION_KEYS.includes(llmType as AdvancedValidationKey)) {
      validateAdvancedItem(llmType as AdvancedValidationKey, { silent: false, manual: true });
      return;
    }
    submitValidation(llmType, configValues, { silent: false });
  };

  const handleValidateDefault = React.useCallback(() => {
    submitValidation('default', getConfigValuesForValidation(), { silent: false });
  }, [getConfigValuesForValidation, submitValidation]);

  React.useEffect(() => {
    if (!workspaceInfo.hasWorkspace) {
      return;
    }

    const envValues = getConfigValuesForValidation();

    for (const key of ADVANCED_VALIDATION_KEYS) {
      const fingerprint = getAdvancedKeyFingerprint(key, envValues);
      const prev = advancedKeyPrevFingerprintRef.current[key];
      const validFingerprint = advancedKeyValidFingerprintRef.current[key];

      if (prev === undefined) {
        advancedKeyPrevFingerprintRef.current[key] = fingerprint;
        continue;
      }
      if (prev !== fingerprint || wizardMode || guideTarget) {
        cancelScheduledValidation(key);
      }
      if (prev === fingerprint) {
        continue;
      }

      advancedKeyPrevFingerprintRef.current[key] = fingerprint;
      delete pendingValidationRef.current[key];

      if (key !== 'literature' && fingerprint === validFingerprint) {
        setValidationState((prevState) => {
          const cur = prevState[key];
          if (cur?.valid === true && !cur.validating && !cur.error) {
            return prevState;
          }
          return {
            ...prevState,
            [key]: { validating: false, valid: true, error: null },
          };
        });
        continue;
      }

      setValidationState((prevState) => {
        const cur = prevState[key];
        if (cur?.valid === null && cur?.validating === false && !cur?.error) {
          return prevState;
        }
        return {
          ...prevState,
          [key]: { validating: false, valid: null, error: null },
        };
      });

      // Do not send a saved literature credential while the endpoint is being edited.
      if (key === 'literature' || wizardMode || guideTarget) { continue; }
      advancedKeyValidateTimersRef.current[key] = setTimeout(() => {
        validateAdvancedItem(key, { silent: true });
      }, ADVANCED_CHANGE_VALIDATE_DELAY_MS);
    }
  }, [
    cancelScheduledValidation,
    getConfigValuesForValidation,
    validateAdvancedItem,
    guideTarget,
    wizardMode,
    workspaceInfo.hasWorkspace,
  ]);

  React.useEffect(() => {
    return () => {
      for (const key of ADVANCED_VALIDATION_KEYS) {
        const timer = advancedKeyValidateTimersRef.current[key];
        if (timer) {
          clearTimeout(timer);
        }
      }
    };
  }, []);

  React.useEffect(() => {
    vscode.postMessage({ command: 'requestConfig' });
  }, [vscode]);

  React.useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = event.data as { command: string;[key: string]: any };

      if (message.command === 'showGatewayUsage') {
        setUsageOpen(true);
      } else if (message.command === 'gatewayFeedback') {
        setGatewayNotice({ text: message.text, error: message.error });
      } else if (message.command === 'initialConfig') {
        const config = message.config || {};
        setSavedEnvConfig(config);
        form.setFieldsValue({
          ...DEFAULT_VALUES,
          ...config,
        });
        if (message.modelValidated) {
          defaultValidFingerprintRef.current = modelValidationInput(config);
          setValidationState((prev) => ({
            ...prev,
            default: { validating: false, valid: true, error: null },
          }));
        } else {
          defaultValidFingerprintRef.current = null;
          setValidationState((prev) => ({
            ...prev,
            default: { validating: false, valid: null, error: null },
          }));
        }
      } else if (message.command === 'gatewayAgentPreferences') {
        setEnabledAgents(message.enabled);
        if (!message.enabled.length) {
          setGatewaySection(section => section === 'usage' ? section : 'agents');
        }
        setSelectedClient(message.client);
      } else if (message.command === 'aiCliGatewayStatus') {
        if (!message.background) { setGatewayToggling(false); }
        const statusMsg = message as { status?: AiCliGatewayStatus };
        if (statusMsg.status) {
          setAiCliGatewayStatus(statusMsg.status);
        }
      } else if (message.command === 'gatewayProvidersList') {
        const provMsg = message as { providers?: import('./aiCliProviderTypes').AiCliProviderRecord[] };
        const received = provMsg.providers ?? [];
        const fresh = new Map(received.map(p => [p.id, p]));
        const changed = claudeProviders.filter(p => {
          const next = fresh.get(p.id);
          return !next || p.keyRef !== next.keyRef || p.apiKey !== next.apiKey || p.baseUrl !== next.baseUrl || p.apiKind !== next.apiKind ||
            p.authMode !== next.authMode || p.authHeaderMode !== next.authHeaderMode ||
            JSON.stringify(p.usageQuery) !== JSON.stringify(next.usageQuery);
        });
        if (changed.length) {
          for (const p of changed) { latestUsageRequest.current.delete(p.id); }
          setProviderUsage(previous => {
            const next = { ...previous };
            for (const p of changed) { delete next[p.id]; }
            return next;
          });
        }
        setClaudeProviders(received);
        const pending = pendingAdd.current;
        if (pending && pending.requestId === message.requestId && message.createdId) {
          pendingAdd.current = undefined;
          if (pending.created) {
            pending.created(message.createdId);
            setGatewayNotice({ text: t('providerSetup.saved') });
          }
        }
        setClaudeProvidersLoading(Boolean(pendingAdd.current));
      } else if (message.command === 'casdoorDeviceAuthStarted') {
        const authMsg = message as {
          userCode?: string;
          verificationUri?: string;
          verificationUriComplete?: string;
          expiresIn?: number;
        };
        setDeviceAuth({
          status: 'waiting',
          userCode: authMsg.userCode,
          verificationUri: authMsg.verificationUri,
          verificationUriComplete: authMsg.verificationUriComplete,
          expiresIn: authMsg.expiresIn,
        });
      } else if (message.command === 'casdoorDeviceAuthPolling') {
        setDeviceAuth((prev) => ({ ...prev, status: 'polling' }));
      } else if (message.command === 'casdoorDeviceAuthFailed') {
        const msg = message as { error?: string };
        setDeviceAuth({ status: 'failed', error: msg.error });
      } else if (message.command === 'webConfigAuthCached') {
        setDeviceAuth(prev => ({ ...prev, cached: true }));
      } else if (message.command === 'webConfigImported') {
        setPendingWebImport(message as PendingWebImport & { command: 'webConfigImported' });
        setDeviceAuth({ status: 'idle', cached: true });
      } else if (message.command === 'webConfigApplyResult') {
        const msg = message as { command: 'webConfigApplyResult'; success: boolean; config?: Partial<ConfigValues>; models?: string[];
          easyPaperConfig?: Partial<EasyPaperConfigValues> };
        clearWebImportApplyTimer();
        setWebImportApplying(false);
        if (msg.success) {
          if (msg.config) {
            const merged = { ...form.getFieldsValue(true), ...msg.config };
            form.setFieldsValue(merged);
            setSavedEnvConfig(prev => ({ ...prev, ...msg.config }));
            resetWorkspaceValidationState();
            const slot = ENV_LLM_SLOT.default;
            delete modelRequestIds.current[slot];
            setDefaultModelsConnection(modelListConnection(merged));
            setModelsLoadingByProvider(prev => ({ ...prev, [slot]: false }));
            setModelsErrorByProvider(prev => ({ ...prev, [slot]: null }));
            setModelsByProvider(prev => ({ ...prev, [slot]: (msg.models ?? []).map(id => ({ id, name: id })) }));
          }
          if (msg.easyPaperConfig) { easyPaperForm.setFieldsValue(msg.easyPaperConfig); }
          setPendingWebImport(null);
          if (wizardMode && wizardStep === 'import') {
            handleWizardStepChange(msg.config ? 'simulation' : 'credentials');
          }
          notification.success({ message: t('configPage.webImport.success'), key: 'web-import', placement: 'bottomRight' });
        } else {
          notification.error({ message: t('configPage.webImport.failed'),
            description: t('configPage.webImport.gatewayApplyInvalid'), placement: 'top' });
        }
      } else if (message.command === 'initialEasyPaperConfig') {
        const msg = message as { config?: EasyPaperConfigValues; error?: string };
        if (msg.error) {
          notification.error({ message: t('easyPaperConfig.loadFailed'), description: msg.error });
          return;
        }
        easyPaperForm.setFieldsValue({
          ...DEFAULT_EASYPAPER_VALUES,
          ...msg.config,
        });
      } else if (message.command === 'easyPaperSaveResult') {
        const msg = message as { success?: boolean; error?: string };
        setSavingEasyPaper(false);
        if (msg.success) {
          notification.success({
            message: t('easyPaperConfig.saveSuccess'),
            placement: 'top',
          });
        } else {
          notification.error({
            message: t('easyPaperConfig.saveFailed'),
            description: msg.error,
            placement: 'top',
          });
        }
      } else if (message.command === 'gatewayBudgetSaved') {
        setSavingBudget(false);
        if (message.failed) {
          setUsageNotice({ text: t('claudeCodeConfig.budgetFailed'), error: true });
        } else {
          setUsageNotice(undefined);
          setBudget(message.budget);
        }
      } else if (message.command === 'gatewayUsageFailed') {
        setGatewayUsageLoading(false);
        setUsageNotice({ text: t('agentHub.loadFailed'), error: true });
      } else if (message.command === 'gatewayAccountSiteFailed') {
        setGatewayNotice({ text: t('agentHub.openFailed'), error: true });
      } else if (message.command === 'gatewayUsageData') {
        setUsageNotice(current => current?.text === t('agentHub.loadFailed') ? undefined : current);
        setBudget(message.budget ?? null);
        setGatewayUsageLoading(false);
        const usageMsg = message as {
          records?: TokenUsageRecord[];
          prices?: GatewayPrices;
          gatewayStatus?: AiCliGatewayStatus;
        };
        if (usageMsg.records) { setGatewayUsageRecords(usageMsg.records); }
        if (message.scannedAt) { setLastUsageScan(message.scannedAt); }
        if (usageMsg.prices) {
          setGatewayPrices(usageMsg.prices);
        }
        if (usageMsg.gatewayStatus) {
          setAiCliGatewayStatus(usageMsg.gatewayStatus);
        }
      } else if (message.command === 'configPageVisibility') {
        setPageVisible((message as { visible?: boolean }).visible !== false);
      } else if (message.command === 'gatewayPricingData' || message.command === 'gatewayPricingSaved') {
        if (message.refreshed) { setRefreshingPricing(false); }
        if (message.command === 'gatewayPricingSaved') {
          if (message.failed) {
            setPricingEditor('failed');
            return;
          }
          setPricingEditor('closed');
          setUsageNotice({ text: t('claudeCodeConfig.usagePricingSaved') });
        }
        if ('budget' in message) { setBudget(message.budget); }
        const priceMsg = message as Partial<GatewayPrices>;
        setGatewayPrices({ fiblab: priceMsg.fiblab, remote: priceMsg.remote ?? {}, custom: priceMsg.custom ?? {}, sources: priceMsg.sources, configured: priceMsg.configured });
      } else if (message.command === 'codexAccountChanged') {
        const clear = [CODEX_ACCOUNT_ID, ...claudeProviders.filter(p =>
          p.apiKind === 'openai' && inferProviderAuthMode(p) === 'subscription').map(p => p.id)];
        for (const id of clear) { latestUsageRequest.current.delete(id); }
        setProviderUsage(previous => {
          const next = { ...previous };
          for (const id of clear) { delete next[id]; }
          return next;
        });
      } else if (message.command === 'gatewayProviderUsageResult') {
        const uMsg = message as {
          providerId?: string;
          result?: import('./claudeCodeTypes').ProviderUsageQueryResult;
          requestId?: number;
        };
        if (uMsg.providerId && uMsg.result && uMsg.requestId === latestUsageRequest.current.get(uMsg.providerId)) {
          latestUsageRequest.current.delete(uMsg.providerId);
          setProviderUsage((prev) => ({
            ...prev,
            [uMsg.providerId!]: {
              ...uMsg.result!, loading: false,
              plans: uMsg.result!.ok ? uMsg.result!.plans : prev[uMsg.providerId!]?.plans,
              fetchedAt: uMsg.result!.fetchedAt ?? prev[uMsg.providerId!]?.fetchedAt,
              scope: uMsg.result!.scope ?? prev[uMsg.providerId!]?.scope,
            },
          }));
        }
      } else if (message.command === 'openSetupWizard') {
        if (!wizardMode && !guideTarget) { openWizard(); }
      } else if (message.command === 'navigateAdvanced') {
        const tab = message.tab ?? 'models';
        handleExitWizard();
        if (tab === 'agents') {
          setUsageOpen(false);
          setGatewaySection('agents');
          jumpToPage('cli');
        } else { jumpToAdvanced(tab); }
      } else if (message.command === 'workspaceInfo') {
        const info = (message.workspaceInfo || { hasWorkspace: false }) as WorkspaceInfo;
        setWorkspaceInfo(info);
      } else if (message.command === 'backendAutoStart') {
        setAutoStart({ enabled: message.enabled, workspace: message.workspace });
        setUpdatingAutoStart(false);
        if (message.error) {
          notification.error({ message: t('configPage.backend.autoStartFailed'), description: message.error });
        }
      } else if (message.command === 'backendStatus') {
        setBackendStatus(message.backendStatus || { isRunning: false });
      } else if (message.command === 'gatewayProviderSaveFailed') {
        if (pendingAdd.current?.requestId === message.requestId) { pendingAdd.current = undefined; }
        setClaudeProvidersLoading(Boolean(pendingAdd.current));
        setGatewayNotice({ text: t('claudeCodeConfig.saveFailed'), error: true });
      } else if (message.command === 'claudeModelsResult') {
        const msg = message as {
          success?: boolean;
          models?: ClaudeModelOption[];
          error?: string;
          detail?: string;
          providerId?: string;
          requestId?: number;
          apiKind?: 'anthropic' | 'openai';
          baseUrl?: string;
        };
        const pid = msg.providerId;
        if (!pid || msg.requestId === undefined || msg.requestId !== modelRequestIds.current[pid]) {
          return;
        }
        setModelsLoadingByProvider((prev) => ({ ...prev, [pid]: false }));
        if (msg.success && msg.models) {
          setModelsByProvider((prev) => ({ ...prev, [pid]: msg.models! }));
          setModelsErrorByProvider((prev) => ({ ...prev, [pid]: null }));
        } else {
          const errorText = resolveClaudeModelsFetchError(String(msg.error ?? 'unknown'));
          setModelsErrorByProvider((prev) => ({
            ...prev,
            [pid]: msg.detail ? `${errorText}: ${msg.detail}` : errorText,
          }));
        }
      } else if (message.command === 'pythonEnvironmentsResult') {
        const envMsg = message as { environments?: PythonEnvironmentOption[]; error?: string };
        setPythonEnvironmentScanning(false);
        setPythonEnvironmentOptions(envMsg.environments ?? []);
        if (envMsg.error) {
          notification.warning({
            message: t('configPage.python.scanFailed'),
            description: envMsg.error,
            placement: 'top',
          });
        }
      } else if (message.command === 'literatureSaveResult') {
        const saved = pendingLiterature.current;
        if (!saved) { return; }
        pendingLiterature.current = null;
        setLoading(false);
        if (message.success) {
          setSavedEnvConfig(prev => ({ ...prev, ...saved }));
        } else {
          notification.error({ message: t('configPage.notifications.saveFailed'), description: message.error });
        }
      } else if (message.command === 'saveResult') {
        const msg = message as { success?: boolean; error?: string; needsInit?: boolean };
        setLoading(false);
        const submitted = pendingConfig.current;
        pendingConfig.current = null;
        const startAfterSave = pendingStartBackendRef.current;
        pendingStartBackendRef.current = false;
        if (msg.success) {
          if (submitted) { setSavedEnvConfig(submitted); }
          if (wizardMode && wizardStep === 'save') {
            setWorkspaceInfo(prev => ({ ...prev, hasTopic: !msg.needsInit }));
            handleWizardStepChange(msg.needsInit ? 'topic' : 'backend');
            if (startAfterSave && !msg.needsInit && !backendStatus.isRunning) {
              setStartingBackend(true);
              vscode.postMessage({ command: 'startSavedBackend' });
            }
            return;
          }
          if (!wizardMode && isReadyForDashboard) {
            handleRefreshUsage();
          }
          if (startAfterSave) {
            setStartingBackend(true);
            vscode.postMessage({
              command: 'startSavedBackend',
            });
          } else {
            notification.success({
              message: t('configPage.notifications.saveSuccess'),
              description: msg.needsInit
                ? t('configPage.notifications.saveSuccessNextInit')
                : t('configPage.notifications.saveSuccessDesc'),
              placement: 'top',
            });
          }
        } else {
          setStartingBackend(false);
          if (wizardMode) {
            setWizardError(msg.error || t('configPage.notifications.saveFailed'));
          } else if (msg.error) {
            notification.error({
              message: t('configPage.notifications.saveFailed'),
              description: msg.error,
              placement: 'top',
            });
          }
        }
      } else if (message.command === 'projectInitializationResult') {
        const msg = message as { success?: boolean; error?: string };
        setLoading(false);
        if (msg.success) {
          setWorkspaceInfo(prev => ({ ...prev, hasTopic: true }));
          handleWizardStepChange('backend');
        } else {
          setWizardError(msg.error || t('configPage.setupGuide.initPending'));
        }
      } else if (message.command === 'startBackendResult') {
        const msg = message as { success?: boolean; error?: string };
        setStartingBackend(false);
        // A fast start can reply before React renders the transition from Save to Start.
        const guidedStart = wizardMode && (wizardStep === 'save' || wizardStep === 'backend');
        if (msg.success) {
          if (guidedStart) {
            setBackendStatus(prev => ({ ...prev, isRunning: true }));
            handleWizardStepChange('done');
          } else {
            notification.success({
              message: t('configPage.notifications.backendStarted', { defaultValue: 'Backend started successfully' }),
              placement: 'top',
            });
          }
        } else if (guidedStart) {
          setWizardError(msg.error || t('configPage.notifications.backendStartFailedSilent'));
        } else {
          notification.error({
            message: t('configPage.notifications.backendStartFailed', { defaultValue: 'Failed to start backend' }),
            description: msg.error || t('configPage.notifications.backendStartFailedSilent', { defaultValue: 'Startup failed (see AgentSociety output for details)' }),
            placement: 'top',
            duration: 6,
          });
        }
      } else if (message.command === 'validationResult') {
        const msg = message as unknown as { llmType: string; requestId?: number; success?: boolean; error?: string };
        const pending = pendingValidationRef.current[msg.llmType];
        const fingerprint = msg.llmType === 'default' ? getDefaultLlmFingerprint() : getAdvancedKeyFingerprint(msg.llmType as AdvancedValidationKey, effectiveConfigRef.current);
        if (!pending || pending.requestId !== msg.requestId || pending.fingerprint !== fingerprint) { return; }
        delete pendingValidationRef.current[msg.llmType];
        setValidationState(prev => ({
          ...prev,
          [msg.llmType]: { validating: false, valid: msg.success ?? false, error: msg.error || null },
        }));
        if (msg.success) {
          markValidFingerprint(msg.llmType);
          if (msg.llmType === 'default') {
            vscode.postMessage({
              command: 'persistDefaultLlmValidation',
              fingerprint: getDefaultLlmFingerprint(),
            });
          }
        } else if (msg.llmType === 'default') {
          defaultValidFingerprintRef.current = null;
          vscode.postMessage({ command: 'clearDefaultLlmValidation' });
        }
      } else if (message.command === 'literatureValidationResult') {
        const msg = message as { requestId?: number; success?: boolean; error?: string; statusTool?: string; toolCount?: number; records?: number };
        const pending = pendingValidationRef.current.literature;
        if (!pending || pending.requestId !== msg.requestId || pending.fingerprint !== getAdvancedKeyFingerprint('literature', effectiveConfigRef.current)) { return; }
        delete pendingValidationRef.current.literature;
        const readerStatus = msg.success && msg.statusTool && msg.toolCount !== undefined && msg.records !== undefined
          ? { statusTool: msg.statusTool, toolCount: msg.toolCount, records: msg.records }
          : undefined;
        setValidationState(prev => ({
          ...prev,
          literature: { validating: false, valid: msg.success ?? false, error: msg.error || null, readerStatus },
        }));
        if (msg.success) {
          markValidFingerprint('literature');
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [clearWebImportApplyTimer, form, getDefaultLlmFingerprint, handleWizardStepChange, jumpToAdvanced, markValidFingerprint, openWizard, guideTarget, t, vscode, claudeProviders, handleFetchProviderModels, resolveClaudeModelsFetchError, wizardMode, wizardStep, backendStatus.isRunning]);

  const handleSave = (startAfterSave = false) => {
    if (loading || startingBackend) { return; }
    if (!workspaceInfo.hasWorkspace) {
      notification.warning({
        message: t('configPage.noWorkspace'),
        description: t('configPage.noWorkspaceHint'),
      });
      return;
    }

    const values = getConfigValuesForValidation();

    if (editingLiterature && !startAfterSave) {
      const { literatureSearchMcpUrl, literatureSearchApiKey } = values;
      pendingLiterature.current = {
        literatureSearchMcpUrl: literatureSearchMcpUrl.trim(),
        literatureSearchApiKey: literatureSearchApiKey.trim(),
      };
      form.setFieldsValue(pendingLiterature.current);
      setLoading(true);
      vscode.postMessage({ command: 'saveLiteratureConfig', config: pendingLiterature.current });
      return;
    }

    // Require LLM API key/base to save
    if (!hasText(values.llmApiKey)) {
      notification.warning({
        message: t('configPage.notifications.llmKeyRequired'),
        description: t('configPage.notifications.llmKeyRequiredDesc'),
      });
      return;
    }
    if (!hasText(values.llmApiBase)) {
      notification.warning({
        message: t('configPage.validationFailed'),
        description: t('configPage.notifications.apiBaseMissing'),
        placement: 'top',
      });
      return;
    }

    pendingConfig.current = { ...values };
    pendingStartBackendRef.current = startAfterSave;
    setLoading(true);
    setWizardError(null);
    vscode.postMessage({
      command: 'saveConfig',
      guided: wizardMode || !!guideTarget,
      config: values,
    });
  };

  const canSaveCurrent = editingLiterature
    ? workspaceInfo.hasWorkspace && literatureDirty && hasText(effectiveConfigValues.literatureSearchMcpUrl)
    : canSave;
  const editingEasyPaper = pageTab === 'specialized' && advancedTopTab === 'easypaper';
  useSaveShortcut(
    !usageOpen && !wizardMode && pageTab !== 'cli' && pageTab !== 'overview' &&
    (editingEasyPaper ? !savingEasyPaper : canSaveCurrent && !loading),
    editingEasyPaper ? saveEasyPaperConfig : handleSave
  );

  const handleStartBackend = React.useCallback(() => {
    if (!workspaceInfo.hasWorkspace) {
      notification.warning({
        message: t('configPage.noWorkspace'),
        description: t('configPage.noWorkspaceHint'),
      });
      return;
    }

    const values = getConfigValuesForValidation();
    if (!hasText(values.llmApiKey)) {
      notification.warning({
        message: t('configPage.notifications.llmKeyRequired'),
        description: t('configPage.notifications.llmKeyRequiredDesc'),
      });
      jumpToPage('simulation');
      return;
    }
    if (!hasText(values.llmApiBase)) {
      notification.warning({
        message: t('configPage.validationFailed'),
        description: t('configPage.notifications.apiBaseMissing'),
        placement: 'top',
      });
      jumpToPage('simulation');
      return;
    }

    setStartingBackend(true);
    vscode.postMessage({
      command: 'startBackend',
      config: values,
    });
  }, [getConfigValuesForValidation, jumpToPage, t, vscode, workspaceInfo.hasWorkspace]);

  const defaultModel = (
    <DefaultLlmConfigCard
      t={t}
      palette={palette}
      form={form}
      baseUrl={effectiveConfigValues.llmApiBase ?? ''}
      apiKey={effectiveConfigValues.llmApiKey ?? ''}
      models={modelsByProvider[ENV_LLM_SLOT.default] ?? []}
      modelsLoading={modelsLoadingByProvider[ENV_LLM_SLOT.default] ?? false}
      modelsError={modelsErrorByProvider[ENV_LLM_SLOT.default] ?? null}
      modelsMatchConnection={defaultModelsConnection === currentConnection}
      onFetchModels={handleFetchDefaultLlmModels}
      validationState={validationState.default}
      validateDisabledReason={defaultValidateDisabledReason}
      onValidate={() => handleValidate('default')}
      guided={wizardMode && (wizardStep === 'credentials' || wizardStep === 'simulation') ? wizardStep : undefined}
    />
  );

  const autoStartControl = autoStart && workspaceInfo.hasWorkspace && (
    <div className="as-backend-auto-start">
      <div>
        <strong>{t('configPage.backend.autoStartLabel')}</strong>
        <span>{t(autoStart.workspace ? 'configPage.backend.workspaceHint' : 'configPage.backend.autoStartHint')}</span>
      </div>
      <Switch
        aria-label={t('configPage.backend.autoStartLabel')}
        checked={autoStart.enabled}
        loading={updatingAutoStart}
        onChange={enabled => {
          setUpdatingAutoStart(true);
          vscode.postMessage({ command: 'setBackendAutoStart', enabled });
        }}
      />
    </div>
  );

  const wizard = workspaceInfo.hasWorkspace && (
    <ConfigSetupWizard
      t={t}
      step={wizardMode ? wizardStep : 'import'}
      hasTopic={workspaceInfo.hasTopic === true}
      config={effectiveConfigValues}
      envFile={workspaceInfo.envFilePath || '.env'}
      validation={validationState.default}
      running={backendStatus.isRunning && !startingBackend}
      autoStartControl={autoStartControl}
      error={wizardMode ? wizardError : null}
      busy={wizardBusy}
      onStepChange={wizardMode ? handleWizardStepChange : openWizard}
      onComplete={handleCompleteWizard}
      onAgents={() => {
        handleExitWizard();
        jumpToAdvanced('claude');
      }}
      onSave={handleSave}
      onStart={() => {
        setWizardError(null);
        setStartingBackend(true);
        vscode.postMessage({ command: 'startSavedBackend' });
      }}
      onInitialize={() => {
        setWizardError(null);
        setLoading(true);
        vscode.postMessage({ command: 'initializeProject' });
      }}
      onValidate={handleValidateDefault}
      onOpen={tab => {
        handleExitWizard();
        jumpToAdvanced(tab);
        if (!wizardMode) { handleWizardStepChange('import'); }
        setGuideTarget(tab);
      }}
      webImport={webImportPanel('wizard')}
    >
      {defaultModel}
    </ConfigSetupWizard>
  );

  const notice = (value: typeof gatewayNotice, dismiss: () => void) => value && (
    <Alert key={value.text} className="as-gateway-notice" role={value.error ? 'alert' : 'status'}
      type={value.error ? 'error' : 'info'} showIcon title={value.text}
      closable={{ onClose: dismiss, 'aria-label': t('agentHub.dismiss') }} />
  );

  const usagePanel = (
    <>
      {notice(usageNotice, () => setUsageNotice(undefined))}
      <GatewayUsagePanel enabledApps={enabled}
        t={t} palette={palette} gatewayStatus={aiCliGatewayStatus}
        budget={budget} savingBudget={savingBudget}
        onSaveBudget={value => {
          setSavingBudget(true);
          vscode.postMessage({ command: 'gatewaySaveBudget', budget: value });
        }}
        records={visibleUsage} scannedAt={lastUsageScan} loading={gatewayUsageLoading}
        onRefresh={handleRefreshUsage} onClear={handleClearUsage}
        gatewayPrices={gatewayPrices} onGetPricing={handleGetPricing}
        onRefreshPricing={handleRefreshPricing} onSavePricing={handleSavePricing}
        pricingEditor={pricingEditor} refreshingPricing={refreshingPricing} onClosePricing={() => setPricingEditor('closed')}
      />
    </>
  );

  return (
    <ConfigProvider theme={themeConfig} button={{ autoInsertSpace: false }}>
      <AgentPreferences.Provider value={{ enabled, clients, tool, client, selectClient }}>
      <ClaudeAccountProvider vscode={vscode} visible={pageVisible && editingGateway && enabled.includes('claude')}
        applying={claudeProvidersLoading} useAccount={() => activateSubscription('claude')}
        usingAccount={!aiCliGatewayStatus.routeClaude && claudeProviders.some(p => p.activeClaude && inferProviderAuthMode(p) === 'subscription')}>
      <CodexDeviceLoginProvider t={t} vscode={vscode}
        loggedIn={aiCliGatewayStatus.codexOfficialLoginPresent ?? false}
        usingAccount={claudeProviders.some((provider) => provider.activeCodex && inferProviderAuthMode(provider) === 'subscription') && !aiCliGatewayStatus.routeCodex}
        applying={claudeProvidersLoading}
        onRefresh={handleRefreshCodexOfficialLogin}
        onOpenSettings={() => jumpToPage('cli')}
        onUseAccount={() => activateSubscription('codex')}>
      <Layout style={{ minHeight: '100vh', background: palette.editorBackground }}>
        {usageOpen && (
          <section className="as-usage-page as-page-content" tabIndex={-1} ref={usagePage}
            aria-label={t('claudeCodeConfig.usageOpen')}
            onKeyDown={event => {
              if (event.key === 'Escape' && pricingEditor === 'closed' && !event.defaultPrevented &&
                  !(event.target as HTMLElement).closest('[aria-expanded="true"]') &&
                  !document.querySelector('.ant-popover:not(.ant-popover-hidden)')) {
                setUsageOpen(false);
              }
            }}>
            {pricingEditor === 'closed' && (
              <div className="as-hub-line">
                <Button icon={<ArrowLeftOutlined />} onClick={() => setUsageOpen(false)}>{t('agentHub.back')}</Button>
                <strong>{t('claudeCodeConfig.usageOpen')}</strong>
              </div>
            )}
            {usagePanel}
          </section>
        )}
        <Content
          hidden={usageOpen}
          className="as-page-content as-editor as-config" data-gateway={editingGateway} lang={i18n.language}
          style={{
            color: palette.editorForeground,
          }}
        >
          <header className="as-config-head">
            <PageHeading
              title={t(wizardMode ? 'configPage.setupGuide.wizardTitle' : 'configPage.title')}
              description={wizardMode || editingGateway
                ? undefined
                : workspaceInfo.envFilePath
                  ? t('configPage.envFileLoaded', { path: workspaceInfo.envFilePath })
                  : t('configPage.subtitle')}
            />
            {!wizardMode ? (
              <div className="as-settings-actions">
                {!editingGateway && (
                  <Button type="text" icon={<BarChartOutlined />} onClick={() => setUsageOpen(true)}>
                    {t('claudeCodeConfig.usageOpen')}
                  </Button>
                )}
                {!firstConnection && webImportPanel('header')}
                <div className="as-settings-save">
                  {!firstConnection && !editingGateway && <Tooltip styles={saveHintStyles} title={editingLiterature ? undefined : saveDisabledReason}>
                    <Button data-guide="save" icon={<SaveOutlined />} disabled={!canSaveCurrent || startingBackend} loading={loading} onClick={() => handleSave()}>
                      {t(editingLiterature ? 'configPage.literature.save' : 'configPage.saveWorkspace')}
                    </Button>
                  </Tooltip>}
                  {!firstConnection && !editingGateway && !editingLiterature && <Tooltip styles={saveHintStyles} title={saveDisabledReason || ''}>
                    <Button
                      type="primary"
                      icon={<RocketOutlined />}
                      onClick={() => handleSave(true)}
                      disabled={!canSaveAndStart || loading}
                      loading={loading || startingBackend}
                    >
                      {startingBackend ? t('configPage.starting') : t('configPage.saveAndStart')}
                    </Button>
                  </Tooltip>}
                  <Dropdown trigger={['click']}
                    menu={{
                      items: [
                        ...(editingGateway && !firstConnection ? [
                          { key: 'saveWorkspace', label: t('configPage.saveWorkspace'), icon: <SaveOutlined />,
                            disabled: !canSaveCurrent || startingBackend || loading, onClick: () => handleSave() },
                          { key: 'saveAndStart', label: t('configPage.saveAndStart'), icon: <RocketOutlined />,
                            disabled: !canSaveAndStart || loading, onClick: () => handleSave(true) },
                        ] : []),
                        {
                          key: 'rerunWizard',
                          label: t('configPage.setupGuide.rerunWizard'),
                          icon: <CompassOutlined />,
                          onClick: () => openWizard(),
                        },
                        {
                          key: 'colorTheme',
                          label: t('configPage.colorTheme'),
                          icon: <SkinOutlined />,
                          onClick: () => setPickTheme(true),
                        },
                        {
                          key: 'reset',
                          label: t('configPage.resetWorkspaceDefaults'),
                          icon: <ReloadOutlined />,
                          danger: true,
                          onClick: () => setResetOpen(true),
                        },
                      ],
                    }}
                  >
                    <Button type="text" aria-label={t('configPage.more')} title={t('configPage.more')} icon={<MoreOutlined />} />
                  </Dropdown>
                </div>
              </div>
            ) : (
              <Button type="text" disabled={wizardBusy} onClick={handleExitWizard}>
                {t('configPage.setupGuide.exitWizard')}
              </Button>
            )}
          </header>
          {pickTheme && <ThemePicker vscode={vscode} t={t} close={() => setPickTheme(false)} />}
          <Modal open={resetOpen} title={t('configPage.resetWorkspaceDefaults')}
            okText={t('configPage.resetWorkspaceDefaults')} okButtonProps={{ danger: true }}
            cancelText={t('initConfig.cancel')} onCancel={() => setResetOpen(false)}
            onOk={() => { setResetOpen(false); handleResetWorkspaceDefaults(); }}>
            {t('configPage.resetHint')}
          </Modal>

          {!workspaceInfo.hasWorkspace && (
            <Alert
              message={t('configPage.noWorkspace')}
              description={t('configPage.noWorkspaceHint')}
              type="warning"
              showIcon
              style={{ marginBottom: 16, borderRadius: 10 }}
              action={
                <Button
                  type="primary"
                  size="small"
                  onClick={() => vscode.postMessage({ command: 'openFolder' })}
                >
                  {t('configPage.openWorkspace')}
                </Button>
              }
            />
          )}

          {wizardMode ? (
            <Form form={form} style={{ marginBottom: 20 }}>
              {wizard}
            </Form>
          ) : (
          <Form form={form} style={{ marginBottom: 20 }}>
            <div ref={pageSectionRef}>
                {guideTarget && (
                  <FeatureWalkthrough
                    key={guideTarget === 'claude' ? gatewaySection : guideTarget}
                    gatewaySection={gatewaySection}
                    t={t}
                    target={guideTarget}
                    verified={validationState[guideTarget === 'models' ? 'coder' : guideTarget]?.valid === true}
                    onExit={() => setGuideTarget(null)}
                    onReturn={() => {
                      setGuideTarget(null);
                      setWizardMode(true);
                    }}
                  />
                )}
                <Tabs
                  className="as-settings-tabs"
                  centered
                  activeKey={pageTab}
                  onChange={(key) => jumpToPage(key as ConfigPageTab)}
                  size="middle"
                  style={{ marginBottom: 8 }}
                  items={[
                    {
                      key: 'overview',
                      label: t('configPage.pageTabs.overview'),
                      children: firstConnection ? wizard : (
                        <ConfigStatusDashboard
                          t={t}
                          palette={palette}
                          hasWorkspace={workspaceInfo.hasWorkspace}
                          hasLlmKey={hasDefaultLlmKey}
                          llmModel={defaultLlmModel}
                          defaultValidation={validationState.default}
                          backendStatus={backendStatus}
                          autoStartControl={autoStartControl}
                          gatewayStatus={aiCliGatewayStatus}
                          gatewayUsageRecords={visibleUsage}
                          showUsageChart={showUsageChart}
                          usageLoading={gatewayUsageLoading}
                          onUsage={() => setUsageOpen(true)}
                          onOpenSimulation={() => jumpToPage('simulation')}
                          onOpenBackendUrl={() => vscode.postMessage({ command: 'openBackendDocs' })}
                          onStartBackend={handleStartBackend}
                          backendStarting={startingBackend}
                          onOpenCli={() => jumpToPage('cli')}
                        />
                      ),
                    },
                    {
                      key: 'cli',
                      label: t('configPage.pageTabs.cli'),
                      children: (
                        <div ref={claudeSectionRef} className="as-settings-section">
                          <AiCliConfigSection
                            visible={pageVisible && pageTab === 'cli'}
                            feedback={notice(gatewayNotice, () => setGatewayNotice(undefined))}
                            vscode={vscode}
                            t={t}
                            palette={palette}
                            gatewayStatus={aiCliGatewayStatus}
                            gatewayToggling={gatewayToggling}
                            onRouteChange={handleGatewayRouteToggle}
                            providers={claudeProviders}
                            providersLoading={claudeProvidersLoading}
                            onSaveProvider={handleSaveClaudeProvider}
                            onAddProvider={handleAddClaudeProvider}
                            onRemoveProvider={handleRemoveClaudeProvider}
                            onActivateProvider={handleActivateClaudeProvider}
                            onShowGatewayLog={handleShowClaudeGatewayLog}
                            modelsByProvider={modelsByProvider}
                            modelsLoadingByProvider={modelsLoadingByProvider}
                            modelsErrorByProvider={modelsErrorByProvider}
                            onFetchProviderModels={handleFetchProviderModels}
                            section={gatewaySection}
                            selectSection={setGatewaySection}
                            usagePanel={!usageOpen && (gatewaySection === 'usage' || pricingEditor !== 'closed') && usagePanel}
                            editingPrices={pricingEditor !== 'closed'}
                            onFailoverChange={handleFailoverChange}
                            providerUsage={providerUsage}
                            onQueryProviderUsage={handleQueryProviderUsage}
                            onRestartCodex={handleRestartCodex}
                            onRestartClaude={handleRestartClaude}
                            onSyncClaudeConfig={handleSyncClaudeConfig}
                            onSyncCodexConfig={handleSyncCodexConfig}
                            onSaveOutboundProxy={handleSaveOutboundProxy}
                            onRectifierChange={handleRectifierChange}
                            onOptimizerChange={handleOptimizerChange}
                          />
                        </div>
                      ),
                    },
                    {
                      key: 'simulation',
                      label: t('configPage.pageTabs.simulation'),
                      children: defaultModel,
                    },
                    {
                      key: 'specialized',
                      label: t('configPage.pageTabs.specialized'),
                      children: (
                        <div className="as-settings-section">
                          <AdvancedConfigSection
                            t={t}
                            palette={palette}
                            hasDefaultLlmKey={hasDefaultLlmKey}
                            defaultLlmApiBase={defaultLlmApiBase}
                            defaultLlmModel={defaultLlmModel}
                            activeTopTab={advancedTopTab}
                            onActiveTopTabChange={tab => jumpToPage('specialized', tab)}
                            validationState={validationState}
                            validateDisabledByKind={{
                              coder: coderValidateDisabledReason,
                              embedding: embeddingValidateDisabledReason,
                            }}
                            pythonValidateDisabledReason={pythonValidateDisabledReason}
                            onValidate={handleValidate}
                            pythonSectionRef={pythonSectionRef}
                            form={form}
                            modelsBySlot={modelsByProvider}
                            modelsLoadingBySlot={modelsLoadingByProvider}
                            modelsErrorBySlot={modelsErrorByProvider}
                            onFetchSlotModels={handleFetchEnvModels}
                            effectiveValues={effectiveConfigValues}
                            pythonEnvironmentOptions={pythonEnvironmentOptions}
                            pythonEnvironmentScanning={pythonEnvironmentScanning}
                            onScanPythonEnvironments={handleScanPythonEnvironments}
                            easyPaperForm={easyPaperForm}
                            onSaveEasyPaper={saveEasyPaperConfig}
                          />
                        </div>
                      ),
                    },
                    {
                      key: 'literature',
                      label: t('configPage.pageTabs.literature'),
                      children: (
                        <LiteratureConfigSection
                          t={t}
                          dirty={literatureDirty}
                          validationState={validationState.literature}
                          disabledReason={literatureValidateDisabledReason}
                          onValidate={() => handleValidate('literature')}
                          onOpenLibrary={() => vscode.postMessage({ command: 'openLiteratureLibrary' })}
                        >
                          <Form.Item layout="vertical" name="literatureSearchMcpUrl" label={t('configPage.advanced.literature.apiUrl')}>
                            <Input placeholder={t('configPage.advanced.literature.apiUrlPlaceholder')} />
                          </Form.Item>
                          <Form.Item layout="vertical" name="literatureSearchApiKey" label={t('configPage.advanced.literature.apiKey')}>
                            <Input.Password placeholder={t('configPage.advanced.literature.apiKeyPlaceholder')} autoComplete="off" />
                          </Form.Item>
                        </LiteratureConfigSection>
                      ),
                    },
                  ]}
                />
            </div>
          </Form>
          )}
        </Content>
      </Layout>
      </CodexDeviceLoginProvider>
      </ClaudeAccountProvider>
      </AgentPreferences.Provider>
    </ConfigProvider>
  );
};
