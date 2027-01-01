import * as React from 'react';
import { useAgentPreferences } from './agentPreferences';
import {
  Button,
  Checkbox,
  Input,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  DeleteOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  SaveOutlined,
} from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { VscodeThemePalette } from '../theme';
import type { ClaudeModelOption, ProviderUsageQueryResult } from './claudeCodeTypes';
import { ProviderConnectionForm } from './ProviderConnectionForm';
import { availableChoices, presetGroup, remoteChoices, remoteGatewayBrand, validProviderUrl, type SetupChoice } from '../../aiCli/providerSetup';
import { remoteUsageUrl } from '../../shared/remoteGatewayUsage';
import { findPresetById, findPresetByUrl, inferCodexWireFromBaseUrl } from '../../aiCli/providerPresets';
import {
  isOfficialAnthropicBaseUrl,
  isOfficialOpenAiBaseUrl,
  type AiCliApiKind,
} from '../../aiCli/officialEndpoints';
import { ClaudeModelSelect } from './ClaudeModelSelect';
import type { AiCliProviderRecord } from './aiCliProviderTypes';
import { autoMapClaudeRoleModels } from './aiCliProviderTypes';
import { inferProviderAuthMode, providerHasConfiguredCredentials, providerSupportsRole, clampProviderRoleFlags } from '../../aiCli/providerAuth';
import { ProviderUsageCard } from './ProviderUsageCard';
import { ProviderUsageSettings } from './ProviderUsageSettings';
import { customUsageUrl } from '../../shared/providerUsage';
import { supportsProviderUsageQuery } from '../../shared/providerUsage';
import { normalizeProviderBaseUrl } from '../../aiCli/providerBaseUrl';
import { shouldShowProviderModelConfiguration } from '../../services/manualConfigSync';

const { Text } = Typography;

const CUSTOM_PRESET = 'custom';

type ClaudeRoleRow = {
  role: 'sonnet' | 'opus' | 'fable' | 'haiku';
  roleLabelKey: string;
  modelKey: 'sonnetModel' | 'opusModel' | 'fableModel' | 'haikuModel';
  displayKey: 'sonnetDisplayName' | 'opusDisplayName' | 'fableDisplayName' | 'haikuDisplayName';
  declareKey?: 'declareSonnet1m' | 'declareOpus1m' | 'declareFable1m';
};

const CLAUDE_ROLE_ROWS: ClaudeRoleRow[] = [
  {
    role: 'sonnet',
    roleLabelKey: 'claudeCodeConfig.roleSonnet',
    modelKey: 'sonnetModel',
    displayKey: 'sonnetDisplayName',
    declareKey: 'declareSonnet1m',
  },
  {
    role: 'opus',
    roleLabelKey: 'claudeCodeConfig.roleOpus',
    modelKey: 'opusModel',
    displayKey: 'opusDisplayName',
    declareKey: 'declareOpus1m',
  },
  {
    role: 'fable',
    roleLabelKey: 'claudeCodeConfig.roleFable',
    modelKey: 'fableModel',
    displayKey: 'fableDisplayName',
    declareKey: 'declareFable1m',
  },
  {
    role: 'haiku',
    roleLabelKey: 'claudeCodeConfig.roleHaiku',
    modelKey: 'haikuModel',
    displayKey: 'haikuDisplayName',
  },
];

const sectionStyle = (palette: VscodeThemePalette): React.CSSProperties => ({
  borderTop: `1px solid ${palette.panelBorder}`,
  paddingTop: 10,
});

const labelStyle: React.CSSProperties = {
  fontSize: 13,
  display: 'block',
  marginBottom: 4,
};

function connectionFingerprint(
  baseUrl: string,
  apiKey: string,
  apiKind?: AiCliApiKind
): string {
  return `${baseUrl.trim()}::${apiKey}::${apiKind ?? ''}`;
}

type ProviderEditorProps = {
  t: TFunction;
  palette: VscodeThemePalette;
  provider: AiCliProviderRecord;
  setup?: SetupChoice;
  saving?: boolean;
  models: ClaudeModelOption[];
  modelsLoading: boolean;
  modelsError: string | null;
  providerUsage?: ProviderUsageQueryResult & { loading?: boolean };
  onQueryProviderUsage?: () => void;
  onSave: (p: AiCliProviderRecord) => void;
  onRemove?: () => void;
  onFetchModels: (baseUrl: string, apiKey: string, apiKind?: AiCliApiKind, keyRef?: string) => void;
};

export function ProviderEditor({
  t,
  palette,
  provider,
  setup,
  saving,
  models,
  modelsLoading,
  modelsError,
  providerUsage,
  onQueryProviderUsage,
  onSave,
  onRemove,
  onFetchModels,
}: ProviderEditorProps) {
  const isNew = Boolean(setup);
  const [draft, setDraft] = React.useState(provider);
  const providerIdRef = React.useRef(provider.id);
  const fetchedConnection = React.useRef('');

  React.useEffect(() => {
    if (providerIdRef.current !== provider.id) {
      providerIdRef.current = provider.id;
      fetchedConnection.current = '';
      setDraft(provider);
      return;
    }
    setDraft(prev => prev.baseUrl === provider.baseUrl && !prev.apiKey
      ? { ...prev, keyRef: provider.keyRef } : prev);
  }, [provider]);

  React.useEffect(() => {
    setDraft((prev) => ({ ...prev, activeClaude: provider.activeClaude, activeCodex: provider.activeCodex }));
  }, [provider.activeClaude, provider.activeCodex]);

  const patch = (partial: Partial<AiCliProviderRecord>) => {
    setDraft(prev => {
      const next = { ...prev, ...partial };
      if (next.baseUrl !== prev.baseUrl) { next.source = undefined; }
      if (next.baseUrl !== provider.baseUrl || next.apiKey || next.authMode === 'subscription') {
        next.keyRef = undefined;
      }
      return clampProviderRoleFlags(next);
    });
  };

  const isOfficialUrl = (baseUrl: string) => {
    const trimmed = baseUrl.trim();
    return Boolean(trimmed) && (isOfficialOpenAiBaseUrl(trimmed) || isOfficialAnthropicBaseUrl(trimmed));
  };
  const officialUrl = isOfficialUrl(draft.baseUrl);
  const layoutApiKind = draft.apiKind;
  const isOpenAiProvider = layoutApiKind === 'openai';
  const { clients } = useAgentPreferences();
  const claude = clients.includes('claude');
  const codex = clients.includes('codex');
  const servesClaude = claude && (layoutApiKind === 'anthropic' || draft.activeClaude || draft.failoverClaude);
  const servesCodex = codex && (isOpenAiProvider || draft.activeCodex || draft.failoverCodex);
  const authMode = inferProviderAuthMode({ ...draft, apiKind: layoutApiKind });
  const isSubscription = authMode === 'subscription';
  const canUseApi = providerHasConfiguredCredentials(draft);
  const probeReady = canUseApi && Boolean(layoutApiKind) && !isSubscription;
  const activeProtocolChanged =
    (provider.activeClaude && !providerSupportsRole(draft, 'claude')) ||
    (provider.activeCodex && !providerSupportsRole(draft, 'codex'));
  let usageConfigValid = true;
  if (draft.usageQuery?.mode === 'custom') {
    try { customUsageUrl(draft.baseUrl, draft.usageQuery); }
    catch { usageConfigValid = false; }
    usageConfigValid = usageConfigValid && Boolean(draft.usageQuery.remainingPath?.trim()) &&
      Number.isFinite(draft.usageQuery.divisor ?? 1) && (draft.usageQuery.divisor ?? 1) > 0;
  }
  const remoteMode = draft.usageQuery?.mode === 'magpie' || draft.usageQuery?.mode === 'litellm'
    ? draft.usageQuery.mode : undefined;
  if (remoteMode) {
    try { remoteUsageUrl(draft.baseUrl, remoteMode); } catch { usageConfigValid = false; }
  }
  const canProbe = probeReady && validProviderUrl(draft.baseUrl) && (!remoteMode || usageConfigValid);
  const compatible = clients.some(role => providerSupportsRole(draft, role));
  const canSave = compatible && usageConfigValid && !activeProtocolChanged && (isSubscription || canProbe);
  const usageMatchesSaved = connectionFingerprint(draft.baseUrl, draft.keyRef ?? draft.apiKey, draft.apiKind) === connectionFingerprint(provider.baseUrl, provider.keyRef ?? provider.apiKey, provider.apiKind) &&
    draft.authMode === provider.authMode && draft.authHeaderMode === provider.authHeaderMode &&
    JSON.stringify(draft.usageQuery) === JSON.stringify(provider.usageQuery);
  const matchedPreset = remoteGatewayBrand(draft) ?? findPresetByUrl(draft.baseUrl, layoutApiKind)?.id ?? CUSTOM_PRESET;

  const currentConnection = fetchedConnection.current === connectionFingerprint(draft.baseUrl, draft.keyRef ?? draft.apiKey, layoutApiKind);
  const selectableModels = currentConnection ? models : [];

  const presetOption = (p: { id: string }) => ({ value: p.id, label: t('claudeCodeConfig.baseUrlPresets.' + p.id) });
  const endpoints = availableChoices(id => id, clients).flatMap(c => c.endpoints);
  const presetOptions = [
    {
      label: t('claudeCodeConfig.remoteGroup'),
      options: [
        ...endpoints.filter(p => presetGroup(p) === 'remote').map(presetOption),
        ...remoteChoices.map(p => ({ value: p.id, label: p.name })),
      ],
    },
    ...(['claude', 'codex'] as const).map(role => ({
      label: t(role === 'claude' ? 'claudeCodeConfig.gatewayClaudeBlockTitle' : 'claudeCodeConfig.gatewayCodexBlockTitle'),
      options: endpoints.filter(p => p.roles.includes(role) && presetGroup(p) !== 'remote').map(presetOption),
    })).filter(group => group.options.length),
    {
      label: t('claudeCodeConfig.baseUrlCustom'),
      options: [{ value: CUSTOM_PRESET, label: t('claudeCodeConfig.baseUrlCustom') }],
    },
  ];

  const protocolTag = () => {
    if (!layoutApiKind) {
      return <Tag style={{ margin: 0, fontSize: 13 }}>{t('claudeCodeConfig.providerProtocolAuto')}</Tag>;
    }
    return (
      <Tag color={layoutApiKind === 'openai' ? 'blue' : 'purple'} style={{ margin: 0, fontSize: 13 }}>
        {layoutApiKind === 'openai'
          ? t('claudeCodeConfig.providerProtocolOpenAiDetected')
          : t('claudeCodeConfig.providerProtocolAnthropicDetected')}
      </Tag>
    );
  };

  const handlePresetChange = (id: string) => {
    fetchedConnection.current = '';
    if (id === 'magpie' || id === 'litellm') {
      patch({
        name: id === 'magpie' ? 'Magpie' : 'LiteLLM', baseUrl: '', apiKey: '', apiKind: 'openai',
        authMode: 'api', authHeaderMode: 'bearer', codexWire: 'openai_responses', usageQuery: { mode: id },
      });
      return;
    }
    if (id === CUSTOM_PRESET) {
      patch({
        name: draft.name.trim() ? draft.name : '',
        baseUrl: '',
        apiKey: '',
        apiKind: undefined, codexWire: undefined, usageQuery: { mode: 'auto' },
        authMode: 'api',
      });
      return;
    }
    const preset = findPresetById(id);
    if (!preset) {
      return;
    }
    patch({
      baseUrl: preset.url,
      ...(normalizeProviderBaseUrl(draft.baseUrl) !== normalizeProviderBaseUrl(preset.url) ? { apiKey: '' } : {}),
      apiKind: preset.apiKind, codexWire: undefined, usageQuery: { mode: 'auto' }, authHeaderMode: 'auto',
      authMode: preset.official ? 'subscription' : 'api',
      name: draft.name.trim() ? draft.name : t(`claudeCodeConfig.baseUrlPresets.${preset.id}`),
      // Provider selection changes the draft; activation is a separate action.
      activeClaude: draft.activeClaude,
      activeCodex: draft.activeCodex,
    });
  };

  const handleAutoMap = () => {
    if (selectableModels.length === 0) {
      return;
    }
    const roleMapped = autoMapClaudeRoleModels(selectableModels, draft);
    patch(roleMapped);
  };

  const handleManualFetch = () => {
    fetchedConnection.current = connectionFingerprint(draft.baseUrl, draft.keyRef ?? draft.apiKey, layoutApiKind);
    onFetchModels(draft.baseUrl, draft.apiKey, layoutApiKind, draft.keyRef);
  };

  const save = () => {
    const finalKind = layoutApiKind;
    const nextDraft = {
      ...draft,
      ...(isNew && { model: draft.model?.trim(), baseUrl: normalizeProviderBaseUrl(draft.baseUrl) }),
      apiKind: finalKind,
      authMode: officialUrl
        ? authMode
        : inferProviderAuthMode({ ...draft, apiKind: finalKind, authMode: 'api' }),
    };
    if (!nextDraft.model?.trim() && nextDraft.sonnetModel?.trim()) {
      nextDraft.model = nextDraft.sonnetModel;
    }
    for (const row of CLAUDE_ROLE_ROWS) {
      const model = nextDraft[row.modelKey]?.trim();
      const display = nextDraft[row.displayKey]?.trim();
      if (model && !display) {
        nextDraft[row.displayKey] = model;
      }
    }
    onSave(nextDraft);
  };


  const wire = isOpenAiProvider && (
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
      <Text type="secondary" style={{fontSize: 13}}>{t('claudeCodeConfig.codexWireLabel')}</Text>
      <Select<'auto' | 'openai_chat' | 'openai_responses'> size="small" aria-label={t('claudeCodeConfig.codexWireLabel')} style={{ flex: '1 1 164px', minWidth: 0 }}
        value={draft.codexWire ?? 'auto'}
        options={[
          { value: 'auto', label: t('claudeCodeConfig.wireAuto', { protocol: inferCodexWireFromBaseUrl(draft.baseUrl) === 'openai_responses' ? 'Responses' : 'Chat' }) },
          { value: 'openai_responses', label: 'Responses' },
          { value: 'openai_chat', label: 'Chat Completions' },
        ]}
        onChange={(value) => patch({ codexWire: value === 'auto' ? undefined : value })}
      />
    </div>
  );
  const authHeader = (<Space size={6} wrap style={{ width: '100%' }}>
    <Text type="secondary" style={{ fontSize: 13 }}>
      {t('claudeCodeConfig.providerAuthHeaderMode')}
    </Text>
    <Tooltip title={t('claudeCodeConfig.providerAuthHeaderModeHint')}>
      <QuestionCircleOutlined style={{ opacity: 0.65, cursor: 'help' }} />
    </Tooltip>
    <Select
      size="small"
      style={{ width: 208, maxWidth: '100%' }}
      value={draft.authHeaderMode ?? 'auto'}
      options={[
        { value: 'auto', label: t('claudeCodeConfig.providerAuthHeaderAuto') },
        { value: 'bearer', label: t('claudeCodeConfig.providerAuthHeaderBearer') },
        { value: 'x-api-key', label: t('claudeCodeConfig.providerAuthHeaderXApiKey') },
        { value: 'both', label: t('claudeCodeConfig.providerAuthHeaderBoth') },
      ]}
      onChange={(value) => patch({ authHeaderMode: value })}
    />
  </Space>);
  const usageSettings = <ProviderUsageSettings allowCustom={!isSubscription} value={draft.usageQuery} onChange={(usageQuery) => patch({ usageQuery })} />;
  const mapping = shouldShowProviderModelConfiguration(Boolean(isNew)) ? (
      <details className="as-mapping" style={sectionStyle(palette)}>
        <summary>{t('claudeCodeConfig.modelMapping')}</summary>
        <Text type="secondary" style={{ display: 'block', fontSize: 13, margin: '2px 0 8px' }}>
          {t('claudeCodeConfig.providerUnifiedModelHint')}
        </Text>
        <Space size={8} wrap style={{ marginBottom: 8 }}>
          <Button size="small" icon={<ReloadOutlined />} disabled={selectableModels.length === 0} onClick={handleAutoMap}>
            {t('claudeCodeConfig.autoMapModels')}
          </Button>
        </Space>
        <Space direction="vertical" style={{ width: '100%' }} size={8}>
          {servesClaude ? (
            <div>
              <Text strong style={{ fontSize: 12 }}>{t('claudeCodeConfig.claudeModelMappingSection')}</Text>
              <Text type="secondary" style={{ display: 'block', fontSize: 13, margin: '4px 0 8px' }}>
                {t('claudeCodeConfig.modelHotSwitchClaudeHint')}
              </Text>
              <Table
                size="small"
                pagination={false}
                scroll={{ x: 610 }}
                rowKey="role"
                dataSource={CLAUDE_ROLE_ROWS}
                columns={[
                  {
                    title: t('claudeCodeConfig.modelRoleColumn'),
                    dataIndex: 'role',
                    width: 88,
                    render: (_value, row) => (
                      <Text style={{ fontSize: 12 }}>{t(row.roleLabelKey)}</Text>
                    ),
                  },
                  {
                    title: t('claudeCodeConfig.modelDisplayNameColumn'),
                    dataIndex: 'displayKey',
                    render: (_value, row) => (
                      <Input
                        size="small"
                        placeholder={draft[row.modelKey]?.trim() || t('claudeCodeConfig.modelDisplayNamePlaceholder')}
                        value={draft[row.displayKey] ?? ''}
                        onChange={(e) => patch({ [row.displayKey]: e.target.value })}
                      />
                    ),
                  },
                  {
                    title: t('claudeCodeConfig.modelRequestedColumn'),
                    dataIndex: 'modelKey',
                    render: (_value, row) => (
                      <ClaudeModelSelect
                        models={selectableModels}
                        value={draft[row.modelKey] ?? ''}
                        onChange={(v) => patch({ [row.modelKey]: v })}
                        placeholder={t('claudeCodeConfig.selectOrManual')}
                        loading={modelsLoading}
                      />
                    ),
                  },
                  {
                    title: t('claudeCodeConfig.modelDeclare1mColumn'),
                    dataIndex: 'declareKey',
                    width: 72,
                    align: 'center',
                    render: (_value, row) =>
                      row.declareKey ? (
                        <Checkbox
                          checked={Boolean(draft[row.declareKey])}
                          aria-label={t('claudeCodeConfig.modelDeclare1mColumn')}
                          onChange={(e) => patch({ [row.declareKey!]: e.target.checked })}
                        />
                      ) : null,
                  },
                ]}
              />
            </div>
          ) : null}
          {servesCodex ? (
            <div>
              <Text strong style={{ fontSize: 12 }}>{t('claudeCodeConfig.codexModelSection')}</Text>
              <Text type="secondary" style={{ display: 'block', fontSize: 13, margin: '4px 0 8px' }}>
                {t('claudeCodeConfig.modelHotSwitchCodexHint')}
              </Text>
              <Text type="secondary" style={labelStyle}>{t('claudeCodeConfig.defaultModel')}</Text>
              <ClaudeModelSelect
                models={selectableModels}
                value={draft.codexModel || draft.model || ''}
                onChange={(v) => patch(draft.codexModel ? { codexModel: v } : { model: v })}
                placeholder={t('claudeCodeConfig.selectOrManual')}
                loading={modelsLoading}
              />
              <Text type="secondary" style={{ display: 'block', fontSize: 13, marginTop: 2 }}>
                {t('claudeCodeConfig.modelDefaultHint')}
              </Text>
              <div style={{ marginTop: 8 }}>
                <Checkbox
                  checked={Boolean(draft.codexEnable1m)}
                  onChange={(e) => patch({ codexEnable1m: e.target.checked })}
                >
                  <Text style={{ fontSize: 12 }}>{t('claudeCodeConfig.codexEnable1m')}</Text>
                </Checkbox>
              </div>
              {draft.codexEnable1m ? (
                <Input
                  size="small"
                  type="number"
                  style={{ marginTop: 6 }}
                  placeholder={t('claudeCodeConfig.codexAutoCompactPlaceholder')}
                  value={draft.codexAutoCompactLimit ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    patch({ codexAutoCompactLimit: raw ? Number(raw) : undefined });
                  }}
                />
              ) : null}
              <Text type="secondary" style={{ display: 'block', fontSize: 13, marginTop: 4 }}>
                {t('claudeCodeConfig.codexCatalogHint')}
              </Text>
            </div>
          ) : null}
        </Space>
      </details>
      ) : null;

  if (setup) {
    return <ProviderConnectionForm
      t={t} choice={setup} draft={draft} patch={patch} saving={Boolean(saving)}
      valid={canSave} canProbe={canProbe} usageValid={usageConfigValid}
      models={selectableModels} modelsLoading={currentConnection && modelsLoading}
      modelsError={currentConnection ? modelsError : null}
      fetchModels={handleManualFetch} save={save} wire={wire}
      advanced={<>{authHeader}{usageSettings}{mapping}</>}
    />;
  }

  return (
    <Space className="as-provider-editor" direction="vertical" style={{ width: '100%' }} size={12}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 10px',
          borderRadius: 8,
          background: palette.surfaceMuted,
          border: `1px solid ${palette.panelBorder}`,
        }}
      >
        <Space size={6} wrap>
          {protocolTag()}
        </Space>
      </div>

      <div>
        <Space size={6} style={{ marginBottom: 8 }}>
          <Text strong style={{ fontSize: 12 }}>{t('claudeCodeConfig.providerConnectionSection')}</Text>
          <Tooltip title={t('claudeCodeConfig.providerConnectionHint')}>
            <QuestionCircleOutlined style={{ opacity: 0.65, cursor: 'help' }} />
          </Tooltip>
        </Space>
        <Space direction="vertical" style={{ width: '100%' }} size={8}>
          <Input
            size="small"
            placeholder={t('claudeCodeConfig.providerNamePlaceholder')}
            value={draft.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
          <div className="as-provider-url">
            <Select
              size="small"
              showSearch={{ optionFilterProp: 'label' }}
              aria-label={t('claudeCodeConfig.providerConnectionSection')}
              value={matchedPreset}
              options={presetOptions}
              popupMatchSelectWidth
              onChange={handlePresetChange}
            />
            <Input
              size="small"
              placeholder={t('claudeCodeConfig.providerUrlPlaceholder')}
              value={draft.baseUrl}
              onChange={(e) => {
                const nextBaseUrl = e.target.value;
                fetchedConnection.current = '';
                const matched = findPresetByUrl(nextBaseUrl);
                patch({
                  baseUrl: nextBaseUrl,
                  ...(normalizeProviderBaseUrl(nextBaseUrl) !== normalizeProviderBaseUrl(draft.baseUrl)
                    ? { apiKey: '', codexWire: remoteMode ? draft.codexWire : undefined } : {}),
                  apiKind: matched?.apiKind ?? draft.apiKind,
                  authMode: isOfficialUrl(nextBaseUrl) && draft.authMode !== 'api' ? 'subscription' : 'api',
                });
              }}
            />
          </div>
          <Tag color={isSubscription ? 'gold' : 'default'} style={{ margin: 0, fontSize: 13 }}>
            {isSubscription ? t('claudeCodeConfig.providerAuthSubscription') : t('claudeCodeConfig.providerAuthApiKey')}
          </Tag>
          {officialUrl && (isOfficialOpenAiBaseUrl(draft.baseUrl) ? codex : claude) ? (
            <Select
              size="small"
              value={authMode}
              style={{ width: '100%' }}
              options={[
                {
                  value: 'subscription',
                  label: t(isOfficialOpenAiBaseUrl(draft.baseUrl) ? 'claudeCodeConfig.providerAuthCodexLogin' : 'claudeCodeConfig.providerAuthClaudeLogin'),
                },
                { value: 'api', label: t('claudeCodeConfig.providerAuthApiKey') },
              ]}
              onChange={(value) => patch({ authMode: value, usageQuery: value === 'subscription' && (remoteMode || draft.usageQuery?.mode === 'custom') ? { mode: 'auto' } : draft.usageQuery })}
            />
          ) : null}
          {!isSubscription ? (
            <>
              <Select
                size="small"
                style={{ width: '100%' }}
                aria-label={t('claudeCodeConfig.providerApiProtocol')}
                placeholder={t('claudeCodeConfig.providerApiProtocol')}
                value={layoutApiKind}
                options={claude
                  ? [{ value: 'openai', label: 'OpenAI-compatible' }, { value: 'anthropic', label: 'Anthropic' }]
                  : [{ value: 'openai', label: 'OpenAI-compatible' }]}
                onChange={(apiKind) => patch({ apiKind })}
              />
              {remoteMode && (
                <Text type={draft.baseUrl && !usageConfigValid ? 'warning' : 'secondary'} style={{ fontSize: 12 }}>
                  {t('claudeCodeConfig.remoteHint', { path: remoteMode === 'magpie' ? '/v1/magpie/limit' : '/key/info' })}
                </Text>
              )}
              {wire}
              <Input.Password
                size="small"
                placeholder={t(draft.keyRef ? 'providerSetup.storedKey' : 'claudeCodeConfig.providerKeyPlaceholder')}
                value={draft.apiKey}
                onChange={(e) => {
                  fetchedConnection.current = '';
                  patch({ apiKey: e.target.value, authMode: 'api' });
                }}
                autoComplete="off"
              />
              {authHeader}
            </>
          ) : (
            <Text type="secondary" style={{ display: 'block', fontSize: 13 }}>
              {isOfficialOpenAiBaseUrl(draft.baseUrl)
                ? t('claudeCodeConfig.providerCodexSubscriptionHint')
                : t('claudeCodeConfig.providerClaudeSubscriptionHint')}
            </Text>
          )}
          {!isSubscription && <Space size={8} wrap>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={modelsLoading}
              disabled={!canProbe}
              onClick={handleManualFetch}
            >
              {t('providerSetup.verify')}
            </Button>
            {currentConnection && modelsError && <Tag color="error">{modelsError}</Tag>}
            {selectableModels.length > 0 && <Tag color="success">{t('claudeCodeConfig.modelsCount', { count: selectableModels.length })}</Tag>}
          </Space>}
        </Space>
      </div>

      {usageSettings}
      {!usageConfigValid ? <Text type="warning">{t('claudeCodeConfig.providerUsageErrors.invalid_usage_config')}</Text> : null}
      {supportsProviderUsageQuery(provider.baseUrl, { apiKind: provider.apiKind, authMode: inferProviderAuthMode(provider), usageQuery: provider.usageQuery }) ? (
        usageMatchesSaved ? <ProviderUsageCard usage={providerUsage} palette={palette} onRefresh={onQueryProviderUsage} />
          : <Text type="secondary">{t('claudeCodeConfig.providerQuotaAfterSave')}</Text>
      ) : null}
      <div style={sectionStyle(palette)}>
        <Space size={6} style={{ marginBottom: 8 }}>
          <Text strong style={{ fontSize: 12 }}>{t('claudeCodeConfig.providerUsageSection')}</Text>
          <Tooltip title={t('claudeCodeConfig.providerUsageHint')}>
            <QuestionCircleOutlined style={{ opacity: 0.65, cursor: 'help' }} />
          </Tooltip>
        </Space>
        <Space direction="vertical" style={{ width: '100%' }} size={6}>
          {claude && <Checkbox
            checked={draft.activeClaude}
            disabled={!canUseApi || !providerSupportsRole(draft, 'claude') || provider.activeClaude}
            onChange={(e) => patch({ activeClaude: e.target.checked })}
          >
            <Text style={{ fontSize: 12 }}>{t('claudeCodeConfig.providerUseForClaude')}</Text>
          </Checkbox>}
          {codex && providerSupportsRole(draft, 'codex') && <Checkbox
            checked={draft.activeCodex}
            disabled={!canUseApi || provider.activeCodex}
            onChange={(e) => patch({ activeCodex: e.target.checked })}
          >
            <Text style={{ fontSize: 12 }}>{t('claudeCodeConfig.providerUseForCodex')}</Text>
          </Checkbox>}
        </Space>
        <Text type="secondary" style={{ display: 'block', fontSize: 13, marginTop: 6 }}>
          {t(activeProtocolChanged ? 'claudeCodeConfig.providerActiveProtocolHint' : 'claudeCodeConfig.providerSelectionHint')}
        </Text>
      </div>

      {mapping}
      {claude && <div style={sectionStyle(palette)}>
        <Text type="secondary" style={labelStyle}>{t('claudeCodeConfig.permissionMode')}</Text>
        <Select
          size="small"
          style={{ width: '100%' }}
          allowClear
          value={draft.permissionMode || undefined}
          placeholder={t('claudeCodeConfig.permissionModePlaceholder')}
          onChange={(v) => patch({ permissionMode: v ?? '' })}
          options={[
            { value: 'default', label: t('claudeCodeConfig.permissionModeDefault') },
            { value: 'bypassPermissions', label: t('claudeCodeConfig.permissionModeBypass') },
          ]}
        />
      </div>}

      <Space wrap>
        <Button
          size="small"
          type="primary"
          icon={<SaveOutlined />}
          disabled={!canSave}
          onClick={save}
        >
          {t('claudeCodeConfig.providerSave')}
        </Button>
        {onRemove ? (
          <Popconfirm title={t('claudeCodeConfig.providerRemoveConfirm')} onConfirm={onRemove}>
            <Button size="small" danger aria-label={t('documentEditor.remove')} icon={<DeleteOutlined />} />
          </Popconfirm>
        ) : null}
      </Space>
    </Space>
  );
}
