import { formatQuota, formatQuotaWithUnit } from '../../shared/providerConfigDisplay';
import { Button, Progress, Space, Tag, Tooltip, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { ProviderUsageResult } from '../../shared/providerUsage';
import type { VscodeThemePalette } from '../theme';

const { Text } = Typography;

export function ProviderUsageCard({
  usage,
  palette,
  onRefresh,
  inline = false,
}: {
  usage?: ProviderUsageResult & { loading?: boolean };
  palette: VscodeThemePalette;
  onRefresh?: () => void;
  inline?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const date = (value: string) =>
    new Date(value).toLocaleString(i18n.language, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  const scope = usage?.scope;
  const errorKey = `claudeCodeConfig.providerUsageErrors.${usage?.error}`;
  const errorText = usage?.error
    ? t(errorKey, { defaultValue: t('claudeCodeConfig.providerUsageErrors.query_failed') })
    : '';
  return (
    <section aria-label={t('claudeCodeConfig.accountUsage.title')} className="as-quota-details">
      {(!inline || usage?.available === false) && <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <Space size={6} wrap>
          <Text type="secondary" style={{ fontSize: 14 }}>
            {t(`claudeCodeConfig.accountUsage.${scope ?? 'title'}`)}
          </Text>
          {usage?.available === false ? (
            <Tag color="warning">{t('claudeCodeConfig.accountUsage.unavailable')}</Tag>
          ) : null}
        </Space>
        {!inline && <Button
          size="small"
          type="text"
          icon={<ReloadOutlined aria-hidden="true" />}
          loading={usage?.loading}
          onClick={onRefresh}
          disabled={!onRefresh}
        >
          {t('claudeCodeConfig.providerQueryQuota')}
        </Button>}
      </div>}
      {usage?.plans?.length ? (
        <div className="as-quota-values">
          {usage.plans.map((plan, index) => {
            const usedOnly = plan.remaining === '—' && plan.used !== undefined;
            const low = plan.remainingPercent !== undefined && plan.remainingPercent < 10;
            const color = low ? palette.warningForeground : palette.linkForeground;
            const mins = plan.windowMins;
            const period = mins
              ? mins % 1440 === 0
                ? t('agentHub.days', { count: mins / 1440 })
                : mins % 60 === 0
                  ? t('agentHub.hours', { count: mins / 60 })
                  : t('agentHub.minutes', { count: mins })
              : plan.window
                ? t('agentHub.' + plan.window)
                : '';
            const withUnit = (raw: string) => plan.unit === 'credits'
              ? t('agentHub.credits', { value: formatQuota(raw, i18n.language) })
              : formatQuotaWithUnit(raw, i18n.language, plan.unit);
            return (
              <div key={`${plan.name}-${index}`} className="as-quota-item">
                {plan.name && plan.name !== plan.unit ? (
                  <Text type="secondary" style={{ fontSize: 14 }}>
                    {plan.unit === 'credits'
                      ? t('agentHub.creditTitle')
                      : [plan.name, period].filter(Boolean).join(' · ')}
                  </Text>
                ) : null}
                <div className="as-quota-value">
                  <Text strong style={{ color }}>
                    {usedOnly
                      ? t('claudeCodeConfig.accountUsage.used', { value: withUnit(plan.used!) })
                      : t('agentHub.left', { value: withUnit(plan.remaining) })}
                  </Text>
                </div>
                {plan.remainingPercent !== undefined ? (
                  <Progress
                    percent={plan.remainingPercent}
                    showInfo={false}
                    size="small"
                    strokeColor={color}
                    aria-label={t('claudeCodeConfig.accountUsage.remaining')}
                  />
                ) : null}
                {((!usedOnly && plan.used !== undefined && plan.unit !== '%') ||
                  plan.total !== undefined ||
                  Boolean(plan.details?.length)) && (
                  <Space size={[12, 2]} wrap>
                    {!usedOnly && plan.used !== undefined && plan.unit !== '%' ? (
                      <Text type="secondary" style={{ fontSize: 14 }}>
                        {t('claudeCodeConfig.accountUsage.used', { value: withUnit(plan.used) })}
                      </Text>
                    ) : null}
                    {plan.total !== undefined ? (
                      <Text type="secondary" style={{ fontSize: 14 }}>
                        {t('claudeCodeConfig.accountUsage.total', { value: withUnit(plan.total) })}
                      </Text>
                    ) : null}
                    {plan.details?.map((detail) => (
                      <Text key={detail.label} type="secondary" style={{ fontSize: 14 }}>
                        {t(`claudeCodeConfig.accountUsage.${detail.label}`)}{' '}
                        {detail.label === 'unpriced' ? detail.value : withUnit(detail.value)}
                      </Text>
                    ))}
                  </Space>
                )}
                {plan.resetsAt ? (
                  <Text type="secondary" style={{ display: 'block', fontSize: 14 }}>
                    {t('claudeCodeConfig.accountUsage.resetsAt', { value: date(plan.resetsAt) })}
                  </Text>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : errorText ? null : (
        <Text type="secondary" style={{ fontSize: 14 }}>
          {t(
            usage?.loading
              ? 'claudeCodeConfig.providerQuotaLoading'
              : 'claudeCodeConfig.accountUsage.notQueried'
          )}
        </Text>
      )}
      {errorText ? (
        <Text type="warning" role="status" style={{ display: 'block', marginTop: 6, fontSize: 14 }}>
          {errorText}
        </Text>
      ) : null}
      {usage?.fetchedAt ? (
        <Tooltip title={t('claudeCodeConfig.accountUsage.sourceHint')}>
          <Text type="secondary" style={{ display: 'block', marginTop: 6, fontSize: 13 }}>
            {t(
              usage.ok
                ? 'claudeCodeConfig.accountUsage.updated'
                : 'claudeCodeConfig.accountUsage.lastSuccess',
              { value: date(usage.fetchedAt) }
            )}
          </Text>
        </Tooltip>
      ) : null}
    </section>
  );
}
