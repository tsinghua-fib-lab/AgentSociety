import * as React from 'react';
import { useAgentPreferences } from './agentPreferences';
import { Button, Input, Segmented } from 'antd';
import {
  ArrowLeftOutlined,
  CloseOutlined,
  PlusOutlined,
  RightOutlined,
  SearchOutlined,
  UserOutlined,
} from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { availableChoices, featuredProvider, presetGroup, remoteChoices, setupConnection, type SetupChoice, type SetupClient } from '../../aiCli/providerSetup';
import { ClaudeAccountPanel, useClaudeAccount } from './ClaudeAccountPanel';
import { CodexDeviceLoginPanel, useCodexDeviceLogin } from './CodexDeviceLoginPanel';
import { EMPTY_PROVIDER_DRAFT, NEW_PROVIDER_ID, type AiCliProviderRecord } from './aiCliProviderTypes';
import { ProviderIcon, providerGroups } from './ProviderIcon';
import './providerSetup.css';

type Selection = SetupClient | SetupChoice;
type Props = {
  t: TFunction;
  busy: boolean;
  close: () => void;
  renderEditor: (choice: SetupChoice, draft: AiCliProviderRecord) => React.ReactNode;
};

export function ProviderSetupPanel({ t, busy, close, renderEditor }: Props) {
  const codex = useCodexDeviceLogin();
  const { clients, client, selectClient } = useAgentPreferences();
  const claude = useClaudeAccount();
  const [view, setView] = React.useState<'common' | 'all'>('common');
  const [search, setSearch] = React.useState('');
  const [selection, select] = React.useState<Selection>();
  const heading = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    heading.current?.scrollIntoView({ block: 'start' });
  }, [selection]);
  const term = search.trim().toLowerCase();
  const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(term));
  const presets = availableChoices(id => t('claudeCodeConfig.baseUrlPresets.' + id), clients);
  const catalogItems = [...presets, ...remoteChoices].map(choice => ({
    ...choice,
    group: choice.remote ? 'remote' as const : presetGroup(choice.endpoints[0]),
  }));
  const total = clients.length + catalogItems.length;
  const choices = catalogItems.filter(choice => term
    ? matches(
        choice.name,
        t(providerGroups[choice.group].title),
        ...choice.endpoints.flatMap(p => [p.id, p.url, t('claudeCodeConfig.baseUrlPresets.' + p.id)])
      )
    : view === 'all' || featuredProvider(choice.id));
  const catalog = (group: 'plan' | 'api' | 'remote') => {
    const { icon: Icon, title } = providerGroups[group];
    const entries = choices.filter(choice => choice.group === group);
    if (!entries.length) {
      return null;
    }
    return (
      <section className="as-setup-category">
        <h3>
          <Icon aria-hidden /> {t(title)}
        </h3>
        <div className="as-setup-catalog">
          {entries.map((choice) => (
            <button type="button" key={choice.id} onClick={() => select(choice)}>
              <ProviderIcon brand={choice.id} />
              <span>{choice.name}</span>
              <RightOutlined aria-hidden />
            </button>
          ))}
        </div>
      </section>
    );
  };
  const accounts = clients.filter((role) =>
    matches(role === 'claude' ? 'Claude Code Anthropic' : 'Codex ChatGPT OpenAI', t('providerSetup.accounts'))
  );
  const back = () => select(undefined);
  const finish = (role: SetupClient) => {
    close();
    selectClient(role);
  };
  const title = !selection
    ? t('claudeCodeConfig.providerAdd')
    : typeof selection === 'string'
      ? t('providerSetup.accounts')
      : selection.name || t('providerSetup.custom');
  return (
    <section
      className="as-setup-panel"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy && !selection) {
          if (search) {
            setSearch('');
          } else {
            close();
          }
        }
      }}
    >
      <div className="as-setup-heading" ref={heading}>
        {selection && (
          <Button
            icon={<ArrowLeftOutlined />}
            type="text"
            size="small"
            disabled={busy}
            aria-label={t('providerSetup.back')}
            onClick={back}
          />
        )}
        {selection && (
          <ProviderIcon
            brand={
              typeof selection === 'string' ? (selection === 'claude' ? 'claudecode' : 'codex') : selection.id
            }
          />
        )}
        <strong>{title}</strong>
        {!selection && (
          <Button
            type="link"
            icon={<PlusOutlined />}
            onClick={() => select({ id: 'custom', name: '', endpoints: [] })}
          >
            {t('providerSetup.custom')}
          </Button>
        )}
        <Button
          disabled={busy}
          type="text"
          icon={<CloseOutlined />}
          aria-label={t('claudeCodeConfig.deviceLoginClose')}
          onClick={close}
        />
      </div>
      <div className="as-setup" key={typeof selection === 'string' ? selection : (selection?.id ?? 'list')}>
        {!selection ? (
          <>
            <div className="as-preset-toolbar">
              <Segmented<'common' | 'all'>
                aria-label={t('providerSetup.presets')}
                value={term ? 'all' : view}
                onChange={next => { setView(next); setSearch(''); }}
                options={[
                  { value: 'common', label: t('providerSetup.common') },
                  { value: 'all', label: t('providerSetup.all', { count: total }) },
                ]}
              />
              <Input
                autoFocus
                allowClear
                prefix={<SearchOutlined />}
                placeholder={t('providerSetup.searchAll')}
                aria-label={t('providerSetup.search')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {accounts.length > 0 && (
              <section className="as-setup-category">
                <h3>
                  <UserOutlined aria-hidden /> {t('providerSetup.accounts')}{' '}
                  <small>{t('providerSetup.noKey')}</small>
                </h3>
                <div className="as-setup-pair">
                  {accounts.map((role) => (
                    <button key={role} type="button" onClick={() => select(role)}>
                      <ProviderIcon brand={role === 'claude' ? 'claudecode' : 'codex'} />
                      <span>
                        <b>{role === 'claude' ? 'Claude Code' : 'Codex · ChatGPT'}</b>
                        <small>
                          {role === 'claude'
                            ? t('providerSetup.status_' + claude.status)
                            : t(
                                codex.authenticated ? 'providerSetup.status_signedIn' : 'providerSetup.device'
                              )}
                        </small>
                      </span>
                      <RightOutlined aria-hidden />
                    </button>
                  ))}
                </div>
              </section>
            )}
            {!choices.length && !accounts.length && <p>{t('providerSetup.noMatch')}</p>}
            {catalog('plan')}
            {catalog('api')}
            {catalog('remote')}
          </>
        ) : typeof selection === 'string' ? (
          <>
            <p>{t('providerSetup.loginPolicy')}</p>
            {selection === 'claude' ? (
              <ClaudeAccountPanel t={t} onAction={() => finish('claude')} />
            ) : (
              <CodexDeviceLoginPanel t={t} onAction={() => finish('codex')} />
            )}
            <p>{t('providerSetup.hostNote')}</p>
          </>
        ) : (
          renderEditor(selection, {
            ...EMPTY_PROVIDER_DRAFT,
            ...setupConnection(selection, client),
            codexModel: undefined,
            id: NEW_PROVIDER_ID,
            activeClaude: false,
            activeCodex: false,
          })
        )}
      </div>
    </section>
  );
}
