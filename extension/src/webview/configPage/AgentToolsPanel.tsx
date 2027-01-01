import * as React from 'react';
import { Button, Switch } from 'antd';
import { useAgentPreferences } from './agentPreferences';
import type { AiCliGatewayStatus } from './claudeCodeTypes';
import { CheckOutlined, CodeOutlined, DownloadOutlined, ExportOutlined, InfoCircleOutlined, LaptopOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { agents, agentTools, type AgentAction, type AgentStatus, type AgentTool } from '../../aiCli/agentTools';
import { ProviderIcon } from './ProviderIcon';
import type { VSCodeAPI } from './types';

type Row = AgentStatus & { error?: string; updatedDuring?: number };
let request = 0;

export function AgentToolsPanel({ vscode, close, status }: {
  vscode: VSCodeAPI; close: () => void; status: AiCliGatewayStatus;
}) {
  const { enabled, selectClient } = useAgentPreferences();
  const { t } = useTranslation();
  const [rows, setRows] = React.useState<Partial<Record<AgentTool, Row>>>({});
  const [host, setHost] = React.useState('');
  const [trusted, setTrusted] = React.useState<boolean>();
  const [pendingChecks, setPendingChecks] = React.useState<readonly AgentTool[]>(enabled);
  const [starting, setStarting] = React.useState<AgentTool>();
  const activeRequest = React.useRef(0);
  const refresh = React.useCallback((force = false) => {
    activeRequest.current = ++request;
    setPendingChecks(enabled);
    vscode.postMessage({ command: 'gatewayAgentStatus', force, requestId: activeRequest.current });
  }, [vscode, enabled]);

  React.useEffect(() => {
    const receive = ({ data }: MessageEvent) => {
      if (!data) { return; }
      const tool: AgentTool = data.tool;
      if (data.command === 'gatewayAgentStatus') {
        if (data.requestId !== undefined && data.requestId !== activeRequest.current) { return; }
        setHost(data.host);
        setTrusted(data.trusted);
        if (!data.trusted) { setRows({}); return; }
        if (agentTools.includes(tool)) {
          setPendingChecks(prev => prev.filter(item => item !== tool));
          // A version check started before an update can finish after it.
          const check = activeRequest.current;
          setRows(prev => prev[tool]?.updatedDuring === check ? prev : { ...prev, [tool]: data.status });
        }
      } else if (data.command === 'gatewayAgentChanged' && agentTools.includes(tool)) {
        const updatedDuring = activeRequest.current;
        setRows(prev => ({ ...prev, [tool]: { ...data.status, error: data.problem, updatedDuring } }));
      } else if (data.command === 'gatewayAgentStarted' && agentTools.includes(tool)) {
        setStarting(undefined);
        if (data.error === 'missing') { refresh(); }
        else if (data.error) {
          setRows(prev => ({ ...prev, [tool]: { ...prev[tool], error: data.error } }));
        } else { close(); }
      }
    };
    window.addEventListener('message', receive);
    refresh();
    return () => window.removeEventListener('message', receive);
  }, [vscode, refresh, close]);

  const checking = trusted !== false && pendingChecks.length > 0;
  const busy = Boolean(starting) || agentTools.some(tool => rows[tool]?.busy);
  const change = (tool: AgentTool, row: Row, action: AgentAction) => {
    setRows(prev => ({ ...prev, [tool]: { ...row, busy: action, error: undefined } }));
    vscode.postMessage({ command: 'gatewayChangeAgent', tool, action, expected: row.latest });
  };
  return (
    <section className="as-agent-panel as-tools" aria-label={t('agentHub.agents')}>
      <div className="as-agent-toolbar">
        <strong><LaptopOutlined />{t('agentHub.host')}{host && <span>{host}</span>}</strong>
        <Button icon={<ReloadOutlined />} loading={checking} aria-label={t('agentHub.detect')}
          disabled={busy || checking || !enabled.length} onClick={() => refresh(true)}>{t('agentHub.detect')}</Button>
      </div>
      {trusted === false ? <p role="status">{t('agentHub.untrusted')}</p> : (
        <>
          <div className="as-agent-columns" aria-hidden="true">
            {['toolName', 'activeVersion', 'latestVersion', 'actions'].map(key => <span key={key}>{t('agentHub.' + key)}</span>)}
          </div>
          {agentTools.map(tool => {
            const { name, command, brand } = agents[tool];
            const row = rows[tool];
            const disabled = busy || pendingChecks.includes(tool);
            const issue = row?.error || row?.problem;
            const action = row?.action;
            const installed = Boolean(row?.path);
            const version = row?.version || t(installed ? 'agentHub.ready' : 'agentHub.missingShort');
            const guide = t('agentHub.guideFor', { name });
            const active = enabled.includes(tool);
            const routed = tool === 'claude' ? status.routeClaude : tool === 'codex' && status.routeCodex;
            const toggle = t('agentHub.enable', { name });
            return (
              <div className="as-agent-row" key={tool} data-enabled={active}>
                <div className="as-tool-label">
                  <Switch size="small" checked={active} aria-label={toggle} title={toggle}
                    disabled={busy || Boolean(routed)}
                    onChange={enabled => vscode.postMessage({ command: 'gatewaySetAgentEnabled', tool, enabled })} />
                  <strong><ProviderIcon brand={brand} />{name}</strong>
                </div>
                {active && <>
                  <div className="as-agent-versions" aria-busy={pendingChecks.includes(tool)}>
                    <span className="as-agent-state" title={row?.path || command}>
                      {row ? version : t('agentHub.checking')}
                    </span>
                    <span className="as-agent-latest" data-available={Boolean(action)}>
                      {row && !issue && !action && row.version && row.version === row.latest ? (
                        <><CheckOutlined />{t('agentHub.current')}</>
                      ) : row?.latest ? (
                        <><span>{t('agentHub.latestVersion')}</span>{row.latest}</>
                      ) : '—'}
                    </span>
                  </div>
                  <div className="as-agent-actions">
                    {row && action && (
                      <Button size="small" type={installed ? 'text' : 'primary'} disabled={disabled}
                        className="as-tool-install" icon={<DownloadOutlined />}
                        aria-label={t('agentHub.' + action) + ' ' + name}
                        loading={row.busy === action} onClick={() => change(tool, row, action)}>
                        {t('agentHub.' + action)}
                      </Button>
                    )}
                    {installed && (
                      <Button size="small" icon={<CodeOutlined />} disabled={disabled} loading={starting === tool}
                        aria-label={t('agentHub.launch', { name })}
                        onClick={() => { setStarting(tool); vscode.postMessage({ command: 'gatewayLaunchAgent', tool }); }}>
                        {t('agentHub.open')}
                      </Button>
                    )}
                    {row && (!installed || issue) && (
                      <Button type="text" size="small" icon={<ExportOutlined />} title={guide} aria-label={guide}
                        onClick={() => vscode.postMessage({ command: 'gatewayAgentGuide', tool })} />
                    )}
                  </div>
                  {routed && tool !== 'antigravity' && (
                    <button className="as-route-link" type="button" onClick={() => { selectClient(tool); close(); }}>
                      {t('agentHub.stopRoute')}
                    </button>
                  )}
                  {issue && <span className="as-tool-notice" role="status">{t('agentHub.' + issue)}</span>}
                </>}
              </div>
            );
          })}
          <p className="as-tools-note"><InfoCircleOutlined />{t('agentHub.terminalHint')}</p>
        </>
      )}
    </section>
  );
}
