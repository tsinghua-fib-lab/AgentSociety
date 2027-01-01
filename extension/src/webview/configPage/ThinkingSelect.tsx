import * as React from 'react';
import { Collapse, Form, Input, Segmented, Select } from 'antd';
import { parseSamplingTemperature } from '../../shared/samplingTemperature';
import type { TFunction } from 'i18next';

/**
 * 推理模式的三态选择。
 *
 * 值直接就是写进 .env 的字符串：`''` / `'on'` / `'off'`。
 * 空串与「未设置」等价 —— 后端 `_env_str` 把 unset 与 blank 一视同仁当作 None，
 * 即不发送任何推理相关参数（见 agentsociety2/config/config.py 的 get_llm_thinking）。
 * 因此不需要 ENV_LLM_SLOT 那样的哨兵 + 双向映射。
 */
export const THINKING_INHERIT = '';
export const THINKING_ON = 'on';
export const THINKING_OFF = 'off';

type Props = {
  t: TFunction;
  id?: string;
  scope?: 'default' | 'coder';
  value?: string;
  onChange?: (value: string) => void;
};

function ThinkingSelect({ t, id, value, onChange }: Props) {
  const inheritLabel = t('configPage.thinking.inheritDefault');
  const options = React.useMemo(
    () => [
      { value: THINKING_INHERIT, label: inheritLabel },
      { value: THINKING_ON, label: t('configPage.thinking.on') },
      { value: THINKING_OFF, label: t('configPage.thinking.off') },
    ],
    [inheritLabel, t]
  );

  return (
    <Segmented
      block
      id={id}
      aria-label={t('configPage.llm.thinking')}
      value={value ?? THINKING_INHERIT}
      onChange={(next) => onChange?.(next ?? THINKING_INHERIT)}
      placeholder={inheritLabel}
      options={options}
    />
  );
}

export const modelProtocols = {
  openai: 'OpenAI Chat Completions',
  anthropic: 'Anthropic Messages',
};

export function ModelProtocolField({ t, scope = 'default' }: Pick<Props, 't' | 'scope'>) {
  const coder = scope === 'coder';
  return (
    <Form.Item layout="vertical" name={coder ? 'coderLlmApiType' : 'llmApiType'}
      label={t('configPage.thinking.apiType')} tooltip={t('configPage.thinking.apiTypeHint')}>
      <Select aria-label={t(coder ? 'configPage.thinking.coderApiType' : 'configPage.thinking.apiType')} options={[
        ...(coder ? [{ value: '', label: t('configPage.thinking.inheritCoder') }] : []),
        ...Object.entries(modelProtocols).map(([value, label]) => ({ value, label })),
      ]} />
    </Form.Item>
  );
}

export function ModelOptions({ t, scope = 'default' }: Pick<Props, 't' | 'scope'>) {
  const form = Form.useFormInstance();
  const ownApiType = Form.useWatch(scope === 'coder' ? 'coderLlmApiType' : 'llmApiType', form);
  const defaultApiType = Form.useWatch('llmApiType', form);
  const apiType = ownApiType || defaultApiType || 'openai';
  const formatName = scope === 'coder' ? 'coderLlmThinkingFormat' : 'llmThinkingFormat';
  const thinkingName = scope === 'coder' ? 'coderLlmThinking' : 'llmThinking';
  const thinking = Form.useWatch(thinkingName, form);
  const summary = thinking === 'on' || thinking === 'off'
    ? t('configPage.llm.thinking') + ' · ' + t('configPage.thinking.' + thinking)
    : null;
  return <Collapse ghost className="as-model-expand" size="small" items={[{
    key: 'thinking-options', label: t('configPage.thinking.advanced'), extra: summary, forceRender: true,
    children: <div className="as-model-options">
      <Form.Item layout="vertical" name={thinkingName} label={t('configPage.llm.thinking')}
        tooltip={t(scope === 'coder' ? 'configPage.coder.thinkingHint' : 'configPage.llm.thinkingHint')}>
        <ThinkingSelect t={t} scope={scope} />
      </Form.Item>
      <Form.Item layout="vertical" name={scope === 'coder' ? 'coderLlmTemperature' : 'llmTemperature'}
        label={t('configPage.thinking.temperature')}
        tooltip={t('configPage.thinking.temperatureHint')}
        rules={[{ validator: async (_, raw?: string) => {
          try { parseSamplingTemperature(raw); }
          catch { throw new Error(t('configPage.thinking.temperatureRange')); }
        } }]}>
        <Input inputMode="decimal" autoComplete="off"
          placeholder={t(scope === 'coder' ? 'configPage.thinking.inheritCoder' : 'configPage.thinking.inheritDefault')} />
      </Form.Item>
      <ModelProtocolField t={t} scope={scope} />
      <Form.Item layout="vertical" hidden={apiType === 'anthropic'} name={formatName} label={t('configPage.thinking.format')} tooltip={t('configPage.thinking.formatHint')}>
        <Select aria-label={t(scope === 'coder' ? 'configPage.thinking.coderFormat' : 'configPage.thinking.format')} disabled={apiType === 'anthropic'} options={[
          { value: '', label: t(scope === 'coder' ? 'configPage.thinking.inheritCoder' : 'configPage.thinking.standard') },
          { value: 'thinking', label: 'thinking.type' },
          { value: 'enable_thinking', label: 'enable_thinking' },
          { value: 'chat_template_kwargs', label: 'chat_template_kwargs.enable_thinking' },
          { value: 'reasoning', label: 'reasoning.enabled' },
        ]} />
      </Form.Item>
    </div>,
  }]} />;
}
