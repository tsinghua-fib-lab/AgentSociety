import * as React from 'react';
import {
  ApiOutlined,
  CloudServerOutlined,
  ClusterOutlined,
  RightOutlined,
  LoadingOutlined,
} from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { VscodeThemePalette } from '../theme';
import type { AiCliGatewayStatus } from './claudeCodeTypes';
import { GatewayUsageTrendCard } from './GatewayUsageTrendCard';
import type { TokenUsageRecord } from './gatewayUsageTypes';
import type { BackendStatus, ValidationState } from './types';

type Props = {
  t: TFunction;
  palette: VscodeThemePalette;
  hasWorkspace: boolean;
  hasLlmKey: boolean;
  llmModel: string;
  defaultValidation: ValidationState;
  backendStatus: BackendStatus;
  autoStartControl: React.ReactNode;
  gatewayStatus: AiCliGatewayStatus;
  gatewayUsageRecords: TokenUsageRecord[];
  showUsageChart: boolean;
  usageLoading?: boolean;
  onUsage: () => void;
  onOpenSimulation: () => void;
  onOpenBackendUrl?: (url: string) => void;
  onStartBackend?: () => void;
  onOpenCli?: () => void;
  backendStarting?: boolean;
};

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) {
    return `${hours}h${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m${seconds}s`;
  }
  return `${seconds}s`;
}

export function ConfigStatusDashboard({
  t,
  palette,
  hasWorkspace,
  hasLlmKey,
  llmModel,
  defaultValidation,
  backendStatus,
  autoStartControl,
  gatewayStatus,
  gatewayUsageRecords,
  showUsageChart,
  usageLoading = false,
  onUsage,
  onOpenSimulation,
  onOpenBackendUrl,
  onStartBackend,
  onOpenCli,
  backendStarting = false,
}: Props) {
  const llmLine = React.useMemo(() => {
    if (!hasWorkspace) {
      return { title: t('configPage.metrics.noWorkspace'), sub: undefined, accent: palette.descriptionForeground };
    }
    if (!hasLlmKey) {
      return { title: t('configPage.readiness.modelMissing'), sub: t('configPage.metrics.llmHintMissing'), accent: palette.descriptionForeground };
    }
    const name = llmModel.trim() || t('configPage.readiness.modelUnset');
    if (defaultValidation.validating) {
      return { title: name, sub: t('configPage.validating'), accent: palette.linkForeground };
    }
    if (defaultValidation.valid === true) {
      return { title: name, sub: t('configPage.readiness.metricModelOk'), accent: palette.successForeground };
    }
    if (defaultValidation.valid === false) {
      return {
        title: name,
        sub: defaultValidation.error ?? t('configPage.advancedValidation.statusErrorShort'),
        accent: palette.errorForeground,
      };
    }
    return { title: name, sub: t('configPage.advancedValidation.statusIdleShort'), accent: palette.warningForeground };
  }, [defaultValidation, hasLlmKey, hasWorkspace, llmModel, palette, t]);

  const gatewayLine = React.useMemo(() => {
    if (!gatewayStatus.enabled) {
      return {
        title: t('configPage.metrics.gatewayDisabled'),
        sub: t('configPage.metrics.gatewayDisabledHint'),
        accent: palette.descriptionForeground,
        icon: <ApiOutlined />,
      };
    }
    if (gatewayStatus.running) {
      const uptime =
        typeof gatewayStatus.stats?.uptimeMs === 'number'
          ? t('configPage.metrics.uptime', { duration: formatDuration(gatewayStatus.stats.uptimeMs) })
          : null;
      const requests =
        typeof gatewayStatus.stats?.totalRequests === 'number'
          ? t('configPage.metrics.requests', { count: gatewayStatus.stats.totalRequests })
          : null;
      return {
        title: t('configPage.readiness.gatewayOn', { port: gatewayStatus.port ?? '' }),
        sub: [uptime, requests].filter(Boolean).join(' · '),
        accent: palette.successForeground,
        icon: <ApiOutlined />,
      };
    }
    return {
      title: t('configPage.metrics.gatewayStopped'),
      sub: gatewayStatus.error ?? t('configPage.metrics.gatewayStoppedHint'),
      accent: palette.warningForeground,
      icon: <ApiOutlined />,
    };
  }, [gatewayStatus, palette, t]);

  return (
    <div className="as-dashboard">
      <section className="as-status-list" aria-label={t('configPage.dashboard.services')}>
        <StatusTile
          label={t('configPage.readiness.metricGateway')}
          title={gatewayLine.title}
          subtitle={gatewayLine.sub}
          accent={gatewayLine.accent}
          icon={gatewayLine.icon}
          onClick={onOpenCli}
        />
        <StatusTile
          action={backendStatus.isRunning ? t('configPage.openBackend') : t('configPage.startBackend')}
          label={t('configPage.overview.backend')}
          title={
            backendStatus.isRunning
              ? t('configPage.overview.backendRunning', { port: backendStatus.port ?? '' })
              : t('configPage.overview.backendStopped')
          }
          subtitle={
            backendStatus.isRunning
              ? backendStatus.url
              : backendStarting ? t('configPage.starting') : backendStatus.error
          }
          accent={backendStatus.isRunning ? palette.successForeground : palette.descriptionForeground}
          icon={backendStarting ? <LoadingOutlined spin /> : <CloudServerOutlined />}
          onClick={
            backendStatus.isRunning && backendStatus.url
              ? () => onOpenBackendUrl?.(backendStatus.url!)
              : !backendStatus.isRunning && onStartBackend && !backendStarting
                ? onStartBackend
                : undefined
          }
        />
        <StatusTile
          label={t('configPage.readiness.metricModel')}
          title={llmLine.title}
          subtitle={llmLine.sub}
          accent={llmLine.accent}
          icon={<ClusterOutlined />}
          onClick={onOpenSimulation}
        />
      </section>
      {autoStartControl}

      {showUsageChart && gatewayStatus.enabled ? (
        <GatewayUsageTrendCard
          t={t}
          palette={palette}
          onUsage={onUsage}
          records={gatewayUsageRecords}
          loading={usageLoading}
          title={t('configPage.dashboard.claudeUsageTitle')}
        />
      ) : null}
    </div>
  );
}

function StatusTile({
  label,
  title,
  subtitle,
  accent,
  icon,
  onClick,
  action,
}: {
  label: string;
  title: string;
  subtitle?: string;
  accent: string;
  icon: React.ReactNode;
  onClick?: () => void;
  action?: string;
}) {
  return (
    <button type="button" className="as-status-row" disabled={!onClick} onClick={onClick}>
      <span className="as-status-label">
        <span className="as-service-icon" aria-hidden>{icon}</span>
        {label}
        {onClick && <span className="as-status-action">{action} <RightOutlined aria-hidden /></span>}
      </span>
      <strong title={title}><span className="as-status-dot" style={{ backgroundColor: accent }} />{title}</strong>
      {subtitle && <span className="as-status-subtitle" title={subtitle}>{subtitle}</span>}
    </button>
  );
}
