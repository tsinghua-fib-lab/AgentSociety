import * as React from 'react';
import { Button, Empty } from 'antd';
import { useTranslation } from 'react-i18next';
import { PagedList } from '../../components/PagedList';

type Props<T> = {
  items: readonly T[];
  renderItem: (item: T) => React.ReactNode;
  resetKey: string;
  pageSize?: number;
  hint: string;
  viewControl?: React.ReactNode;
  onClear?: () => void;
  emptyText: string;
  emptyAction?: React.ReactNode;
};

export function SkillList<T>({ items, renderItem, resetKey, hint, viewControl, pageSize = 6, onClear, emptyText, emptyAction }: Props<T>) {
  const { t } = useTranslation();
  if (!items.length) {
    return (
      <Empty className="skills-empty" image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={onClear ? t('skillManagement.noSearchResults') : emptyText}>
        {onClear ? <Button onClick={onClear}>{t('skillManagement.clearFilters')}</Button> : emptyAction}
      </Empty>
    );
  }
  return (
    <div className="skills-results">
      <div className="skills-count">
        <span role="status">{t(onClear ? 'skillManagement.matches' : 'skillManagement.agentSkillsCount', { total: items.length, count: items.length })}</span>
        {!onClear && <span className="skills-hint" title={hint}>{hint}</span>}
        {onClear && <Button size="small" type="link" onClick={onClear}>{t('skillManagement.clearFilters')}</Button>}
      </div>
      {viewControl}
      <PagedList items={items} pageSize={pageSize} key={resetKey}>
        {page => <div className="skills-list">{page.map(renderItem)}</div>}
      </PagedList>
    </div>
  );
}
