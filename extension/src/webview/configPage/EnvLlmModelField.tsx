import * as React from 'react';
import { Button, Space, Tag, Typography } from 'antd';
import type { FormItemProps } from 'antd';
import { QuestionCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { ClaudeModelOption } from './claudeCodeTypes';
import { ClaudeModelSelect } from './ClaudeModelSelect';
import { SIM_LLM_PRESETS } from './simLlmPresets';

export function modelKeyTooltip(t: TFunction, presetId: string): FormItemProps['tooltip'] {
  const preset = SIM_LLM_PRESETS.find(entry => entry.id === presetId);
  return {
    title: t(preset?.hintKey ?? 'configPage.llm.apiKeyRequiredHint'),
    trigger: ['hover', 'focus'],
    icon: <QuestionCircleOutlined tabIndex={0} />,
  };
}

type Props = {
  id?: string;
  t: TFunction;
  value?: string;
  onChange?: (value: string) => void;
  models: ClaudeModelOption[];
  loading: boolean;
  error: string | null;
  canFetch: boolean;
  onFetch: () => void;
  placeholder: string;
  action?: React.ReactNode;
};

export function EnvLlmModelField({
  id,
  t,
  value,
  onChange,
  models,
  loading,
  error,
  canFetch,
  onFetch,
  placeholder,
  action,
}: Props) {
  return (
    <Space direction="vertical" style={{ width: '100%' }} size={6}>
      <div className="as-model-controls">
        <Space.Compact style={{ width: '100%' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <ClaudeModelSelect
              id={id}
              value={value}
              onChange={onChange}
              models={models}
              placeholder={placeholder}
              loading={loading}
            />
          </div>
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            disabled={!canFetch}
            onClick={onFetch}
          >
            {t('configPage.llm.fetchModels')}
          </Button>
        </Space.Compact>
        {action}
      </div>
      {error && <Typography.Text role="alert" type="danger" style={{ overflowWrap: 'anywhere' }}>{error}</Typography.Text>}
      {!error && models.length > 0 && (
        <Tag color="success">{t('configPage.llm.modelsCount', { count: models.length })}</Tag>
      )}
    </Space>
  );
}
