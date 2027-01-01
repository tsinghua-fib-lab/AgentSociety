import * as React from 'react';
import { Button, Input, Popconfirm, Tag } from 'antd';
import { CodeOutlined, DeleteOutlined, ExportOutlined, LoginOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { isGeminiProvider } from '../../aiCli/agentTools';
import { GEMINI_BASE_URL } from '../../aiCli/officialEndpoints';
import type { AntigravityAccount } from '../../services/antigravityAccount';
import type { AiCliConfigSectionProps } from './AiCliConfigSection';
import { ProviderUsageCard } from './ProviderUsageCard';
import { ProviderIcon } from './ProviderIcon';

export function AntigravityPanel({ settings, visible }: { settings: AiCliConfigSectionProps; visible: boolean }) {
  const { vscode, t, providers, providersLoading, onAddProvider, onRemoveProvider, palette, selectSection } = settings;
  const [account, setAccount] = React.useState<AntigravityAccount>();
  const [report, setReport] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  const [key, setKey] = React.useState('');
  const run = React.useCallback((action: string, providerId?: string) => {
    setError('');
    if (action !== 'gemini' && action !== 'login') { setReport(''); setLoading(true); }
    vscode.postMessage({ command: 'gatewayAntigravity', action, providerId });
  }, [vscode]);

  React.useEffect(() => {
    if (!visible) { return; }
    const receive = ({ data }: MessageEvent) => {
      if (data?.command === 'gatewayAntigravityAccount') {
        if (data.status) { setAccount(data); setReport(''); }
        if (data.report) { setReport(data.report); }
        setLoading(false);
        setError(data.error ?? '');
      } else if (data?.command === 'gatewayAgentStarted' && data.tool === 'antigravity') {
        setError(data.error ?? '');
      }
    };
    window.addEventListener('message', receive);
    run('status');
    return () => window.removeEventListener('message', receive);
  }, [run, visible]);

  const closeKey = () => { setKey(''); setAdding(false); };
  const addKey = () => {
    if (!key.trim() || providersLoading) { return; }
    onAddProvider({
      baseUrl: GEMINI_BASE_URL, apiKey: key.trim(), name: 'Google Gemini', apiKind: 'openai', authMode: 'api',
      activeClaude: false, activeCodex: false, failoverClaude: 0, failoverCodex: 0,
    }, closeKey);
  };
  const signedIn = account?.status === 'signedIn';
  const missing = account?.status === 'missing';
  const blocked = missing || account?.status === 'untrusted';
  const keys = providers.filter(isGeminiProvider);
  return (
    <section className="as-agy" aria-label="Antigravity">
      <div data-guide="googleAccount" className="as-hub-line">
        <strong>
          <ProviderIcon brand="antigravity" />{t('antigravity.account')}
          <Tag color={signedIn ? 'success' : undefined}>
            {blocked ? t(missing ? 'agentHub.missingShort' : 'agentHub.untrusted')
              : t('providerSetup.status_' + (account?.status ?? 'checking'))}
          </Tag>
        </strong>
        <div className="as-agy-actions">
          {missing && <Button type="primary" size="small" onClick={() => selectSection('agents')}>{t('agentHub.install')}</Button>}
          {!blocked && account && (
            <Button type={signedIn ? 'text' : 'primary'} size="small" icon={<LoginOutlined />} onClick={() => run('login')}>
              {t(signedIn ? 'antigravity.relogin' : 'antigravity.login')}
            </Button>
          )}
          <Button type="text" size="small" icon={<ReloadOutlined />} loading={loading}
            aria-label={t('antigravity.refresh')} title={t('antigravity.refresh')} onClick={() => run('status')} />
          {signedIn && <>
            <Button size="small" type="text" disabled={loading} onClick={() => run('models')}>{t('antigravity.models')}</Button>
            <Button size="small" icon={<CodeOutlined />} onClick={() => vscode.postMessage({ command: 'gatewayLaunchAgent', tool: 'antigravity' })}>
              {t('antigravity.chat')}
            </Button>
          </>}
        </div>
      </div>
      {account?.usage?.ok && <ProviderUsageCard usage={account.usage} palette={palette} inline />}
      {signedIn && !account.usage?.ok && (
        <Button type="link" size="small" onClick={() => run('usage')}>{t('antigravity.terminalUsage')}</Button>
      )}
      {account?.status === 'signedOut' && <p className="as-muted">{t('antigravity.signInHint')}</p>}
      {report && <div className="as-agy-report">
        <Button size="small" type="text" onClick={() => setReport('')}>{t('claudeCodeConfig.deviceLoginClose')}</Button>
        <pre>{report}</pre>
      </div>}
      {error && <p role="status">{t('agentHub.' + error)}</p>}
      {!blocked && <div className="as-agy-keys">
        <div className="as-hub-line">
          <strong><ProviderIcon brand="gemini" />Gemini API</strong>
          {!adding && <Button size="small" type="link" icon={<PlusOutlined />} onClick={() => setAdding(true)}>
            {t('antigravity.addKey')}
          </Button>}
        </div>
        <p className="as-muted">{t('antigravity.apiHint')}</p>
        {adding && <div className="as-hub-line">
          <Input.Password className="as-agy-key" autoFocus autoComplete="off" aria-label="Gemini API Key"
            placeholder="Gemini API Key" value={key} onChange={e => setKey(e.target.value)} onPressEnter={addKey} />
          <Button size="small" onClick={closeKey} disabled={providersLoading}>{t('claudeCodeConfig.deviceLoginClose')}</Button>
          <Button size="small" type="primary" loading={providersLoading} disabled={!key.trim()} onClick={addKey}>{t('providerSetup.saveOnly')}</Button>
        </div>}
        {keys.map((p, index) => (
          <div className="as-hub-line" key={p.id}>
            <span>{p.name || 'Google Gemini'}{keys.length > 1 && ' · ' + (index + 1)}</span>
            <div className="as-agy-actions">
              <Button type="text" size="small" icon={<ExportOutlined />} onClick={() => vscode.postMessage({ command: 'gatewayAccountSite', site: 'gemini' })}>
                {t('agentHub.billing')}
              </Button>
              <Button size="small" icon={<CodeOutlined />} disabled={!p.keyRef && !p.apiKey} onClick={() => run('gemini', p.id)}>
                {t('antigravity.openKey')}
              </Button>
              {!p.activeClaude && !p.activeCodex && !p.failoverClaude && !p.failoverCodex &&
                <Popconfirm title={t('claudeCodeConfig.providerRemoveConfirm')} onConfirm={() => onRemoveProvider(p.id)}>
                  <Button type="text" size="small" aria-label={t('documentEditor.remove')} icon={<DeleteOutlined />} />
                </Popconfirm>}
            </div>
          </div>
        ))}
      </div>}
    </section>
  );
}
