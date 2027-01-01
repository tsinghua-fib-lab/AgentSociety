import { AutoComplete, Button, Form, Grid, InputNumber, Space, Table, Typography } from 'antd';
import { DeleteOutlined, ReloadOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { getModelPrice, lookupPricing, type PricingEditorState, type GatewayPrices, type ModelPrice, type ModelPricingMap } from './modelPricing';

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
  state: PricingEditorState;
  refreshing: boolean;
};

/** Only explicit overrides belong in the form. Refreshing reference prices must
 * never replace an in-progress edit or turn the entire catalog into overrides.
 */
export function GatewayPricingEditor({ t, prices, models, onRefresh, onSave, state, refreshing, onClose }: Props) {
  const compact = !Grid.useBreakpoint().sm;
  const [form] = Form.useForm<{ rows: Row[] }>();
  const rows = Object.entries(prices.custom).map(([model, price]) => ({ model, price }));
  const saving = state === 'saving';
  const drafts: Row[] = Form.useWatch('rows', form) ?? rows;
  const yuan = Object.entries(prices.fiblab ?? {}).map(([model, price]) => ({ model, ...price }));
  const ids = [...new Set([...models, ...(prices.configured ?? []), ...Object.keys(prices.remote)])];
  const editing = new Set(drafts.map(row => row.model?.trim().toLowerCase()));
  const manual = Object.fromEntries(drafts.filter(row => row.model).map(row => [row.model, row.price]));
  const references = ids.filter(id => !editing.has(id.toLowerCase())).map(model => {
    const override = lookupPricing(model, manual);
    const remote = lookupPricing(model, prices.remote);
    const price = override ?? remote ?? getModelPrice(model);
    const source = override ? 'usagePriceManual' : remote ? 'usagePriceRemote' : price ? 'usagePriceBuiltin' : 'usagePriceMissing';
    return { model, price, source };
  });
  return (
    <section className="as-price-editor" aria-label={t('claudeCodeConfig.usagePricingTitle')}>
      <div className="as-hub-line">
        <strong>{t('claudeCodeConfig.usagePricingTitle')}</strong>
        <Space>
          <Button disabled={saving} onClick={onClose}>{t('claudeCodeConfig.usageCancel')}</Button>
          <Button type="primary" loading={saving} onClick={() => form.submit()}>{t('claudeCodeConfig.usagePricingSave')}</Button>
        </Space>
      </div>
      {yuan.length > 0 && (
        <details style={{ marginBottom: 12 }}>
          <summary style={{ cursor: 'pointer' }}>{t('claudeCodeConfig.usageYuanTable')}</summary>
          <Table size="small" rowKey="model" dataSource={yuan} tableLayout="fixed" pagination={false}
            columns={[
              { title: t('claudeCodeConfig.usagePricingModel'), dataIndex: 'model', ellipsis: true },
              ...fields.slice(0, 2).map(([field, label]) => ({
                title: t('claudeCodeConfig.' + label), dataIndex: field, width: 84,
              })),
            ]} />
        </details>
      )}
      <Typography.Paragraph type="secondary">{t('claudeCodeConfig.usagePricingHint')}</Typography.Paragraph>
      {refreshing ? (
        <Typography.Paragraph role="status">{t('claudeCodeConfig.usagePriceRefreshing')}</Typography.Paragraph>
      ) : prices.sources && (
        <Typography.Paragraph type={prices.sources.length ? 'secondary' : 'warning'}>
          {prices.sources.length
            ? t('claudeCodeConfig.usagePriceSources', { sources: prices.sources.join(' · ') })
            : t('claudeCodeConfig.usagePriceOffline')}
        </Typography.Paragraph>
      )}
      <Form
        form={form} layout="vertical" scrollToFirstError initialValues={{ rows }} disabled={saving}
        onFinish={({ rows: values }) => onSave(Object.fromEntries(values.map(({ model, price }) => [model.trim(), price])))}
      >
        <Form.List name="rows">
          {(entries, { add, remove }) => (
            <>
              {references.length > 0 && (
                <Table
                  size="small" rowKey="model" dataSource={references} tableLayout="fixed"
                  pagination={references.length > 5 ? { pageSize: 5, size: 'small' } : false}
                  style={{ marginBottom: 16 }}
                  columns={[
                    {
                      title: t('claudeCodeConfig.usagePricingModel'),
                      dataIndex: 'model',
                      ellipsis: !compact,
                      render: (model: string, row) => compact ? (
                        <div className="as-compact-rate">
                          <strong>{model}</strong>
                          <div>{t('claudeCodeConfig.' + row.source)}</div>
                          {row.price && fields.slice(0, 2).map(([field, label]) => (
                            <span key={field}>{t('claudeCodeConfig.' + label)} {row.price?.[field] ?? '—'}</span>
                          ))}
                        </div>
                      ) : model,
                    },
                    ...(compact ? [] : [
                      { title: t('claudeCodeConfig.usagePriceSource'), width: 112,
                        render: (_: unknown, row: typeof references[number]) => t('claudeCodeConfig.' + row.source) },
                      ...fields.slice(0, 2).map(([field, label]) => ({
                        title: t('claudeCodeConfig.' + label), width: 86,
                        render: (_: unknown, row: typeof references[number]) => row.price?.[field] ?? '—',
                      })),
                    ]),
                    { width: 112, render: (_, { model, price }) => (
                      <Button size="small" onClick={() => add({ model, price: { ...price } })}>
                        {t(price ? 'claudeCodeConfig.usagePriceOverride' : 'claudeCodeConfig.usagePricingFix')}
                      </Button>
                    ) },
                  ]}
                />
              )}
              {entries.length > 0 && <Typography.Paragraph strong>{t('claudeCodeConfig.usagePriceManual')}</Typography.Paragraph>}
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
                        options={ids.map(value => ({ value }))}
                        filterOption={(query, option) => !!option?.value.toLowerCase().includes(query.toLowerCase())}
                        onSelect={(id) => {
                          const price = getModelPrice(id, prices.remote);
                          const path: ['rows', number, 'price'] = ['rows', name, 'price'];
                          const current = form.getFieldValue(path) ?? {};
                          if (price && !Object.values(current).some(value => typeof value === 'number')) {
                            form.setFieldValue(path, { ...price });
                          }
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
                <Button icon={<ReloadOutlined />} loading={refreshing} onClick={onRefresh}>{t('claudeCodeConfig.usagePricingRefresh')}</Button>
                <Button disabled={!entries.length} onClick={() => form.setFieldValue('rows', [])}>
                  {t('claudeCodeConfig.usagePricingReset')}
                </Button>
              </Space>
            </>
          )}
        </Form.List>
      </Form>
      {state === 'failed' && <Typography.Text type="danger" role="alert">{t('claudeCodeConfig.usagePricingFailed')}</Typography.Text>}
    </section>
  );
}
