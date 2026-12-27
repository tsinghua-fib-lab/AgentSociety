import * as React from 'react';
import { AutoComplete, Button, Form, InputNumber, Modal, Space, Typography } from 'antd';
import { DeleteOutlined, ReloadOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { getModelPrice, type GatewayPrices, type ModelPrice, type ModelPricingMap } from './modelPricing';

type Row = { model: string; price: ModelPrice };
const fields = [
  ['inputPerMillion', 'usagePricingInput'],
  ['outputPerMillion', 'usagePricingOutput'],
  ['cacheReadPerMillion', 'usagePricingCacheRead'],
  ['cacheCreationPerMillion', 'usagePricingCacheCreation'],
  ['cacheCreationLongPerMillion', 'usagePricingCacheCreationLong'],
] as const;

type Props = {
  t: TFunction;
  models: string[];
  prices: GatewayPrices;
  onClose: () => void;
  onRefresh: () => void;
  onSave: (pricing: ModelPricingMap) => void;
  onClear: () => void;
};

/** Only explicit overrides belong in the form. Refreshing reference prices must
 * never replace an in-progress edit or turn the entire catalog into overrides.
 */
export function GatewayPricingEditor({ t, prices, models, onRefresh, onSave, onClear, onClose }: Props) {
  const [form] = Form.useForm<{ rows: Row[] }>();
  const rows = Object.entries(prices.custom).map(([model, price]) => ({ model, price }));
  return (
    <Modal
      open width={760} title={t('claudeCodeConfig.usagePricingTitle')}
      onCancel={onClose} onOk={() => form.submit()}
      okText={t('claudeCodeConfig.usagePricingSave')} cancelText={t('claudeCodeConfig.usageCancel')}
    >
      <Typography.Paragraph type="secondary">{t('claudeCodeConfig.usagePricingHint')}</Typography.Paragraph>
      {prices.sources && (
        <Typography.Paragraph type={prices.sources.length ? 'secondary' : 'warning'}>
          {prices.sources.length
            ? t('claudeCodeConfig.usagePriceSources', { sources: prices.sources.join(' · ') })
            : t('claudeCodeConfig.usagePriceOffline')}
        </Typography.Paragraph>
      )}
      <Form
        form={form} layout="vertical" initialValues={{ rows }}
        onFinish={({ rows: values }) => {
          if (values.length) {
            onSave(Object.fromEntries(values.map(({ model, price }) => [model.trim(), price])));
          } else {
            onClear();
          }
          onClose();
        }}
      >
        <Form.List name="rows">
          {(entries, { add, remove }) => (
            <>
              {entries.map(({ key, name }) => (
                <div key={key} style={{ borderBottom: '1px solid var(--vscode-panel-border, #8885)', marginBottom: 12 }}>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Form.Item
                      name={[name, 'model']} style={{ flex: 1, minWidth: 0, marginBottom: 8 }}
                      rules={[{
                        validator: (_, id: string | undefined) => {
                          const all: Row[] = form.getFieldValue('rows');
                          const unique = id?.trim() && !all.some((row, i) =>
                            i !== name && row.model?.trim().toLowerCase() === id.trim().toLowerCase());
                          return unique ? Promise.resolve() : Promise.reject(new Error(t('claudeCodeConfig.usageUniqueModel')));
                        },
                      }]}
                    >
                      <AutoComplete
                        placeholder={t('claudeCodeConfig.usagePricingModel')}
                        options={models.map(value => ({ value }))}
                        filterOption={(query, option) => !!option?.value.toLowerCase().includes(query.toLowerCase())}
                        onSelect={(id) => {
                          const price = getModelPrice(id, prices.remote);
                          form.setFieldValue(['rows', name, 'price'], { ...price });
                        }}
                      />
                    </Form.Item>
                    <Button danger icon={<DeleteOutlined />} onClick={() => remove(name)}
                      aria-label={t('claudeCodeConfig.usageRemovePrice')} />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(122px, 1fr))', gap: 8 }}>
                    {fields.map(([field, label]) => (
                      <Form.Item
                        key={field} label={t('claudeCodeConfig.' + label)} name={[name, 'price', field]}
                        normalize={value => value ?? undefined}
                        style={{ marginBottom: 12 }}
                        rules={[{ type: 'number', min: 0, required: field === 'inputPerMillion' || field === 'outputPerMillion',
                          message: t('claudeCodeConfig.usageValidRate') }]}
                      >
                        <InputNumber min={0} step={0.01} style={{ width: '100%' }} />
                      </Form.Item>
                    ))}
                  </div>
                </div>
              ))}
              <Space wrap>
                <Button onClick={() => add({ model: '', price: {} })}>{t('claudeCodeConfig.usagePricingAdd')}</Button>
                <Button icon={<ReloadOutlined />} onClick={onRefresh}>{t('claudeCodeConfig.usagePricingRefresh')}</Button>
                <Button disabled={!entries.length} onClick={() => form.setFieldValue('rows', [])}>
                  {t('claudeCodeConfig.usagePricingReset')}
                </Button>
              </Space>
            </>
          )}
        </Form.List>
      </Form>
    </Modal>
  );
}
