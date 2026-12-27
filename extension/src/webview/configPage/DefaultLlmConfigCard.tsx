import * as React from 'react';
import { Button, Form, Input, Select, Tooltip } from 'antd';
import { EditOutlined, KeyOutlined, QuestionCircleOutlined, UpOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { FormInstance } from 'antd';
import type { VscodeThemePalette } from '../theme';
import type { ClaudeModelOption } from './claudeCodeTypes';
import type { ConfigValues, ValidationState } from './types';
import { ValidationAction } from './ValidationAction';
import { EnvLlmModelField, modelKeyTooltip } from './EnvLlmModelField';
import { ModelOptions } from './ThinkingSelect';
import { SIM_LLM_PRESETS, matchSimLlmPreset } from './simLlmPresets';

type Props = {
  t: TFunction;
  palette: VscodeThemePalette;
  form: FormInstance<ConfigValues>;
  baseUrl: string;
  apiKey: string;
  models: ClaudeModelOption[];
  modelsLoading: boolean;
  modelsError: string | null;
  onFetchModels: () => void;
  validationState: ValidationState;
  validateDisabledReason: string | null;
  onValidate: () => void;
  guided?: 'credentials' | 'simulation';
};

export function DefaultLlmConfigCard({
  t,
  palette,
  form,
  baseUrl,
  apiKey,
  models,
  modelsLoading,
  modelsError,
  onFetchModels,
  validationState,
  validateDisabledReason,
  onValidate,
  guided,
}: Props) {
  const safeBaseUrl = baseUrl ?? '';
  const safeApiKey = apiKey ?? '';
  const apiType = Form.useWatch('llmApiType', { form, preserve: true }) || 'openai';
  const [editing, setEditing] = React.useState(false);
  const endpoint = React.useMemo(() => {
    try { return new URL(safeBaseUrl).host; }
    catch { return ''; }
  }, [safeBaseUrl]);
  const presetId = matchSimLlmPreset(safeBaseUrl);
  const canFetch = Boolean(safeBaseUrl.trim() && safeApiKey.trim());
  const showConnection = guided === 'credentials' || editing || !canFetch;
  const fetchFingerprintRef = React.useRef('');
  const connectionFingerprint = `${safeBaseUrl.trim()}::${safeApiKey}::${apiType}`;
  const currentConnection = canFetch && fetchFingerprintRef.current === connectionFingerprint;

  React.useEffect(() => {
    if (guided === 'credentials') return;
    const fingerprint = `${safeBaseUrl.trim()}::${safeApiKey}::${apiType}`;
    if (!canFetch) {
      if (fetchFingerprintRef.current !== fingerprint) {
        fetchFingerprintRef.current = fingerprint;
        onFetchModels();
      }
      return;
    }
    if (fetchFingerprintRef.current === fingerprint) {
      return;
    }
    const timer = window.setTimeout(() => {
      fetchFingerprintRef.current = fingerprint;
      onFetchModels();
    }, 800);
    return () => window.clearTimeout(timer);
  }, [safeApiKey, safeBaseUrl, apiType, canFetch, onFetchModels, guided]);

  const handlePresetChange = (id: string) => {
    if (presetId === id) { return; }
    setEditing(true);
    fetchFingerprintRef.current = '';
    if (id === 'custom') {
      form.setFieldsValue({ llmApiBase: '', llmApiKey: '', llmModel: '' });
      return;
    }
    const preset = SIM_LLM_PRESETS.find((p) => p.id === id);
    if (!preset) {
      return;
    }
    const patch: Partial<ConfigValues> = {
      llmApiBase: preset.baseUrl,
      llmModel: '',
      llmApiKey: '',
    };
    form.setFieldsValue(patch);
  };

  return (
    <section className="as-default-model" aria-label={t('configPage.llm.cardTitle')}>
      {guided !== 'simulation' && <>
        <div className="as-provider-bar">
          <div className="as-provider-picker">
            <KeyOutlined aria-hidden />
            <Select
              aria-label={t('configPage.llm.presetLabel')}
              className="as-preset-select"
              showSearch={{ optionFilterProp: 'label' }}
              value={presetId}
              popupMatchSelectWidth
              options={SIM_LLM_PRESETS.map(preset => ({ value: preset.id, label: t(preset.labelKey) }))}
              onChange={handlePresetChange}
            />
            {!showConnection && <span className="as-credential-state">{endpoint || t('configPage.llm.keySaved')}</span>}
            {!guided && <Tooltip title={t('configPage.pageTabs.simulationIntroBody')}><QuestionCircleOutlined tabIndex={0} /></Tooltip>}
          </div>
          {!guided && canFetch && (
            <Button type="text" aria-expanded={showConnection}
              onClick={() => setEditing(!showConnection)}
              icon={showConnection ? <UpOutlined /> : <EditOutlined />}>
              {t(showConnection ? 'configPage.llm.hideConnection' : 'configPage.llm.editConnection')}
            </Button>
          )}
        </div>
        <div hidden={!showConnection}>
          <div className="as-model-pair as-model-credentials">
            <Form.Item layout="vertical" name="llmApiBase" label={t('configPage.llm.apiBase')}>
              <Input placeholder={t('configPage.llm.apiBasePlaceholder')} onChange={() => setEditing(true)} />
            </Form.Item>
            <Form.Item
              layout="vertical"
              name="llmApiKey"
              label={t('configPage.llm.apiKey')}
              rules={[{ required: true, message: t('configPage.notifications.apiKeyMissing') }]}
              tooltip={modelKeyTooltip(t, presetId)}
            >
              <Input.Password placeholder={t('configPage.llm.apiKeyPlaceholder')} autoComplete="off" onChange={() => setEditing(true)} />
            </Form.Item>
          </div>
        </div>
      </>}
      {guided !== 'credentials' && <div className="as-model-main">
        <Form.Item layout="vertical" name="llmModel" label={t('configPage.llm.modelName')}
          rules={[{ required: true, whitespace: true, message: t('configPage.llm.modelRequired') }]}>
          <EnvLlmModelField
            t={t}
            models={currentConnection ? models : []}
            loading={currentConnection && modelsLoading}
            error={currentConnection ? modelsError : null}
            canFetch={canFetch}
            onFetch={() => {
              fetchFingerprintRef.current = connectionFingerprint;
              onFetchModels();
            }}
            placeholder={t('configPage.llm.modelPlaceholder')}
            action={!guided && (
              <ValidationAction t={t} palette={palette} state={validationState}
                disabledReason={validateDisabledReason} onValidate={onValidate} />
            )}
          />
        </Form.Item>
      </div>}
      {!guided && <ModelOptions t={t} scope="default" />}
    </section>
  );
}
