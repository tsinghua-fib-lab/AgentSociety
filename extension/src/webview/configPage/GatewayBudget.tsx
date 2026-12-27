import * as React from 'react';
import { Button, InputNumber, Progress, Segmented, Space, Typography } from 'antd';
import { BellOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { isUsageBudget, type BudgetStatus, type UsageBudget } from '../../shared/gatewayBudget';
import { formatCost } from './modelPricing';

export interface GatewayBudgetProps {
  t: TFunction;
  budget?: BudgetStatus | null;
  savingBudget: boolean;
  onSaveBudget: (budget: UsageBudget | null) => void;
}

const { Text } = Typography;

export function GatewayBudget({ t, budget, savingBudget, onSaveBudget }: GatewayBudgetProps) {
  const [editing, setEditing] = React.useState(false);
  const [period, setPeriod] = React.useState<UsageBudget['period']>(budget?.period ?? 'month');
  const [limitUsd, setLimit] = React.useState<number | null>(budget?.limitUsd ?? null);
  const edit = () => {
    setPeriod(budget?.period ?? 'month');
    setLimit(budget?.limitUsd ?? null);
    setEditing(true);
  };
  if (editing) {
    const value = { period, limitUsd };
    const unchanged = budget?.period === period && budget.limitUsd === limitUsd;
    return (
      <div className="as-budget">
        <Space wrap>
          <Segmented<UsageBudget['period']> value={period} onChange={setPeriod} disabled={savingBudget}
            options={[
              { value: 'day', label: t('claudeCodeConfig.budgetDaily') },
              { value: 'month', label: t('claudeCodeConfig.budgetMonthly') },
            ]} />
          <InputNumber prefix="$" aria-label={t('claudeCodeConfig.budgetLimit')} placeholder="USD"
            min={0.01} precision={2} controls={false} value={limitUsd} onChange={setLimit}
            style={{ width: 140 }} disabled={savingBudget} autoFocus />
          <Button type="primary" disabled={unchanged || !isUsageBudget(value)} loading={savingBudget}
            onClick={() => { if (isUsageBudget(value)) { onSaveBudget(value); } }}>
            {t('claudeCodeConfig.budgetSave')}
          </Button>
          <Button disabled={savingBudget} onClick={() => setEditing(false)}>{t('claudeCodeConfig.usageCancel')}</Button>
          {budget && <Button type="text" disabled={savingBudget} onClick={() => onSaveBudget(null)}>
            {t('claudeCodeConfig.budgetOff')}
          </Button>}
        </Space>
        <Text type="secondary">{t('claudeCodeConfig.budgetHelp')}</Text>
      </div>
    );
  }
  if (!budget) {
    return (
      <Space wrap style={{ marginBottom: 14 }}>
        <Button icon={<BellOutlined aria-hidden />} onClick={edit}>{t('claudeCodeConfig.budgetSet')}</Button>
        <Text type="secondary">{t('claudeCodeConfig.budgetHint')}</Text>
      </Space>
    );
  }
  const { spent, limitUsd: limit, missing, historyFull, level } = budget;
  return (
    <div className="as-budget">
      <div className="as-budget-row">
        <Text strong>{t(budget.period === 'day' ? 'claudeCodeConfig.budgetToday' : 'claudeCodeConfig.budgetMonth')}</Text>
        <Text>{formatCost(spent)} / {formatCost(limit)}</Text>
        <Progress percent={Math.min(100, spent / limit * 100)} size="small" showInfo={false}
          status={level === 100 ? 'exception' : 'normal'} strokeColor={level === 80 ? 'var(--ant-color-warning, #c18a32)' : undefined} />
        {level === 100 ? (
          <Text type="danger">{spent > limit
            ? t('claudeCodeConfig.budgetOver', { amount: formatCost(spent - limit) })
            : t('claudeCodeConfig.budgetReached')}</Text>
        ) : !missing && !historyFull && (
          <Text type={level ? 'warning' : undefined}>{t('claudeCodeConfig.budgetLeft', { amount: formatCost(limit - spent) })}</Text>
        )}
        <Button size="small" onClick={edit}>{t('claudeCodeConfig.budgetEdit')}</Button>
      </div>
      <Text type={missing || historyFull ? 'warning' : 'secondary'}>
        {t('claudeCodeConfig.budgetScope')}
        {missing > 0 && ' ' + t('claudeCodeConfig.budgetMissing', { count: missing })}
        {historyFull && ' ' + t('claudeCodeConfig.budgetFull')}
      </Text>
    </div>
  );
}
