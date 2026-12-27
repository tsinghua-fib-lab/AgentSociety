/**
 * Replay App - Main component for simulation replay
 */

import * as React from 'react';
import { Button, ConfigProvider, Select } from 'antd';
import { DatabaseOutlined, ExclamationCircleOutlined, InboxOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { ExtensionMessage, VSCodeAPI } from './types';
import { ReplayProvider, useReplay } from './store';
import { TimelinePlayer, AgentDetailPanel, AgentMap, AgentRightPanel } from './components';
import { useVscodeTheme } from '../theme';

interface ReplayAppProps {
  vscode: VSCodeAPI;
}

export const ReplayApp: React.FC<ReplayAppProps> = ({ vscode }) => {
  const { themeConfig } = useVscodeTheme();

  return (
    <ConfigProvider theme={themeConfig}>
      <ReplayProvider vscode={vscode}>
        <ReplayAppInner vscode={vscode} />
      </ReplayProvider>
    </ConfigProvider>
  );
};

const ReplayAppInner: React.FC<ReplayAppProps> = ({ vscode }) => {
  const { t } = useTranslation();
  const { state, actions } = useReplay();
  const {
    initialized,
    loading,
    error,
    initData,
    currentStep,
    timeline,
    experimentInfo,
    agentProfiles,
    selectedAgentId,
  } = state;

  const [showEnvironment, setShowEnvironment] = React.useState(() => window.innerWidth >= 760);
  const selectedAgent = agentProfiles.get(selectedAgentId ?? -1);
  const environmentVisible = !selectedAgent && showEnvironment;
  const agentOptions = React.useMemo(() => Array.from(agentProfiles.values(), agent => ({
    label: `${agent.name} · #${agent.id}`,
    value: agent.id,
  })), [agentProfiles]);

  React.useEffect(() => {
    const handleMessage = (event: MessageEvent<ExtensionMessage>) => {
      const message = event.data;

      switch (message.type) {
        case 'init':
          actions.setInitData(message.data);
          actions.setLoading(true);
          vscode.postMessage({ command: 'fetchExperimentInfo' });
          vscode.postMessage({ command: 'fetchTimeline' });
          vscode.postMessage({ command: 'fetchAgentProfiles' });
          vscode.postMessage({ command: 'fetchPanelSchema' });
          break;

        case 'experimentInfo':
          actions.setExperimentInfo(message.data);
          break;

        case 'timeline':
          actions.setTimeline(message.data);
          actions.setInitialized(true);
          actions.setLoading(false);
          break;

        case 'agentProfiles':
          actions.setAgentProfiles(message.data);
          break;

        case 'panelSchema':
          actions.setPanelSchema(message.data);
          break;

        case 'stepBundle':
          actions.setStepBundle(message.data);
          break;

        case 'replayDatasetRows':
          actions.setReplayDatasetRows(message.requestKey ?? 'default', message.data);
          break;

        case 'error':
          actions.setError(message.message);
          actions.setLoading(false);
          break;

        default:
          break;
      }
    };

    window.addEventListener('message', handleMessage);
    vscode.postMessage({ command: 'ready' });
    return () => window.removeEventListener('message', handleMessage);
  }, [vscode, actions]);

  React.useEffect(() => {
    if (!initialized || timeline.length === 0 || currentStep >= timeline.length) {
      return;
    }
    const stepNumber = timeline[currentStep]?.step;
    if (stepNumber === undefined) {
      return;
    }
    vscode.postMessage({ command: 'fetchStepBundle', step: stepNumber });
  }, [currentStep, initialized, timeline, vscode]);

  // While a run is in progress and timeline is still empty, poll for markers.
  React.useEffect(() => {
    if (!initialized || timeline.length > 0) {
      return;
    }
    if (experimentInfo?.run_status !== 'running') {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.hidden) { return; }
      vscode.postMessage({ command: 'fetchExperimentInfo' });
      vscode.postMessage({ command: 'fetchTimeline' });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [initialized, timeline.length, experimentInfo?.run_status, vscode]);

  const refresh = () => {
    actions.pause();
    actions.setError(null);
    actions.setLoading(true);
    vscode.postMessage({ command: 'fetchExperimentInfo' });
    vscode.postMessage({ command: 'fetchTimeline' });
    vscode.postMessage({ command: 'fetchPanelSchema' });
    vscode.postMessage({ command: 'fetchAgentProfiles' });
  };

  if (error) {
    return (
      <div className="loading-container">
        <ExclamationCircleOutlined style={{ fontSize: 32 }} />
        <div style={{ color: 'var(--vscode-errorForeground)' }}>{t('replay.errorTitle')}</div>
        <div role="alert" style={{ fontSize: '14px', maxWidth: '400px', textAlign: 'center' }}>{error}</div>
        <Button onClick={refresh}>{t('replay.retry')}</Button>
      </div>
    );
  }

  if (loading || !initialized) {
    return (
      <div className="loading-container">
        <div className="loading-spinner" />
        <div>{t('replay.loading')}</div>
        {initData && (
          <div style={{ fontSize: '14px', color: 'var(--as-muted-text)' }}>
            {t('replay.loadingExperiment', { id: initData.experimentId })}
          </div>
        )}
      </div>
    );
  }

  if (timeline.length === 0) {
    const info = experimentInfo;
    const status = info?.run_status ?? null;
    const completed = info?.pid_step_count ?? 0;
    let hint = t('replay.noDataHint');
    if (status === 'running') {
      hint = t('replay.noDataRunning', { completed });
    } else if (status === 'completed' || status === 'finished' || status === 'done') {
      hint = t('replay.noDataCompleted');
    } else if ((info?.registered_datasets ?? 0) > 0) {
      hint = t('replay.noDataRegistered', {
        datasets: info?.registered_datasets ?? 0,
        nonempty: info?.nonempty_snapshot_tables ?? 0,
      });
    }
    return (
      <div className="loading-container">
        <InboxOutlined style={{ fontSize: 32 }} />
        <div>{t('replay.noData')}</div>
        <div style={{ fontSize: '14px', color: 'var(--as-muted-text)', maxWidth: '420px', textAlign: 'center' }}>
          {hint}
        </div>
        <Button style={{ marginTop: 12 }} onClick={refresh}>{t('replay.refreshTimeline')}</Button>
      </div>
    );
  }

  return (
    <main className="replay-view">
      <div className="replay-tools">
        <Select<number>
          allowClear
          showSearch={{ optionFilterProp: 'label' }}
          aria-label={t('replay.map.find')}
          placeholder={t('replay.map.find')}
          value={selectedAgent?.id}
          options={agentOptions}
          onChange={id => actions.selectAgent(id ?? null)}
        />
        <Button
          aria-pressed={environmentVisible}
          type={environmentVisible ? 'primary' : 'default'}
          icon={<DatabaseOutlined />}
          onClick={() => {
            actions.selectAgent(null);
            setShowEnvironment(!environmentVisible);
          }}
        >
          {t('replay.map.environment')}
        </Button>
      </div>
      <div className="replay-workspace">
        <div className="replay-scene"><AgentMap /></div>
        {selectedAgent && (
          <aside aria-label={t('replay.left.agentInfo')}><AgentDetailPanel /></aside>
        )}
        {environmentVisible && (
          <aside aria-label={t('replay.rows.environment')}><AgentRightPanel /></aside>
        )}
      </div>
      <TimelinePlayer onRefresh={refresh} />
    </main>
  );
};
