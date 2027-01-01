import * as React from 'react';
import { Button, Switch, Tag, Tooltip } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined, DownOutlined, PlusOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import { backupOptions, MAX_BACKUPS } from '../../aiCli/providerAuth';
import { providerIdentity, type SetupClient } from '../../aiCli/providerSetup';
import type { AiCliConfigSectionProps } from './AiCliConfigSection';
import { providerModel } from './AgentHub';
import { ProviderIcon } from './ProviderIcon';

export function FailoverControls({ role, settings }: { role: SetupClient; settings: AiCliConfigSectionProps }) {
  const { providers, gatewayStatus, gatewayToggling, providersLoading, onFailoverChange, t } = settings;
  const [open, setOpen] = React.useState(false);
  const { selected, available } = backupOptions(providers, role);
  const ids = selected.map(p => p.id);
  const enabled = Boolean(gatewayStatus.failover?.[role] && ids.length);
  const busy = gatewayToggling || providersLoading;
  const health = gatewayStatus.failoverHealth?.[role];
  const update = (order: string[]) => onFailoverChange(role, { order });
  const move = (index: number, by: number) => {
    const order = ids.slice();
    order.splice(index + by, 0, ...order.splice(index, 1));
    update(order);
  };

  return (
    <div className="as-failover">
      <div className="as-failover-controls">
        <button type="button" className="as-backup-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t('agentHub.backups', { count: ids.length })}
          <DownOutlined aria-hidden rotate={open ? 180 : 0} />
        </button>
        {ids.length > 0 && <>
          <Switch size="small" aria-label={t('claudeCodeConfig.failoverEnable')}
            checked={enabled} disabled={busy} onChange={value => onFailoverChange(role, { enabled: value })} />
          <span>{t('claudeCodeConfig.failoverEnable')}</span>
          <Tooltip title={t('claudeCodeConfig.failoverHint')}>
            <QuestionCircleOutlined tabIndex={0} aria-label={t('claudeCodeConfig.failoverHint')} />
          </Tooltip>
        </>}
        {enabled && providers.map(p => {
          const state = health?.[p.id];
          return state && state !== 'healthy' && (
            <Tag key={p.id} color={state === 'degraded' ? 'gold' : 'red'}>
              {p.name || p.baseUrl} · {t('claudeCodeConfig.failoverHealth.' + state)}
            </Tag>
          );
        })}
      </div>
      {open && <div className="as-backup-list">
        <span className="as-muted">{t(!available.length && !ids.length
          ? 'claudeCodeConfig.failoverNoBackups' : 'claudeCodeConfig.backupOrder', { count: MAX_BACKUPS })}</span>
        {selected.map((p, index) => {
          const name = p.name || p.baseUrl;
          const model = providerModel(p, role);
          return <div key={p.id} className="as-backup-row">
            <span className="as-muted">{index + 1}</span>
            <ProviderIcon brand={providerIdentity(p).brand} />
            <span className="as-backup-name" title={[name, p.baseUrl, model].join(' · ')}>
              <strong>{name}</strong> {model}
            </span>
            {ids.length > 1 && <>
              <Button type="text" size="small" icon={<ArrowUpOutlined />} disabled={busy || !index}
                aria-label={t('claudeCodeConfig.backupUp', { name })} onClick={() => move(index, -1)} />
              <Button type="text" size="small" icon={<ArrowDownOutlined />} disabled={busy || index === ids.length - 1}
                aria-label={t('claudeCodeConfig.backupDown', { name })} onClick={() => move(index, 1)} />
            </>}
            <Button type="text" size="small" icon={<CloseOutlined />} disabled={busy}
              aria-label={t('claudeCodeConfig.backupRemove', { name })} onClick={() => update(ids.filter(id => id !== p.id))} />
          </div>;
        })}
        {ids.length < MAX_BACKUPS && available.length > 0 && <div className="as-backup-options">
          {available.map(p => (
            <Button key={p.id} size="small" disabled={busy} icon={<PlusOutlined />}
              title={[p.baseUrl, providerModel(p, role)].filter(Boolean).join(' · ')}
              onClick={() => update([...ids, p.id])}>{p.name || p.baseUrl}</Button>
          ))}
        </div>}
      </div>}
    </div>
  );
}
