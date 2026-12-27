import * as React from 'react';
import { ArrowRightOutlined } from '@ant-design/icons';
import { Button, Segmented, Skeleton, Typography } from 'antd';
import type { TFunction } from 'i18next';
import type { VscodeThemePalette } from '../theme';
import { GatewayUsageChart } from './GatewayUsageChart';
import type { TokenUsageRecord } from './gatewayUsageTypes';
import {
  buildUsageChartSeries,
  formatTokenCount,
  hasGatewayUsageData,
  resolveGatewayUsageView,
  type UsageTrendMetric,
} from './gatewayUsageView';

const { Text } = Typography;

type Props = {
  t: TFunction;
  palette: VscodeThemePalette;
  onUsage: () => void;
  records: TokenUsageRecord[];
  loading?: boolean;
  title: string;
};

export function GatewayUsageTrendCard({
  t,
  palette,
  onUsage,
  records,
  loading = false,
  title,
}: Props) {
  const [trendMetric, setTrendMetric] = React.useState<UsageTrendMetric>('tokens');
  const viewAggregation = React.useMemo(
    () => resolveGatewayUsageView(records, { range: '7d', app: 'all' }),
    [records]
  );
  const chart = React.useMemo(() => {
    if (!viewAggregation) {
      return { labels: [] as string[], series: [] };
    }
    return buildUsageChartSeries(viewAggregation, trendMetric, t, palette);
  }, [palette, t, trendMetric, viewAggregation]);
  const hasData = hasGatewayUsageData(viewAggregation);
  const hasTrend = chart.labels.length >= 2;

  return (
    <section className="as-usage-trend">
      <div className="as-trend-title">
        <h2>{title}</h2>
        {hasTrend && (
          <Segmented
            value={trendMetric}
            onChange={value => setTrendMetric(value as UsageTrendMetric)}
            options={[
              { label: t('claudeCodeConfig.usageChartRequests'), value: 'requests' },
              { label: t('claudeCodeConfig.usageChartTokens'), value: 'tokens' },
            ]}
          />
        )}
        <Button type="link" onClick={onUsage} icon={<ArrowRightOutlined />} iconPosition="end">
          {t('configPage.dashboard.details')}
        </Button>
      </div>
      {loading && !hasData ? <Skeleton paragraph={{ rows: 3 }} /> : (
        <div className="as-trend-body">
          {viewAggregation && hasData && (
            <dl className="as-trend-values">
              <div><dt>{t('claudeCodeConfig.usageChartRequests')}</dt><dd>{viewAggregation.totalRequests.toLocaleString()}</dd></div>
              <div><dt>{t('claudeCodeConfig.usageColInput')}</dt><dd>{formatTokenCount(viewAggregation.totalInputTokens)}</dd></div>
              <div><dt>{t('claudeCodeConfig.usageColOutput')}</dt><dd>{formatTokenCount(viewAggregation.totalOutputTokens)}</dd></div>
            </dl>
          )}
          {hasTrend ? (
            <GatewayUsageChart
              title={title} labels={chart.labels} series={chart.series} palette={palette} height={162}
              valueFormatter={value => trendMetric === 'requests' ? String(Math.round(value)) : formatTokenCount(value)}
            />
          ) : (
            <Text type="secondary">
              {t(hasData ? 'claudeCodeConfig.usageTrendNeedMore' : 'configPage.dashboard.claudeUsageEmpty')}
            </Text>
          )}
        </div>
      )}
    </section>
  );
}
