import * as React from 'react';
import { Dropdown, Space, Switch, Tooltip, Typography, Button, Input, Collapse, Segmented } from 'antd';
import { FileTextOutlined, DownOutlined, QuestionCircleOutlined, ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import { AntigravityPanel } from './AntigravityPanel';
import { agents, type AgentTool } from '../../aiCli/agentTools';
import { useAgentPreferences } from './agentPreferences';
import { FailoverControls } from './FailoverControls';
import { isOfficialSubscriptionProvider, providerEligibleForRoleUpstream } from '../../aiCli/providerAuth';
import { ProviderIcon } from './ProviderIcon';
import { QuickSwitch, activationIssue, providerModel, AgentActions, AgentPanel, type AgentSection } from './AgentHub';
import type { VSCodeAPI } from './types';
import { needsTranslation, providerIdentity } from '../../aiCli/providerSetup';
import { ClaudeAccountPanel } from './ClaudeAccountPanel';
import { CodexDeviceLoginPanel, useCodexDeviceLogin } from './CodexDeviceLoginPanel';

import type { TFunction } from 'i18next';
import type { VscodeThemePalette } from '../theme';
import type {
  AiCliGatewayStatus,
  ClaudeModelOption,
  ProviderUsageQueryResult,
} from './claudeCodeTypes';
import { AiCliProviderGroup } from './AiCliProviderGroup';
import type { AiCliProviderRecord } from './aiCliProviderTypes';

export type ProviderSectionCommonProps = {
  t: TFunction;
  palette: VscodeThemePalette;
  gatewayStatus: AiCliGatewayStatus;
  gatewayToggling: boolean;
  onRouteChange: (role: 'claude' | 'codex', enabled: boolean, providerId?: string) => void;
  providers: AiCliProviderRecord[];
  providersLoading: boolean;
  onSaveProvider: (provider: AiCliProviderRecord) => void;
  onAddProvider: (draft: Omit<AiCliProviderRecord, 'id'>, created?: (id: string) => void) => void;
  onActivateProvider: (id: string, role: 'claude' | 'codex') => void;
  onRemoveProvider: (id: string) => void;
  modelsByProvider: Record<string, ClaudeModelOption[]>;
  modelsLoadingByProvider: Record<string, boolean>;
  modelsErrorByProvider: Record<string, string | null>;
  onFetchProviderModels: (
    providerId: string,
    baseUrl: string,
    apiKey: string,
    apiKind?: 'anthropic' | 'openai',
    keyRef?: string
  ) => void;
  providerUsage: Record<string, ProviderUsageQueryResult & { loading?: boolean }>;
  onQueryProviderUsage: (id: string, force?: boolean) => void;
};

const { Text } = Typography;

export interface AiCliConfigSectionProps extends ProviderSectionCommonProps {
  vscode: VSCodeAPI;
  visible: boolean;
  feedback?: React.ReactNode;
  onFailoverChange: (role: 'claude' | 'codex', change: { order: string[] } | { enabled: boolean }) => void;
  onShowGatewayLog: () => void;
  onRestartClaude?: () => void;
  onRestartCodex?: () => void;
  onSyncClaudeConfig?: () => void;
  onSyncCodexConfig?: () => void;
  onSaveOutboundProxy?: (url: string, username?: string, password?: string) => void;
  onRectifierChange?: (settings: Record<string, boolean>) => void;
  onOptimizerChange?: (settings: Record<string, boolean>) => void;
  section: AgentSection;
  selectSection: (section: AgentSection) => void;
  usagePanel: React.ReactNode;
  editingPrices: boolean;
}

export function AiCliConfigSection(props: AiCliConfigSectionProps) {
  const {
    gatewayStatus,
    gatewayToggling,
    onRouteChange,
    onShowGatewayLog,
    onRestartClaude,
    onRestartCodex,
    onSyncClaudeConfig,
    onSyncCodexConfig,
    onSaveOutboundProxy,
    onRectifierChange,
    onOptimizerChange,
    t, palette, providers, selectSection,
  } = props;
  const { enabled, clients, tool, client: toolTab, selectClient } = useAgentPreferences();
  const { networkRequested, completeNetworkRequest } = useCodexDeviceLogin();

  const routeClaude = gatewayStatus.routeClaude ?? false;
  const routeCodex = gatewayStatus.routeCodex ?? false;
  const gatewayRunning = gatewayStatus.running;
  const gatewayBaseUrl = gatewayRunning ? gatewayStatus.baseUrl : undefined;
  const claudeProxyAvailable = gatewayStatus.claudeProxyAvailable ?? false;
  const codexProxyAvailable = gatewayStatus.codexProxyAvailable ?? false;
  const rectifier = gatewayStatus.rectifier ?? {
    enabled: true,
    thinkingSignature: true,
    thinkingBudget: true,
    unsupportedImageDowngrade: true,
    heuristicTextOnlyModels: true,
  };
  const optimizer = gatewayStatus.optimizer ?? {
    enabled: false,
    thinkingOptimizer: true,
    cacheInjection: true,
  };
  const agy = tool === 'antigravity';
  const section = !enabled.length && props.section !== 'usage' ? 'agents' : props.section;
  const closeSection = React.useCallback(() => selectSection('providers'), [selectSection]);
  const [overviewOpen, setOverviewOpen] = React.useState(false);
  const [advancedKeys, setAdvancedKeys] = React.useState<string[]>([]);
  const networkInput = React.useRef<import('antd').InputRef>(null);
  React.useEffect(() => {
    if (!networkRequested) { return; }
    selectSection('providers');
    setAdvancedKeys(['advanced']);
    const timer = window.setTimeout(() => {
      networkInput.current?.focus();
      networkInput.current?.input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      completeNetworkRequest();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [networkRequested, completeNetworkRequest, selectSection]);
  const [proxyDraft, setProxyDraft] = React.useState(gatewayStatus.outboundProxyUrl ?? '');
  React.useEffect(() => {
    setProxyDraft(gatewayStatus.outboundProxyUrl ?? '');
  }, [gatewayStatus.outboundProxyUrl]);
  const anyRouteEnabled = routeClaude || routeCodex;
  const activeClaudeProvider = providers.find((p) => p.activeClaude);
  const activeCodexProvider = providers.find((p) => p.activeCodex);

  const codex = toolTab === 'codex';
  const routed = codex ? routeCodex : routeClaude;
  const active = codex ? activeCodexProvider : activeClaudeProvider;
  const proxyAvailable = Boolean(active && providerEligibleForRoleUpstream(active, toolTab) &&
    (codex ? codexProxyAvailable : claudeProxyAvailable));
  const routeLabel = (role: 'claude' | 'codex') => {
    const selected = role === 'codex' ? activeCodexProvider : activeClaudeProvider;
    if (role === 'codex' ? routeCodex : routeClaude) {
      return t(gatewayRunning ? 'claudeCodeConfig.gatewayRouteProxy' : 'claudeCodeConfig.gatewayRouteNotDetected');
    }
    if (!selected) { return ''; }
    if (isOfficialSubscriptionProvider(selected)) { return t('claudeCodeConfig.gatewayRouteDirect'); }
    return t(needsTranslation(selected, role) ? 'claudeCodeConfig.gatewayRouteRequired' : 'claudeCodeConfig.gatewayRouteApi');
  };
  const official = active && !routed && isOfficialSubscriptionProvider(active);
  const temporaryApis = !routed && (official || !active)
    ? providers.filter(p => providerEligibleForRoleUpstream(p, toolTab) && !activationIssue(p, toolTab))
    : [];
  const showBridge = active && !routed && !props.providersLoading && needsTranslation(active, toolTab);
  const proxyLabel = t(codex ? 'claudeCodeConfig.gatewayCodexProxyEnable' : 'claudeCodeConfig.gatewayClaudeProxyEnable');
  const onSync = codex ? onSyncCodexConfig : onSyncClaudeConfig;
  const onRestart = codex ? onRestartCodex : onRestartClaude;

  const summaryItems = [
    {
      key: 'gateway',
      label: t('claudeCodeConfig.gatewaySummaryService'),
      value: gatewayRunning
        ? t('claudeCodeConfig.gatewaySummaryRunning')
        : anyRouteEnabled
          ? t('claudeCodeConfig.gatewaySummaryStopped')
          : t('claudeCodeConfig.gatewaySummaryDirect'),
      tone: gatewayRunning
        ? palette.successForeground
        : anyRouteEnabled
          ? palette.warningForeground
          : palette.descriptionForeground,
      detail: gatewayBaseUrl ?? t('claudeCodeConfig.gatewaySummaryNoLocal'),
    },
    {
      key: 'claude',
      label: t('claudeCodeConfig.gatewayClaudeBlockTitle'),
      value: routeLabel('claude'),
      tone: routeClaude ? palette.linkForeground : palette.descriptionForeground,
      detail: activeClaudeProvider?.name || activeClaudeProvider?.baseUrl || t('claudeCodeConfig.providerNoneActive'),
    },
    {
      key: 'codex',
      label: t('claudeCodeConfig.gatewayCodexBlockTitle'),
      value: routeLabel('codex'),
      tone: routeCodex ? palette.linkForeground : palette.descriptionForeground,
      detail: activeCodexProvider?.name || activeCodexProvider?.baseUrl || t('claudeCodeConfig.providerNoneActive'),
    },
  ].filter(item => item.key === 'gateway' || clients.some(role => role === item.key));

  return (
    <div className="as-agent-hub" onKeyDown={event => {
      if (section !== 'providers' && event.key === 'Escape' && !event.defaultPrevented &&
          !(section === 'usage' && props.editingPrices) &&
          !document.querySelector('.ant-popover:not(.ant-popover-hidden)') &&
          !(event.target as HTMLElement).closest('[aria-expanded="true"]')) {
        closeSection();
      }
    }}>
      <div className="as-gateway-head">
        <AgentActions settings={props} section={section} select={selectSection} />
        {clients.length > 0 && <>
          <button
            type="button"
            className="as-gateway-status"
            aria-expanded={overviewOpen}
            aria-label={t('claudeCodeConfig.gatewayTopologyTitle') + ' · ' + summaryItems[0].value}
            title={t('claudeCodeConfig.gatewayTopologyTitle') + ' · ' + summaryItems[0].value}
            onClick={() => setOverviewOpen(open => !open)}
          >
            <i style={{ background: summaryItems[0].tone }} />
            <span>{summaryItems[0].value}</span>
            <DownOutlined aria-hidden rotate={overviewOpen ? 180 : 0} />
          </button>
          <Button type="text" size="small" icon={<FileTextOutlined />} title={t('claudeCodeConfig.showGatewayLog')}
            aria-label={t('claudeCodeConfig.showGatewayLog')} onClick={onShowGatewayLog} />
        </>}
      </div>
      {clients.length > 0 && overviewOpen && (
        <section className="as-gateway-summary" aria-label={t('claudeCodeConfig.gatewayTopologyTitle')}>
          <Text type="secondary">{t('claudeCodeConfig.gatewayTopologyHint')}</Text>
          <dl className="as-routes">
            {summaryItems.map(item => (
              <div key={item.key}>
                <dt>{item.label}</dt>
                {item.value && <dd style={{ color: item.tone }}>{item.value}</dd>}
                <dd><Text type="secondary">{item.detail}</Text></dd>
              </div>
            ))}
          </dl>

          {gatewayRunning && gatewayStatus.stats ? (
            <div className="as-cli-stats">
              {[
                {
                  key: 'requests',
                  label: t('claudeCodeConfig.gatewayStatsRequests'),
                  value: String(gatewayStatus.stats.totalRequests),
                },
                {
                  key: 'success',
                  label: t('claudeCodeConfig.gatewayStatsSuccessRate'),
                  value: `${gatewayStatus.stats.successRate}%`,
                },
                {
                  key: 'active',
                  label: t('claudeCodeConfig.gatewayStatsActive'),
                  value: String(gatewayStatus.stats.activeConnections),
                },
                {
                  key: 'uptime',
                  label: t('claudeCodeConfig.gatewayStatsUptime'),
                  value: `${Math.floor(gatewayStatus.stats.uptimeMs / 1000)}s`,
                },
              ].map((item) => (
                <div key={item.key}>
                  <Text type="secondary">{item.label}</Text>
                  <Text strong>{item.value}</Text>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      )}

      {props.feedback}
      {props.usagePanel && (
        <section className="as-usage-page" aria-label={t('claudeCodeConfig.usageOpen')} hidden={section !== 'usage'}>
          {props.usagePanel}
        </section>
      )}
      <AgentPanel settings={props} section={section} close={closeSection} />
      {enabled.length > 0 && <div className="as-provider-workspace" hidden={section !== 'providers'}>
      <div className="as-cli-tools">
        <div data-guide="client" className="as-client-bar">
          {enabled.length === 1 ? (
            <strong className="as-single-client"><ProviderIcon brand={agents[tool].brand} />{agents[tool].name}</strong>
          ) : (
            <Segmented<AgentTool>
              aria-label={t('claudeCodeConfig.cliSettingsTitle')}
              value={tool}
              onChange={selectClient}
              options={enabled.map(role => ({
                value: role, label: role === 'antigravity' ? 'Antigravity' : agents[role].name, icon: <ProviderIcon brand={agents[role].brand} />,
              }))}
            />
          )}
          {!agy && <>
          <div className="as-current-provider">
            <QuickSwitch key={toolTab} role={toolTab} settings={props} />
            <span className="as-route-mode"
              style={{ color: showBridge || (routed && !gatewayRunning) ? palette.warningForeground : undefined }}>
              {routeLabel(toolTab)}
            </span>
          </div>
          <div className="as-route-actions">
            {onSync && (
              <Button type="text" size="small" icon={<SyncOutlined />} onClick={onSync}
                title={t(codex ? 'claudeCodeConfig.syncCodexConfigHint' : 'claudeCodeConfig.syncClaudeConfigHint')}
                aria-label={t(codex ? 'claudeCodeConfig.syncCodexConfig' : 'claudeCodeConfig.syncClaudeConfig')} />
            )}
            {onRestart && (
              <Button type="text" size="small" icon={<ReloadOutlined />} onClick={onRestart}
                title={t(codex ? 'claudeCodeConfig.restartCodexHint' : 'claudeCodeConfig.restartClaudeHint')}
                aria-label={t(codex ? 'claudeCodeConfig.restartCodex' : 'claudeCodeConfig.restartClaude')} />
            )}
            {temporaryApis.length ? (
              <Dropdown trigger={['click']} disabled={gatewayToggling || props.providersLoading}
                menu={{
                  items: [{ key: 'apis', type: 'group', label: t('agentHub.temporaryHint'),
                    children: temporaryApis.map(p => ({
                      key: p.id, icon: <ProviderIcon brand={providerIdentity(p).brand} />,
                      label: [p.name || p.baseUrl, providerModel(p, toolTab)].filter(Boolean).join(' · '),
                    })),
                  }],
                  onClick: ({ key }) => onRouteChange(toolTab, true, key),
                }}>
                <Button size="small" className="as-temporary-api" title={t('agentHub.temporaryHint')}>
                  {t('agentHub.temporary')} <DownOutlined />
                </Button>
              </Dropdown>
            ) : !official && <>
              <span className="as-proxy-label">
                <span className="as-proxy-long">{t('agentHub.proxy')}</span>
                <span className="as-proxy-short">{t('agentHub.proxyShort')}</span>
              </span>
              <Switch aria-label={proxyLabel} size="small"
                title={routed ? t('agentHub.restoreDirect') : proxyLabel}
                checked={routed} loading={gatewayToggling} disabled={!proxyAvailable && !routed}
                onChange={enabled => onRouteChange(toolTab, enabled)} />
            </>}
          </div>
          </>}
        </div>
        {agy ? (
          <AntigravityPanel settings={props} visible={props.visible && section === 'providers'} />
        ) : <>
        {showBridge && (
          <div className="as-bridge-needed">
            <span>{t(codex ? 'providerSetup.codexApiProxy' : 'providerSetup.claudeApiProxy', {
              provider: active.name || active.baseUrl || t('claudeCodeConfig.providerUnnamed'),
            })}</span>
            {codex && !active.codexModel && !active.model && <span>{t('providerSetup.modelNeeded')}</span>}
          </div>
        )}
        {codex ? (
          <CodexDeviceLoginPanel t={t} openBilling={() => props.vscode.postMessage({ command: 'gatewayAccountSite', site: 'codex' })} />
        ) : <ClaudeAccountPanel t={t} />}

        {routed && proxyAvailable && <FailoverControls key={toolTab} role={toolTab} settings={props} />}
        </>}
      </div>

      {!agy && <>
      <AiCliProviderGroup key={clients.join()} {...props} />
      <div className="as-gateway-advanced">
        <Collapse
          ghost
          size="small"
          activeKey={advancedKeys}
          onChange={(keys) => setAdvancedKeys(Array.isArray(keys) ? keys : [keys])}
          items={[
            {
              key: 'advanced',
              label: (
                <Text strong style={{ fontSize: 13 }}>{t('claudeCodeConfig.advancedSettingsTitle')}</Text>
              ),
              children: (
                <div style={{ paddingBottom: 8 }}>
                  <AdvancedSectionHeader
                    title={t('claudeCodeConfig.advancedSectionNetwork')}
                    hint={t('claudeCodeConfig.advancedSectionNetworkHint')}
                  />
                  <Space.Compact style={{ width: '100%', marginBottom: 14 }}>
                    <Input
                      ref={networkInput}
                      aria-label={t('claudeCodeConfig.outboundProxyLabel')}
                      size="small"
                      placeholder={t('claudeCodeConfig.outboundProxyPlaceholder')}
                      value={proxyDraft}
                      onChange={(e) => setProxyDraft(e.target.value)}
                    />
                    <Button
                      size="small"
                      type="primary"
                      disabled={!onSaveOutboundProxy}
                      onClick={() => onSaveOutboundProxy?.(proxyDraft.trim())}
                    >
                      {t('claudeCodeConfig.outboundProxySave')}
                    </Button>
                  </Space.Compact>

                  <AdvancedSectionHeader
                    title={t('claudeCodeConfig.rectifierTitle')}
                    hint={t('claudeCodeConfig.rectifierHint')}
                    switchChecked={rectifier.enabled}
                    switchDisabled={!onRectifierChange}
                    onSwitchChange={(checked) => onRectifierChange?.({ enabled: checked })}
                  />
                  {(
                    [
                      ['thinkingSignature', 'rectifierThinkingSignature', 'rectifierThinkingSignatureHint'],
                      ['thinkingBudget', 'rectifierThinkingBudget', 'rectifierThinkingBudgetHint'],
                      ['unsupportedImageDowngrade', 'rectifierImageDowngrade', 'rectifierImageDowngradeHint'],
                      ['heuristicTextOnlyModels', 'rectifierHeuristicTextOnly', 'rectifierHeuristicTextOnlyHint'],
                    ] as const
                  ).map(([key, labelKey, hintKey]) => (
                    <SettingRow
                      key={key}
                      label={t(`claudeCodeConfig.${labelKey}`)}
                      hint={t(`claudeCodeConfig.${hintKey}`)}
                      checked={Boolean(rectifier[key]) && rectifier.enabled}
                      disabled={!rectifier.enabled || !onRectifierChange}
                      onChange={(checked) => onRectifierChange?.({ [key]: checked })}
                    />
                  ))}

                  <AdvancedSectionHeader
                    title={t('claudeCodeConfig.optimizerTitle')}
                    hint={t('claudeCodeConfig.optimizerHint')}
                    style={{ marginTop: 14 }}
                    switchChecked={optimizer.enabled}
                    switchDisabled={!onOptimizerChange}
                    onSwitchChange={(checked) => onOptimizerChange?.({ enabled: checked })}
                  />
                  {(
                    [
                      ['thinkingOptimizer', 'optimizerThinking', 'optimizerThinkingHint'],
                      ['cacheInjection', 'optimizerCache', 'optimizerCacheHint'],
                    ] as const
                  ).map(([key, labelKey, hintKey]) => (
                    <SettingRow
                      key={key}
                      label={t(`claudeCodeConfig.${labelKey}`)}
                      hint={t(`claudeCodeConfig.${hintKey}`)}
                      checked={Boolean(optimizer[key]) && optimizer.enabled}
                      disabled={!optimizer.enabled || !onOptimizerChange}
                      onChange={(checked) => onOptimizerChange?.({ [key]: checked })}
                    />
                  ))}
                </div>
              ),
            },
          ]}
        />
      </div>
      </>}
      </div>}
    </div>
  );
}

function AdvancedSectionHeader(props: {
  title: string;
  hint: string;
  style?: React.CSSProperties;
  switchChecked?: boolean;
  switchDisabled?: boolean;
  onSwitchChange?: (checked: boolean) => void;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        marginBottom: 8,
        ...props.style,
      }}
    >
      <Space size={6} wrap>
        <Text style={{ fontSize: 13, fontWeight: 600 }}>{props.title}</Text>
        <Tooltip title={props.hint}>
          <QuestionCircleOutlined tabIndex={0} style={{ opacity: 0.65, cursor: 'help' }} />
        </Tooltip>
      </Space>
      {props.onSwitchChange ? (
        <Switch
          size="small"
          checked={Boolean(props.switchChecked)}
          disabled={props.switchDisabled}
          onChange={props.onSwitchChange}
        />
      ) : null}
    </div>
  );
}

function SettingRow(props: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        marginTop: 8,
        paddingLeft: 4,
      }}
    >
      <Space size={4}>
        <Text style={{ fontSize: 13 }}>{props.label}</Text>
        <Tooltip title={props.hint}>
          <QuestionCircleOutlined tabIndex={0} style={{ opacity: 0.55, cursor: 'help', fontSize: 13 }} />
        </Tooltip>
      </Space>
      <Switch size="small" checked={props.checked} disabled={props.disabled} onChange={props.onChange} />
    </div>
  );
}
