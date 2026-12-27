import * as React from 'react';
import './gatewayUsage.css';
import {
  Alert,
  Button,
  InputNumber,
  Popconfirm,
  Select,
  Segmented,
  Space,
  Spin,
  Table,
  Tooltip,
  Typography,
} from 'antd';
import {
  BarChartOutlined,
  ClearOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import type { VscodeThemePalette } from '../theme';
import type { AiCliGatewayStatus } from './claudeCodeTypes';
import type { TokenUsageRecord } from './gatewayUsageTypes';
import { localDateKey, requestCost, summarizeUsageCost } from '../../shared/gatewayUsageSummary';
import { aggregateUsage, sanitizeUsageRecords } from '../../services/gatewayUsageTracker';
import { GatewayBudget, type GatewayBudgetProps } from './GatewayBudget';
import { GatewayPricingEditor } from './GatewayPricingEditor';
import { formatCost, mergeModelPricing, type GatewayPrices, type ModelPricingMap, type PricingEditorState } from './modelPricing';
import { GatewayUsageChart } from './GatewayUsageChart';
import {
  aggregateByProvider,
  buildUsageChartSeries,
  computeUsageSuccessRate,
  filterRecordsByApp,
  filterRecordsByRange,
  formatChartCost,
  formatTokenCount,
  resolveRecordProvider,
  selectAccountingRecords,
  type UsageAppFilter,
  type UsageRangeFilter,
  type UsageTrendMetric,
} from './gatewayUsageView';

const { Text } = Typography;

function metricTone(color: string): React.CSSProperties {
  return {
    fontSize: 22,
    lineHeight: 1.15,
    fontWeight: 650,
    color,
    letterSpacing: '-0.02em',
  };
}

export interface GatewayUsagePanelProps extends GatewayBudgetProps {
  palette: VscodeThemePalette;
  gatewayStatus?: AiCliGatewayStatus;
  records: TokenUsageRecord[];
  loading: boolean;
  onRefresh: () => void;
  onClear: () => void;
  gatewayPrices: GatewayPrices;
  onGetPricing: () => void;
  onRefreshPricing: () => void;
  onSavePricing: (pricing: ModelPricingMap) => void;
  pricingEditor: PricingEditorState;
  refreshingPricing: boolean;
  onClosePricing: () => void;
  /** Restrict usage to enabled apps. An empty list leaves the history unfiltered. */
  enabledApps?: ReadonlyArray<'claude' | 'codex'>;
}

export function GatewayUsagePanel({
  t,
  palette,
  gatewayStatus,
  records,
  loading,
  onRefresh,
  onClear,
  gatewayPrices,
  budget,
  savingBudget,
  onSaveBudget,
  onGetPricing,
  onRefreshPricing,
  onSavePricing,
  pricingEditor,
  refreshingPricing,
  onClosePricing,
  enabledApps,
}: GatewayUsagePanelProps) {
  const visibleApps = React.useMemo(
    (): ReadonlyArray<'claude' | 'codex'> => enabledApps ?? ['claude', 'codex'],
    [enabledApps]
  );
  const prices = React.useMemo(
    () => mergeModelPricing(gatewayPrices.remote, gatewayPrices.custom), [gatewayPrices]
  );
  const [trendMetric, setTrendMetric] = React.useState<UsageTrendMetric>('tokens');
  const [appFilter, setAppFilter] = React.useState<UsageAppFilter>('all');
  const [rangeFilter, setRangeFilter] = React.useState<UsageRangeFilter>('7d');
  const [detailView, setDetailView] = React.useState<'overview' | 'requests' | 'providers'>('overview');

  React.useEffect(() => {
    if (appFilter === 'all') {
      return;
    }
    if (!visibleApps.includes(appFilter)) {
      setAppFilter(visibleApps.length === 1 ? visibleApps[0] : 'all');
    }
  }, [appFilter, visibleApps]);
  const [model, setModel] = React.useState<string>();
  const [provider, setProvider] = React.useState<string>();
  const [planned, setPlanned] = React.useState<number | null>(100);
  const clean = React.useMemo(() => sanitizeUsageRecords(records), [records]);
  const accounting = React.useMemo(
    () => selectAccountingRecords(clean), [clean]
  );
  const rangeRecords = React.useMemo(
    () => filterRecordsByRange(accounting, rangeFilter), [accounting, rangeFilter]
  );
  const rangeIsEmpty = accounting.length > 0 && rangeRecords.length === 0;
  const showProbeOnlyWarning = clean.length > 0 && !accounting.length;
  const showClaudeRouteWarning =
    Boolean(gatewayStatus?.running) &&
    gatewayStatus?.routeClaude === false &&
    (gatewayStatus?.claudeProxyAvailable ?? true);
  const scopedRecords = React.useMemo(() => {
    const enabled = visibleApps.length
      ? rangeRecords.filter((record) => visibleApps.includes(record.app))
      : rangeRecords;
    return filterRecordsByApp(enabled, appFilter);
  }, [rangeRecords, visibleApps, appFilter]);
  const providers = React.useMemo(
    () => [...new Set(scopedRecords.map(resolveRecordProvider))].sort(), [scopedRecords]
  );
  const providerRecords = React.useMemo(() => provider
    ? scopedRecords.filter((r) => resolveRecordProvider(r) === provider)
    : scopedRecords, [scopedRecords, provider]);
  const models = React.useMemo(
    () => [...new Set(providerRecords.map((r) => r.model))].sort(), [providerRecords]
  );
  const filteredRecords = React.useMemo(() => model
    ? providerRecords.filter((r) => r.model === model)
    : providerRecords, [providerRecords, model]);
  const activeAggregation = React.useMemo(
    () => aggregateUsage(filteredRecords, localDateKey), [filteredRecords]
  );

  const costs = React.useMemo(
    () => summarizeUsageCost(filteredRecords, prices), [filteredRecords, prices]
  );
  const costByBucket = activeAggregation.timeSeries.map((b) => costs.byDay.get(b.key) ?? null);

  const needsRates = costs.missingPrice > 0 || costs.missingCachePrice > 0;
  const projection = costs.average !== null && planned !== null && planned > 0
    ? costs.average * planned : null;
  const planExcess = budget && !costs.missing && !budget.missing && !budget.historyFull && budget.spent < budget.limitUsd && projection
    ? Number((budget.spent + projection - budget.limitUsd).toFixed(10)) : 0;
  const successRate = React.useMemo(
    () => computeUsageSuccessRate(filteredRecords),
    [filteredRecords]
  );
  const providerRows = React.useMemo(
    () => aggregateByProvider(filteredRecords),
    [filteredRecords]
  );
  const requestRows = React.useMemo(
    () =>
      detailView !== 'requests' ? [] : [...filteredRecords]
        .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))
        .slice(0, 200)
        .map((record, index) => ({
          ...record,
          key: `${record.requestId}-${index}`,
        })),
    [detailView, filteredRecords]
  );

  const usageToolbar = (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
      <Space>
        <BarChartOutlined />
        <Text strong style={{ fontSize: 16 }}>{t('claudeCodeConfig.usageTitle')}</Text>
        <Tooltip title={t('claudeCodeConfig.usageLocalScope')}>
          <InfoCircleOutlined tabIndex={0} aria-label={t('claudeCodeConfig.usageLocalScope')} />
        </Tooltip>
      </Space>
      <Space size={[8, 6]} wrap>
        <Segmented
          value={rangeFilter}
          onChange={(value) => setRangeFilter(value as UsageRangeFilter)}
          options={[
            { label: t('claudeCodeConfig.usageRangeToday'), value: 'today' },
            { label: t('claudeCodeConfig.usageRange7d'), value: '7d' },
            { label: t('claudeCodeConfig.usageRange30d'), value: '30d' },
            { label: t('claudeCodeConfig.usageRangeAll'), value: 'all' },
          ]}
        />
        <Button icon={<SettingOutlined />} onClick={onGetPricing} disabled={loading && !records.length}>
          {t('claudeCodeConfig.usagePricingTitle')}
        </Button>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={onRefresh}>
          {t('claudeCodeConfig.usageRefresh')}
        </Button>
        <Popconfirm
          title={t(budget ? 'claudeCodeConfig.budgetConfirmClear' : 'claudeCodeConfig.usageConfirmClear')}
          okText={t('claudeCodeConfig.usageClear')}
          cancelText={t('claudeCodeConfig.usageCancel')}
          onConfirm={onClear}
        >
          <Button type="text" danger disabled={!records.length} icon={<ClearOutlined />}>
            {t('claudeCodeConfig.usageClear')}
          </Button>
        </Popconfirm>
      </Space>
    </div>
  );

  const { labels, series } = buildUsageChartSeries(activeAggregation, trendMetric, t, palette, costByBucket);
  const hasTrend = labels.length > 0;
  const cacheable = activeAggregation.totalInputTokens + activeAggregation.totalCacheReadTokens;
  const tokenParts = [
    {
      id: 'input',
      label: t('claudeCodeConfig.usageColInput'),
      value: activeAggregation.totalInputTokens,
      color: 'var(--as-chart-blue, #3277b8)',
    },
    {
      id: 'output',
      label: t('claudeCodeConfig.usageColOutput'),
      value: activeAggregation.totalOutputTokens,
      color: 'var(--as-teal, #007568)',
    },
    {
      id: 'cacheRead',
      label: t('claudeCodeConfig.usageCacheRead'),
      value: activeAggregation.totalCacheReadTokens,
      color: 'var(--as-coral, #d45741)',
    },
    {
      id: 'cacheCreate',
      label: t('claudeCodeConfig.usageCacheCreation'),
      value: activeAggregation.totalCacheCreationTokens,
      color: 'var(--as-plum, #95609c)',
    },
  ].filter((part) => part.value > 0);
  const totalTokens = activeAggregation.totalTokens;
  let offset = 0;
  const arcs = tokenParts.map((part) => {
    const start = offset;
    offset += part.value / totalTokens * 100;
    return `${part.color} ${start}% ${offset}%`;
  });

  const modelColumns = [
    {
      title: t('claudeCodeConfig.usageColModel'),
      dataIndex: 'model',
      key: 'model',
      render: (model: string, row: { requests: number }) => (
        <Space direction="vertical" size={0}>
          <Text style={{ fontSize: 13, fontWeight: 500 }}>{model}</Text>
          <Text type="secondary" style={{ fontSize: 13 }}>
            {row.requests} {t('claudeCodeConfig.usageRequests')}
          </Text>
        </Space>
      ),
    },
    {
      title: t('claudeCodeConfig.usageTotalTokens'),
      key: 'total',
      width: 150,
      render: (_: unknown, row: { total: number }) => {
        const share = activeAggregation.totalTokens > 0 ? (row.total / activeAggregation.totalTokens) * 100 : 0;
        return (
          <div style={{ minWidth: 100 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13 }}>
              <Text style={{ fontSize: 13 }}>{formatTokenCount(row.total)}</Text>
              <Text type="secondary" style={{ fontSize: 13 }}>{share.toFixed(1)}%</Text>
            </div>
            <div style={{ height: 3, borderRadius: 2, background: palette.panelBorder, marginTop: 4 }}>
              <div style={{ height: 3, borderRadius: 2, background: 'var(--as-chart-blue, #3277b8)', width: `${share}%` }} />
            </div>
          </div>
        );
      },
    },
    {
      title: t('claudeCodeConfig.usageCacheHitRate'),
      key: 'cacheHitRate',
      width: 122,
      render: (_: unknown, row: { input: number; cacheRead: number }) => {
        const cacheable = row.input + row.cacheRead;
        return (
          <Text style={{ fontSize: 13 }}>
            {cacheable > 0 ? `${((row.cacheRead / cacheable) * 100).toFixed(1)}%` : '—'}
          </Text>
        );
      },
    },
    {
      title: t('claudeCodeConfig.usageColCost'),
      key: 'cost',
      width: 106,
      render: (_: unknown, row: { model: string }) => {
        const cost = costs.byModel.get(row.model);
        return <Text style={{ fontSize: 13 }}>{cost === undefined ? '—' : formatCost(cost)}</Text>;
      },
    },
  ];

  const modelData = Object.entries(activeAggregation.byModel)
    .map(([model, data]) => ({
      model,
      ...data,
      total: data.input + data.output + data.cacheRead + data.cacheCreation,
      key: model,
    }))
    .sort((a, b) => b.total - a.total);

  return (
    <div>
      {usageToolbar}
      {budget !== undefined && (
        <GatewayBudget key={budget ? `${budget.period}-${budget.limitUsd}` : 'off'}
          t={t} budget={budget} savingBudget={savingBudget} onSaveBudget={onSaveBudget} />
      )}
      {showProbeOnlyWarning ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('claudeCodeConfig.usageProbeOnlyTitle')}
          description={t('claudeCodeConfig.usageProbeOnlyDesc', { count: clean.length })}
        />
      ) : null}
      {showClaudeRouteWarning ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('claudeCodeConfig.usageClaudeRouteOffTitle')}
          description={t('claudeCodeConfig.usageClaudeRouteOffDesc')}
        />
      ) : null}
      {rangeIsEmpty ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('claudeCodeConfig.usageRangeEmpty')}
          action={(
            <Button size="small" onClick={() => setRangeFilter('all')}>
              {t('claudeCodeConfig.usageViewAll')}
            </Button>
          )}
        />
      ) : null}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
        {visibleApps.length > 1 && (
          <Segmented
            value={appFilter}
            onChange={(value) => {
              setAppFilter(value as UsageAppFilter);
              setProvider(undefined);
              setModel(undefined);
            }}
            options={[
              { label: t('claudeCodeConfig.usageFilterAll'), value: 'all' },
              { label: 'Claude', value: 'claude' },
              { label: 'Codex', value: 'codex' },
            ]}
          />
        )}
        <Select
          allowClear showSearch value={provider}
          aria-label={t('claudeCodeConfig.usageColProvider')}
          placeholder={t('claudeCodeConfig.usageAllProviders')}
          options={providers.map((value) => ({ value, label: value }))}
          onChange={(value) => { setProvider(value); setModel(undefined); }}
          style={{ flex: '1 1 150px', minWidth: 0 }}
        />
        <Select
          allowClear showSearch value={model}
          aria-label={t('claudeCodeConfig.usageColModel')}
          placeholder={t('claudeCodeConfig.usageAllModels')}
          options={models.map((value) => ({ value, label: value }))}
          onChange={setModel}
          style={{ flex: '1 1 190px', minWidth: 0 }}
        />
      </div>
      {!filteredRecords.length ? (
        <div style={{ textAlign: 'center', padding: 20 }}>
          {loading ? <Spin /> : !rangeIsEmpty && !showProbeOnlyWarning && (
            <Text type="secondary">{t(accounting.length
              ? 'claudeCodeConfig.usageNoMatches' : 'claudeCodeConfig.usageNoData')}</Text>
          )}
        </div>
      ) : (
        <>
          <div style={{
            display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 235px), 1fr))',
            padding: '16px 18px', borderRadius: 10, gap: 16, marginBottom: 8,
            background: 'linear-gradient(115deg, #4587ee18, #33b79a12)',
          }}>
            <div>
              <Space>
                <Text strong>{t('claudeCodeConfig.usageKnownCost')}</Text>
                <Tooltip title={t('claudeCodeConfig.usageCostIncludesCache')}>
                  <InfoCircleOutlined tabIndex={0} aria-label={t('claudeCodeConfig.usageCostIncludesCache')} />
                </Tooltip>
              </Space>
              <div style={{ ...metricTone(palette.editorForeground), fontSize: 32, margin: '6px 0' }}>
                {costs.priced ? formatCost(costs.total) : '—'}
              </div>
              <Text type="secondary">
                {t('claudeCodeConfig.usageSources', {
                  reported: costs.reported, estimated: costs.estimated, missing: costs.missing,
                })}
              </Text>
            </div>
            <div>
              <Space wrap>
                <Text strong>{t('claudeCodeConfig.usagePlan')}</Text>
                <InputNumber
                  size="small" min={1} max={100000000} precision={0} value={planned}
                  aria-label={t('claudeCodeConfig.usagePlan')} onChange={setPlanned}
                />
                <Text type="secondary">{t('claudeCodeConfig.usageRequests')}</Text>
              </Space>
              <div aria-live="polite" style={{ marginTop: 7 }}>
                {projection !== null ? (
                  <>
                    <div style={{ ...metricTone(palette.linkForeground), fontSize: 22, marginBottom: 7 }}>
                      {formatCost(projection)}
                    </div>
                    <Text type="secondary">
                      {costs.missing
                        ? t('claudeCodeConfig.usagePlanSample', { priced: costs.priced, total: filteredRecords.length })
                        : t('claudeCodeConfig.usagePlanHint')}
                    </Text>
                  </>
                ) : (
                  <Space wrap>
                    <Text type="secondary">
                      {costs.priced ? t('claudeCodeConfig.usagePlanEnter')
                        : t(needsRates ? 'claudeCodeConfig.usagePlanNeedRates' : 'claudeCodeConfig.usagePlanNeedUsage')}
                    </Text>
                    {!costs.priced && needsRates && (
                      <Button size="small" onClick={onGetPricing}>{t('claudeCodeConfig.usagePricingFix')}</Button>
                    )}
                  </Space>
                )}
              </div>
              {planExcess > 0 && (
                <Text type="warning" style={{ display: 'block' }}>
                  {t('claudeCodeConfig.budgetPlanOver', { amount: formatCost(planExcess) })}
                </Text>
              )}
            </div>
          </div>
          <div className="as-usage-summary">
            <div className="as-usage-ring" style={{
              background: arcs.length ? `conic-gradient(${arcs.join(',')})` : palette.panelBorder,
            }}>
              <div style={{ background: palette.editorBackground }}>
                <strong>{formatTokenCount(totalTokens)}</strong>
                <Text type="secondary">{t('claudeCodeConfig.usageTotalTokens')}</Text>
              </div>
            </div>
            <div className="as-usage-legend">
              {tokenParts.map(part => (
                <React.Fragment key={part.id}>
                  <span><i style={{ background: part.color }} />{part.label}</span>
                  <strong>{formatTokenCount(part.value)}</strong>
                  <Text type="secondary">{(100 * part.value / totalTokens).toFixed(1)}%</Text>
                </React.Fragment>
              ))}
            </div>
            <div className="as-usage-metrics">
              <span>{t('claudeCodeConfig.usageTotalRequests')}</span>
              <strong>{activeAggregation.totalRequests.toLocaleString()}</strong>
              <span>{t('claudeCodeConfig.usageCacheHitRate')}</span>
              <strong>{cacheable ? `${activeAggregation.cacheHitRate.toFixed(1)}%` : '—'}</strong>
              <Tooltip title={t('claudeCodeConfig.usageSuccessRateHint')}>
                <span>{t('claudeCodeConfig.usageSuccessRate')}</span>
              </Tooltip>
              <strong>{successRate !== null ? `${successRate}%` : '—'}</strong>
              {costs.cacheSavings > 0.01 && (
                <>
                  <span>{t('claudeCodeConfig.usageCacheSavings')}</span>
                  <strong>{formatCost(costs.cacheSavings)}</strong>
                </>
              )}
            </div>
          </div>

          <Segmented
            value={detailView}
            onChange={(value) => setDetailView(value as 'overview' | 'requests' | 'providers')}
            options={[
              { label: t('claudeCodeConfig.usageViewOverview'), value: 'overview' },
              { label: t('claudeCodeConfig.usageViewRequests'), value: 'requests' },
              { label: t('claudeCodeConfig.usageViewProviders'), value: 'providers' },
            ]}
            style={{ marginBottom: 12 }}
          />

          {detailView === 'overview' ? (
            <>
              {hasTrend ? (
                <div style={{ marginBottom: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                    <Text strong style={{ fontSize: 13 }}>{t('claudeCodeConfig.usageTrendTitle')}</Text>
                    <Segmented
                      value={trendMetric}
                      onChange={(v) => setTrendMetric(v as UsageTrendMetric)}
                      options={[
                        { label: t('claudeCodeConfig.usageChartRequests'), value: 'requests' },
                        { label: t('claudeCodeConfig.usageChartTokens'), value: 'tokens' },
                        { label: t('claudeCodeConfig.usageChartCost'), value: 'cost' },
                      ]}
                    />
                  </div>
                  {trendMetric === 'cost' && costs.missing > 0 && (
                    <Space wrap style={{ marginBottom: 8 }}>
                      <Text type="secondary">
                        {[
                          costs.noUsage && t('claudeCodeConfig.usageMissingTokens', { count: costs.noUsage }),
                          costs.missingPrice && t('claudeCodeConfig.usageMissingPrice', { count: costs.missingPrice }),
                          costs.missingCachePrice && t('claudeCodeConfig.usageMissingCache', { count: costs.missingCachePrice }),
                        ].filter(Boolean).join(' · ')}
                      </Text>
                      {costs.priced > 0 && needsRates && (
                        <Button size="small" onClick={onGetPricing}>{t('claudeCodeConfig.usagePricingFix')}</Button>
                      )}
                    </Space>
                  )}
                  {(trendMetric !== 'cost' || costByBucket.some(value => value !== null)) && (
                    <GatewayUsageChart
                      title={t('claudeCodeConfig.usageTrendTitle')}
                      labels={labels} series={series} palette={palette}
                      valueFormatter={trendMetric === 'tokens' ? formatTokenCount
                        : trendMetric === 'cost' ? formatChartCost : undefined}
                    />
                  )}
                </div>
              ) : (
                <Text type="secondary" style={{ fontSize: 13, display: 'block', marginBottom: 12 }}>
                  {t('claudeCodeConfig.usageTrendNeedMore')}
                </Text>
              )}

              <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
                {t('claudeCodeConfig.usageByModel')}
              </Text>
              <Table
                size="small"
                pagination={modelData.length > 8 ? { pageSize: 8, size: 'small' } : false}
                scroll={{ x: 510 }}
                dataSource={modelData}
                columns={modelColumns}
                style={{ marginBottom: 14 }}
              />
            </>
          ) : null}

          {detailView === 'requests' && filteredRecords.length > requestRows.length && (
            <Text type="secondary">{t('claudeCodeConfig.usageLatest', { count: requestRows.length })}</Text>
          )}
          {detailView === 'requests' ? (
            <Table
              size="small"
              pagination={requestRows.length > 12 ? { pageSize: 12, size: 'small' } : false}
              dataSource={requestRows}
              scroll={{ x: 980 }}
              columns={[
                {
                  title: t('claudeCodeConfig.usageColTime'),
                  dataIndex: 'ts',
                  width: 150,
                  render: (ts: string) => (
                    <Text style={{ fontSize: 13 }}>{new Date(ts).toLocaleString()}</Text>
                  ),
                },
                {
                  title: t('claudeCodeConfig.usageColProvider'),
                  key: 'provider',
                  width: 120,
                  render: (_: unknown, row: TokenUsageRecord) => (
                    <Text style={{ fontSize: 13 }}>{resolveRecordProvider(row)}</Text>
                  ),
                },
                {
                  title: t('claudeCodeConfig.usageColModel'),
                  dataIndex: 'model',
                  width: 140,
                  render: (id: string) => <Text style={{ fontSize: 13 }}>{id}</Text>,
                },
                {
                  title: t('claudeCodeConfig.usageColInput'),
                  dataIndex: 'inputTokens',
                  width: 80,
                  render: (v: number) => <Text style={{ fontSize: 13 }}>{formatTokenCount(v)}</Text>,
                },
                {
                  title: t('claudeCodeConfig.usageColOutput'),
                  dataIndex: 'outputTokens',
                  width: 80,
                  render: (v: number) => <Text style={{ fontSize: 13 }}>{formatTokenCount(v)}</Text>,
                },
                {
                  title: t('claudeCodeConfig.usageCacheRead'),
                  dataIndex: 'cacheReadTokens',
                  width: 80,
                  render: (v: number) => <Text style={{ fontSize: 13 }}>{v > 0 ? formatTokenCount(v) : '—'}</Text>,
                },
                {
                  title: t('claudeCodeConfig.usageColCost'),
                  key: 'cost',
                  width: 80,
                  render: (_: unknown, row: TokenUsageRecord) => {
                    const cost = requestCost(row, prices);
                    return <Text style={{ fontSize: 13 }}>{cost ? formatCost(cost.amount) : '—'}</Text>;
                  },
                },
                {
                  title: t('claudeCodeConfig.usageColDuration'),
                  dataIndex: 'durationMs',
                  width: 90,
                  render: (ms: number | undefined, row: TokenUsageRecord) => (
                    <Text style={{ fontSize: 13 }}>
                      {typeof ms === 'number' ? `${(ms / 1000).toFixed(1)}s` : '—'}
                      {row.streaming ? ` · SSE` : ''}
                    </Text>
                  ),
                },
                {
                  title: t('claudeCodeConfig.usageColStatus'),
                  dataIndex: 'status',
                  width: 70,
                  render: (status: number | undefined) => (
                    <Text style={{ fontSize: 13 }}>{typeof status === 'number' ? status : '—'}</Text>
                  ),
                },
              ]}
              style={{ marginBottom: 14 }}
            />
          ) : null}

          {detailView === 'providers' ? (
            <Table
              size="small"
              pagination={providerRows.length > 8 ? { pageSize: 8, size: 'small' } : false}
              scroll={{ x: 600 }}
              dataSource={providerRows.map((row) => ({ ...row, key: row.provider }))}
              columns={[
                {
                  title: t('claudeCodeConfig.usageColProvider'),
                  dataIndex: 'provider',
                  render: (provider: string) => <Text style={{ fontSize: 13, fontWeight: 500 }}>{provider}</Text>,
                },
                {
                  title: t('claudeCodeConfig.usageColRequests'),
                  dataIndex: 'requests',
                  width: 80,
                },
                {
                  title: t('claudeCodeConfig.usageSuccessRate'),
                  key: 'successRate',
                  width: 90,
                  render: (_: unknown, row: (typeof providerRows)[number]) => (
                    <Text style={{ fontSize: 13 }}>
                      {row.successes + row.failures > 0 ? `${((row.successes / (row.successes + row.failures)) * 100).toFixed(1)}%` : '—'}
                    </Text>
                  ),
                },
                {
                  title: t('claudeCodeConfig.usageTotalTokens'),
                  key: 'tokens',
                  render: (_: unknown, row: (typeof providerRows)[number]) => (
                    <Text style={{ fontSize: 13 }}>
                      {formatTokenCount(row.input + row.output + row.cacheRead + row.cacheCreation)}
                    </Text>
                  ),
                },
                {
                  title: t('claudeCodeConfig.usageColInput'),
                  dataIndex: 'input',
                  width: 80,
                  render: (v: number) => formatTokenCount(v),
                },
                {
                  title: t('claudeCodeConfig.usageColOutput'),
                  dataIndex: 'output',
                  width: 80,
                  render: (v: number) => formatTokenCount(v),
                },
              ]}
              style={{ marginBottom: 14 }}
            />
          ) : null}

        </>
      )}

      {pricingEditor !== 'closed' && (
        <GatewayPricingEditor
          t={t} models={models} prices={gatewayPrices}
          state={pricingEditor} refreshing={refreshingPricing} onClose={onClosePricing} onSave={onSavePricing}
          onRefresh={onRefreshPricing}
        />
      )}
    </div>
  );
}
