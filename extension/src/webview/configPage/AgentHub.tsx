import * as React from 'react';
import { useAgentPreferences } from './agentPreferences';
import { Button, Input, Select } from 'antd';
import {
  CodeOutlined,
  BarChartOutlined,
  ApiOutlined,
  ExportOutlined,
  ReloadOutlined,
  SearchOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { AgentToolsPanel } from './AgentToolsPanel';
import {
  accountSite,
  CODEX_ACCOUNT_ID,
} from '../../aiCli/agentTools';
import {
  inferProviderAuthMode,
  providerHasConfiguredCredentials,
  providerSupportsRole,
} from '../../aiCli/providerAuth';
import { supportsProviderUsageQuery, type ProviderUsageResult } from '../../shared/providerUsage';
import { ProviderUsageCard } from './ProviderUsageCard';
import { ProviderIcon, providerGroups } from './ProviderIcon';
import { groupProviders, needsTranslation, providerIdentity, subscriptionTarget } from '../../aiCli/providerSetup';
import type { AiCliProviderRecord } from './aiCliProviderTypes';
import type { AiCliConfigSectionProps } from './AiCliConfigSection';
import { formatQuotaWithUnit } from '../../shared/providerConfigDisplay';
import './agentHub.css';

type Role = 'claude' | 'codex';

export function providerModel(p: AiCliProviderRecord, role: Role) {
  return (role === 'codex' && p.codexModel) || p.model || (role === 'claude' && p.sonnetModel) || '';
}

export function activationIssue(p: AiCliProviderRecord, role: Role) {
  if (!providerHasConfiguredCredentials(p)) { return 'claudeCodeConfig.providerNeedCredentialsHint'; }
  if (role === 'codex' && inferProviderAuthMode(p) === 'api' && !providerModel(p, role).trim()) {
    return 'providerSetup.modelNeeded';
  }
}

export function quotaPreview(t: AiCliConfigSectionProps['t'], usage?: ProviderUsageResult): string {
  if (!usage?.ok || !usage.plans?.length) {
    return '';
  }
  const plans = usage.plans;
  const percentages = plans.filter((p) => p.remainingPercent !== undefined && p.unit === '%');
  const p = percentages.length
    ? percentages.reduce((a, b) => (a.remainingPercent! < b.remainingPercent! ? a : b))
    : plans[0];
  const usedOnly = !p.remaining || p.remaining === '—';
  const amount = usedOnly ? p.used : p.remaining;
  if (!amount) { return ''; }
  const value = formatQuotaWithUnit(amount, document.documentElement.lang || 'en', p.unit);
  return t(usedOnly ? 'claudeCodeConfig.accountUsage.used' : 'agentHub.left', { value });
}

export function QuickSwitch({ settings, role }: { settings: AiCliConfigSectionProps; role: Role }) {
  const { t, providers, providersLoading, gatewayToggling, onActivateProvider, providerUsage } = settings;
  const active = providers.find((p) => (role === 'claude' ? p.activeClaude : p.activeCodex));
  const { routeClaude, routeCodex } = settings.gatewayStatus;
  const routed = role === 'claude' ? routeClaude : routeCodex;
  const items = providers.filter((p) => providerSupportsRole(p, role));
  if (!items.length) {
    return <strong>{t('claudeCodeConfig.providerNoneActive')}</strong>;
  }
  const options = groupProviders(items).map(({ id, items: rows }) => ({
    label: t(providerGroups[id].title),
    options: rows.map(({ provider: p, brand }) => {
      const detail =
        inferProviderAuthMode(p) === 'subscription'
          ? t('providerSetup.accounts')
          : providerModel(p, role) || p.baseUrl;
      const amount = quotaPreview(t, providerUsage[p.id]);
      const name = p.name || p.baseUrl;
      return {
        value: p.id,
        label: name,
        brand,
        detail: !routed && needsTranslation(p, role) ? detail + ' · ' + t('claudeCodeConfig.proxySwitch') : detail,
        amount,
        search: [name, p.baseUrl, detail, brand, t(providerGroups[id].title)].join(' ').toLowerCase(),
        disabled: Boolean(activationIssue(p, role)),
      };
    }),
  }));
  return (
    <Select<string>
      className="as-quick-switch"
      classNames={{ popup: { root: 'as-switch-menu' } }}
      prefix={active && <ProviderIcon brand={providerIdentity(active).brand} />}
      value={active?.id}
      showSearch={{
        filterOption: (text, option) => Boolean(option?.search?.includes(text.trim().toLowerCase())),
      }}
      placeholder={t('agentHub.choose')}
      aria-label={t('agentHub.switchFor', { client: role === 'codex' ? 'Codex' : 'Claude Code' })}
      disabled={providersLoading || gatewayToggling}
      options={options}
      listHeight={330}
      virtual={items.length > 80}
      optionRender={({ data }) => (
        <div className="as-switch-option">
          <ProviderIcon brand={data.brand} />
          <strong>{data.label}</strong>
          <span>{data.amount}</span>
          {(data.disabled || data.detail !== t('providerSetup.accounts')) && (
            <div>{data.disabled ? t('agentHub.incomplete') : data.detail}</div>
          )}
        </div>
      )}
      onChange={(id) => {
        if (id !== active?.id) {
          onActivateProvider(id, role);
        }
      }}
    />
  );
}

function Accounts({ settings }: { settings: AiCliConfigSectionProps }) {
  const { providers, providerUsage, onQueryProviderUsage, palette, t, vscode, gatewayStatus } = settings;
  const [term, search] = React.useState('');
  const { enabled, clients, selectClient } = useAgentPreferences();
  const showAntigravity = enabled.includes('antigravity') && 'antigravity google gemini agy'.includes(term.trim().toLowerCase());
  const rows = providers.filter(p => clients.some(role => providerSupportsRole(p, role)));
  const account = subscriptionTarget(rows, 'codex').draft;
  if (account && clients.includes('codex')) {
    rows.unshift({ ...account, id: CODEX_ACCOUNT_ID });
  }
  const groups = groupProviders(rows)
    .map(({ id, items }) => ({
      id,
      items: items
        .map(({ provider: p, brand }) => ({
          p,
          brand,
          site: accountSite(p),
          query:
            (p.id !== CODEX_ACCOUNT_ID || Boolean(gatewayStatus.codexOfficialLoginPresent)) &&
            supportsProviderUsageQuery(p.baseUrl, { ...p, authMode: inferProviderAuthMode(p) }) &&
            providerHasConfiguredCredentials(p),
        }))
        .filter(
          ({ p, brand, site, query }) =>
            (site || query) &&
            [p.name, p.baseUrl, brand, site, t(providerGroups[id].title)]
              .join(' ')
              .toLowerCase()
              .includes(term.trim().toLowerCase())
        ),
    }))
    .filter((group) => group.items.length);
  const queryable = groups.flatMap((group) => group.items.filter((item) => item.query));
  const busy = queryable.filter(({ p }) => providerUsage[p.id]?.loading).length;
  return (
    <section className="as-agent-panel" aria-label={t('agentHub.accounts')}>
      <div className="as-hub-line">
        <Input
          prefix={<SearchOutlined />}
          className="as-account-search"
          aria-label={t('providerSetup.search')}
          placeholder={t('providerSetup.search')}
          value={term}
          onChange={(e) => search(e.target.value)}
          allowClear
        />
        <Button
          icon={<ReloadOutlined />}
          loading={busy > 0}
          disabled={!queryable.length}
          onClick={() => queryable.forEach(({ p }) => onQueryProviderUsage(p.id, true))}
        >
          {busy
            ? t('agentHub.pending', { count: busy })
            : t('agentHub.refreshAll', { count: queryable.length })}
        </Button>
      </div>
      <div className="as-account-list">
        {groups.map(({ id, items }) => (
          <React.Fragment key={id}>
            <h3>{React.createElement(providerGroups[id].icon, { 'aria-hidden': true })}{t(providerGroups[id].title)}</h3>
            {items.map(({ p, brand, site, query }) => (
              <section key={p.id}>
                <div className="as-hub-line">
                  <strong>
                    <ProviderIcon brand={brand} />
                    {p.name || p.baseUrl}
                  </strong>
                  <div className="as-account-actions">
                    {query && (
                      <Button type="text" size="small" icon={<ReloadOutlined />} loading={providerUsage[p.id]?.loading}
                        onClick={() => onQueryProviderUsage(p.id, true)}>
                        {t('claudeCodeConfig.providerQueryQuota')}
                      </Button>
                    )}
                    {site && (
                      <Button
                        type="link"
                        size="small"
                        icon={<ExportOutlined />}
                        title={site === 'codex' ? t('agentHub.creditsNote') : undefined}
                        onClick={() => vscode.postMessage({ command: 'gatewayAccountSite', site })}
                      >
                        {t(
                          'agentHub.' +
                            (site === 'codex'
                              ? 'buy'
                              : site === 'claude'
                                ? 'officialUsage'
                                : site === 'deepseek'
                                  ? 'console'
                                  : 'billing')
                        )}
                      </Button>
                    )}
                  </div>
                </div>
                {query && (
                  <ProviderUsageCard
                    usage={providerUsage[p.id]}
                    palette={palette}
                    inline
                  />
                )}
              </section>
            ))}
          </React.Fragment>
        ))}
        {showAntigravity && (
          <section className="as-hub-line">
            <strong><ProviderIcon brand="antigravity" />Antigravity</strong>
            <Button size="small" type="link" onClick={() => { selectClient('antigravity'); settings.selectSection('providers'); }}>
              {t('agentHub.officialUsage')}
            </Button>
          </section>
        )}
        {!groups.length && !showAntigravity && <p>{t('agentHub.noAccounts')}</p>}
      </div>
    </section>
  );
}

const sections = [
  { id: 'providers', icon: ApiOutlined },
  { id: 'accounts', icon: WalletOutlined },
  { id: 'agents', icon: CodeOutlined },
  { id: 'usage', icon: BarChartOutlined },
] as const;

export type AgentSection = (typeof sections)[number]['id'];

export function AgentActions({
  settings,
  section,
  select,
}: {
  settings: AiCliConfigSectionProps;
  section: AgentSection;
  select: (id: AgentSection) => void;
}) {
  const { t } = settings;
  const { enabled } = useAgentPreferences();
  return (
    <nav className="as-hub-nav" aria-label={t('claudeCodeConfig.cliSettingsTitle')}>
      {sections.filter(({ id }) => enabled.length || id === 'agents' || id === 'usage').map(({ id, icon: Icon }) => (
        <button
          key={id}
          type="button"
          aria-label={t(id === 'usage' ? 'claudeCodeConfig.usageDivider' : 'agentHub.' + id)}
          data-guide={id}
          aria-pressed={section === id}
          onClick={() => select(id)}
        >
          <Icon aria-hidden />
          <span className="as-nav-full">{t(id === 'usage' ? 'claudeCodeConfig.usageDivider' : 'agentHub.' + id)}</span>
          <span className="as-nav-short">{t('agentHub.nav.' + id)}</span>
        </button>
      ))}
    </nav>
  );
}

export function AgentPanel({
  settings,
  section,
  close,
}: {
  settings: AiCliConfigSectionProps;
  section: AgentSection;
  close: () => void;
}) {
  if (section === 'accounts') {
    return <Accounts settings={settings} />;
  }
  if (section === 'agents') {
    return <AgentToolsPanel vscode={settings.vscode} status={settings.gatewayStatus} close={close} />;
  }
  return null;
}
