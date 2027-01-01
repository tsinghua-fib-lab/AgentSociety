import * as React from 'react';
import { useAgentPreferences } from './agentPreferences';
import { AutoComplete, Button, Checkbox, ConfigProvider, Input, Select, Typography } from 'antd';
import { CheckCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { AiCliProviderRecord } from './aiCliProviderTypes';
import type { ClaudeModelOption } from './claudeCodeTypes';
import { findPresetByUrl } from '../../aiCli/providerPresets';
import { needsTranslation, validProviderUrl, type SetupChoice } from '../../aiCli/providerSetup';
import { normalizeProviderBaseUrl } from '../../aiCli/providerBaseUrl';

type Props = {
  t: TFunction;
  choice: SetupChoice;
  draft: AiCliProviderRecord;
  patch: (partial: Partial<AiCliProviderRecord>) => void;
  saving: boolean;
  valid: boolean;
  canProbe: boolean;
  usageValid: boolean;
  models: ClaudeModelOption[];
  modelsLoading: boolean;
  modelsError: string | null;
  fetchModels: () => void;
  save: () => void;
  wire: React.ReactNode;
  advanced: React.ReactNode;
};

export function ProviderConnectionForm({
  t,
  choice,
  draft,
  patch,
  saving,
  valid,
  canProbe,
  usageValid,
  models,
  modelsLoading,
  modelsError,
  fetchModels,
  save,
  wire,
  advanced,
}: Props) {
  const { clients } = useAgentPreferences();
  const claude = clients.includes('claude');
  const officialApi = choice.endpoints.some((p) => p.official);
  const paired = choice.endpoints.length > 1;
  const editable = !choice.endpoints.length;
  const remote = draft.usageQuery?.mode;
  const isRemote = remote === 'magpie' || remote === 'litellm';
  const urlValid = validProviderUrl(draft.baseUrl);
  const needsModel = draft.activeCodex && !draft.model?.trim();
  const activate = draft.activeClaude || draft.activeCodex;
  const translation = [
    draft.activeClaude && needsTranslation(draft, 'claude') && 'Claude Code',
    draft.activeCodex && needsTranslation(draft, 'codex') && 'Codex',
  ]
    .filter(Boolean)
    .join(' / ');
  const protocol = claude && (
    <Select
      aria-label={t('claudeCodeConfig.providerApiProtocol')}
      value={draft.apiKind}
      options={[
        { value: 'openai', label: 'OpenAI-compatible' },
        { value: 'anthropic', label: 'Anthropic' },
      ]}
      onChange={(apiKind) => patch({ apiKind, codexWire: undefined })}
    />
  );
  const changeAddress = (baseUrl: string) => {
    const changed = normalizeProviderBaseUrl(baseUrl) !== normalizeProviderBaseUrl(draft.baseUrl);
    const match = findPresetByUrl(baseUrl, draft.apiKind) ?? findPresetByUrl(baseUrl);
    patch({
      baseUrl,
      apiKind: claude ? match?.apiKind ?? draft.apiKind : 'openai',
      ...(changed && {
        apiKey: '',
        codexWire: isRemote ? draft.codexWire : undefined,
      }),
    });
  };
  const validationIssue = () => {
    if (!draft.baseUrl.trim()) {
      return 'addressNeeded';
    }
    if (!urlValid) {
      return 'badAddress';
    }
    if (!usageValid) {
      return isRemote ? 'secureAddress' : 'badQuota';
    }
    if (!draft.apiKey.trim()) {
      return 'keyNeeded';
    }
    if (needsModel) {
      return 'modelNeeded';
    }
    return undefined;
  };
  const issue = validationIssue();
  return (
    <ConfigProvider componentDisabled={saving}>
      <div className="as-connection">
        {paired && (
          <div className="as-setup-pair" role="group" aria-label={t('providerSetup.endpoint')}>
            {choice.endpoints.map((p) => (
              <button
                type="button"
                key={p.id}
                disabled={saving}
                aria-pressed={draft.apiKind === p.apiKind && draft.baseUrl === p.url}
                onClick={() =>
                  patch({
                    baseUrl: p.url,
                    apiKind: p.apiKind,
                    codexWire: undefined,
                    ...(new URL(p.url).origin !== new URL(draft.baseUrl).origin && { apiKey: '' }),
                  })
                }
              >
                <span>
                  <b>{p.apiKind === 'anthropic' ? 'Claude Code' : 'Codex'}</b>
                  <small>
                    {p.apiKind === 'anthropic'
                      ? 'Messages'
                      : p.codexWire === 'openai_responses'
                        ? 'Responses'
                        : 'Chat Completions'}
                  </small>
                </span>
                {draft.apiKind === p.apiKind && draft.baseUrl === p.url && <CheckCircleOutlined />}
              </button>
            ))}
          </div>
        )}
        {officialApi && <p className="as-setup-notice">{t('providerSetup.apiNotice')}</p>}
        {editable ? (
          <div className="as-connection-address">
            <label>
              Base URL
              <Input
                autoFocus
                placeholder="https://gateway.example.com/v1"
                value={draft.baseUrl}
                status={draft.baseUrl && (!urlValid || (isRemote && !usageValid)) ? 'error' : undefined}
                onChange={(e) => changeAddress(e.target.value)}
              />
            </label>
            <div>
              <span>{t('claudeCodeConfig.providerApiProtocol')}</span>
              {protocol}
            </div>
          </div>
        ) : (
          <p className="as-setup-url">
            <span>{t('providerSetup.address')}</span> <code>{draft.baseUrl}</code>
          </p>
        )}
        {isRemote && (
          <p>
            {t('providerSetup.quotaHint', {
              path: remote === 'magpie' ? '/v1/magpie/limit' : '/key/info',
            })}
          </p>
        )}
        <div>
          <label htmlFor="as-setup-key">API Key</label>
          <div className="as-setup-key">
            <Input.Password
              id="as-setup-key"
              placeholder={t('providerSetup.pasteKey')}
              autoFocus={!editable}
              value={draft.apiKey}
              onChange={(e) => patch({ apiKey: e.target.value })}
              autoComplete="off"
            />
            <Button
              icon={<ReloadOutlined />}
              disabled={!canProbe}
              loading={modelsLoading}
              onClick={fetchModels}
            >
              {t('providerSetup.verify')}
            </Button>
          </div>
          <div role="status" className="as-fetch-status">
            {modelsError ? (
              <Typography.Text type="warning">
                {modelsError} {t('providerSetup.manual')}
              </Typography.Text>
            ) : models.length ? (
              <Typography.Text type="success">
                <CheckCircleOutlined /> {t('providerSetup.found', { count: models.length })}
              </Typography.Text>
            ) : (
              t('providerSetup.readOnly')
            )}
          </div>
        </div>
        <div className="as-setup-fields">
          <div>
            <label htmlFor="as-setup-model">{t('claudeCodeConfig.defaultModel')}</label>
            <AutoComplete
              id="as-setup-model"
              allowClear
              value={draft.model ?? ''}
              onChange={(value) => patch({ model: value ?? '' })}
              options={models.map((m) => ({
                value: m.id,
                label: m.label && m.id !== m.label ? m.label + ' · ' + m.id : m.id,
              }))}
              filterOption={(input, option) =>
                String(option?.label).toLowerCase().includes(input.toLowerCase())
              }
              placeholder={t('providerSetup.selectModel')}
            />
          </div>
          <label>
            {t('providerSetup.displayName')}
            <Input
              placeholder={t('claudeCodeConfig.providerNamePlaceholder')}
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </label>
        </div>
        <div className="as-setup-activate">
          <b>{t('providerSetup.makeDefault')}</b>
          {claude && (
            <Checkbox checked={draft.activeClaude} onChange={(e) => patch({ activeClaude: e.target.checked })}>
              Claude Code
            </Checkbox>
          )}
          {clients.includes('codex') && draft.apiKind === 'openai' && (
            <Checkbox checked={draft.activeCodex} onChange={(e) => patch({ activeCodex: e.target.checked })}>
              Codex
            </Checkbox>
          )}
          <p>
            {translation
              ? t('providerSetup.bridge', { client: translation })
              : t(activate ? 'providerSetup.switchHint' : 'providerSetup.keepCurrent')}
          </p>
        </div>
        <details className="as-setup-more">
          <summary>{t('providerSetup.advanced')}</summary>
          {!editable && !paired && protocol}
          {wire}
          {advanced}
        </details>
      </div>
      <div className="as-setup-submit">
        <span role="status">{issue ? t('providerSetup.' + issue) : ''}</span>
        <Button type="primary" loading={saving} disabled={!valid || Boolean(issue)} onClick={save}>
          {t(activate ? 'providerSetup.saveAndUse' : 'providerSetup.saveOnly')}
        </Button>
      </div>
    </ConfigProvider>
  );
}
