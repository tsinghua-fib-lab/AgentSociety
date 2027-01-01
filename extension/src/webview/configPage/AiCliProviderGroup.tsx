import * as React from 'react';
import { useAgentPreferences } from './agentPreferences';
import { Button, Card, Input, Pagination, Tooltip, Typography } from 'antd';
import {
  RightOutlined,
  CheckOutlined,
  EditOutlined,
  PlusOutlined,
  CloseOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import type { ProviderSectionCommonProps } from './AiCliConfigSection';
import { NEW_PROVIDER_ID, type AiCliProviderRecord } from './aiCliProviderTypes';
import { ProviderSetupPanel } from './ProviderSetupPanel';
import { groupProviders, needsTranslation, type ProviderGroup } from '../../aiCli/providerSetup';
import { ProviderIcon, providerGroups } from './ProviderIcon';
import { ProviderEditor } from './AiCliProviderEditor';
import { inferProviderAuthMode, providerSupportsRole } from '../../aiCli/providerAuth';
import { supportsProviderUsageQuery } from '../../shared/providerUsage';
import { activationIssue, providerModel, quotaPreview } from './AgentHub';

const { Text } = Typography;

export function AiCliProviderGroup({
  t,
  palette,
  providers,
  providersLoading: loading,
  onSaveProvider: onSave,
  gatewayStatus,
  onAddProvider: onAdd,
  onActivateProvider: onActivate,
  onRemoveProvider: onRemove,
  providerUsage,
  onQueryProviderUsage,
  modelsByProvider,
  modelsLoadingByProvider,
  modelsErrorByProvider,
  onFetchProviderModels: onFetchModels,
}: ProviderSectionCommonProps) {
  const { client, selectClient } = useAgentPreferences();
  const [pages, setPages] = React.useState<Partial<Record<ProviderGroup, number>>>({});
  const [collapsed, setCollapsed] = React.useState<Partial<Record<ProviderGroup, boolean>>>({});
  const [query, setQuery] = React.useState('');
  const routed = client === 'codex' ? gatewayStatus.routeCodex : gatewayStatus.routeClaude;
  const groups = React.useMemo(() => groupProviders(providers.filter(p => providerSupportsRole(p, client))),
    [providers, client]);
  const filter = query.trim().toLowerCase();
  const pageSize = 4;
  const [showNew, setShowNew] = React.useState(false);
  const addButton = React.useRef<HTMLButtonElement>(null);
  const closeSetup = () => {
    setShowNew(false);
    window.requestAnimationFrame(() => addButton.current?.focus());
  };
  const [editingIds, setEditingIds] = React.useState<Set<string>>(() => new Set());
  const [newId, setNewId] = React.useState<string>();
  React.useEffect(() => {
    if (!newId) {
      return;
    }
    for (const { id, items } of groups) {
      const index = items.findIndex(({ provider }) => provider.id === newId);
      if (index < 0) {
        continue;
      }
      setQuery('');
      setCollapsed((previous) => ({ ...previous, [id]: false }));
      setPages((previous) => ({ ...previous, [id]: Math.floor(index / pageSize) + 1 }));
      setNewId(undefined);
      break;
    }
  }, [newId, groups]);

  const renderProvider = (p: AiCliProviderRecord, brand: string, visible: boolean) => {
    const editing = editingIds.has(p.id);
    // Keep open editors mounted across searches, pages and collapsed groups.
    if (!visible && !editing) {
      return null;
    }
    const enableProxy = !routed && needsTranslation(p, client);
    const active = client === 'codex' ? p.activeCodex : p.activeClaude;
    const usage = providerUsage[p.id];
    const quota = quotaPreview(t, usage);
    const detail = providerModel(p, client);
    const blocked = activationIssue(p, client);
    const subscription = inferProviderAuthMode(p) === 'subscription';
    const protocol = t(
      !p.apiKind
        ? 'claudeCodeConfig.providerProtocolAuto'
        : p.apiKind === 'openai'
          ? 'claudeCodeConfig.providerProtocolOpenAiDetected'
          : 'claudeCodeConfig.providerProtocolAnthropicDetected'
    );
    const toggleEditing = () => {
      setEditingIds((current) => {
        const next = new Set(current);
        if (next.has(p.id)) {
          next.delete(p.id);
        } else {
          next.add(p.id);
        }
        return next;
      });
    };

    const title = (
      <div className="as-provider-title">
        <Text strong className="as-provider-name" title={p.name || p.baseUrl}>
          {p.name || p.baseUrl || t('claudeCodeConfig.providerUnnamed')}
        </Text>
        {!subscription && <span className="as-protocol">{protocol}</span>}
      </div>
    );
    const editLabel = t(editing ? 'claudeCodeConfig.providerCloseEditor' : 'claudeCodeConfig.providerEdit');
    const editButton = (
      <Button
        type="text"
        size="small"
        className="as-edit-provider"
        icon={editing ? <CloseOutlined /> : <EditOutlined />}
        title={editLabel}
        aria-label={editLabel}
        aria-expanded={editing}
        onClick={toggleEditing}
      />
    );
    if (!editing) {
      return (
        <article
          key={p.id}
          className="as-saved-provider"
          aria-label={p.name || p.baseUrl}
          data-active={active}
        >
          <div className="as-saved-name">
            <ProviderIcon brand={brand} />
            <div className="as-provider-identity">
              {title}
              {!subscription && (
                <div
                  className="as-provider-detail"
                  title={[detail, protocol, p.baseUrl].filter(Boolean).join(' · ')}
                >
                  {detail || p.baseUrl}
                </div>
              )}
            </div>
          </div>
          {active ? (
            <span className="as-in-use"><CheckOutlined aria-hidden />{t('claudeCodeConfig.providerSelected')}</span>
          ) : (
            <Tooltip title={blocked ? t(blocked) : enableProxy && t('claudeCodeConfig.proxySwitch')}>
              <Button type="link" size="small" className="as-use-provider"
                aria-label={t('agentHub.useProvider', { name: p.name || p.baseUrl })}
                disabled={loading || Boolean(blocked)} onClick={() => onActivate(p.id, client)}>
                {t(enableProxy ? 'claudeCodeConfig.useViaProxy' : 'agentHub.use')}
              </Button>
            </Tooltip>
          )}
          {supportsProviderUsageQuery(p.baseUrl, { ...p, authMode: inferProviderAuthMode(p) }) && (
            <Button
              type="text"
              size="small"
              title={quota || t('claudeCodeConfig.providerQueryQuota')}
              className="as-balance-button"
              loading={usage?.loading}
              onClick={() => onQueryProviderUsage(p.id, true)}
            >
              {quota || t(usage?.error ? 'agentHub.retry' : 'claudeCodeConfig.providerQueryQuota')}
            </Button>
          )}
          {editButton}
        </article>
      );
    }
    return (
      <Card
        key={p.id}
        hidden={!visible}
        size="small"
        title={
          <div className="as-saved-name">
            <ProviderIcon brand={brand} />
            {title}
          </div>
        }
        extra={editButton}
        style={{ borderRadius: 6, background: palette.surfaceBackground }}
      >
        <ProviderEditor
          t={t}
          palette={palette}
          provider={p}
          models={modelsByProvider[p.id] ?? []}
          modelsLoading={modelsLoadingByProvider[p.id] ?? false}
          modelsError={modelsErrorByProvider[p.id] ?? null}
          onSave={onSave}
          onRemove={p.activeClaude || p.activeCodex ? undefined : () => onRemove(p.id)}
          providerUsage={providerUsage[p.id]}
          onQueryProviderUsage={() => onQueryProviderUsage(p.id, true)}
          onFetchModels={(baseUrl, apiKey, kind, keyRef) => onFetchModels(p.id, baseUrl, apiKey, kind, keyRef)}
        />
      </Card>
    );
  };

  const filtered = groups.map(({ id, items }) => {
    const matches = items.filter(
      ({ provider: p, brand }) =>
        !filter ||
        [
          p.name,
          p.baseUrl,
          p.model,
          p.codexModel,
          p.sonnetModel,
          p.opusModel,
          p.haikuModel,
          p.fableModel,
          brand,
          t(providerGroups[id].title),
        ]
          .join(' ')
          .toLowerCase()
          .includes(filter)
    );
    return { id, items, matches };
  });
  return (
    <div data-guide="provider" className="as-providers">
      {showNew && (
        <ProviderSetupPanel
          t={t}
          busy={loading}
          close={closeSetup}
          renderEditor={(choice, draft) => (
            <ProviderEditor
              key={choice.id}
              t={t}
              palette={palette}
              provider={draft}
              setup={choice}
              saving={loading}
              models={modelsByProvider[NEW_PROVIDER_ID] ?? []}
              modelsLoading={modelsLoadingByProvider[NEW_PROVIDER_ID] ?? false}
              modelsError={modelsErrorByProvider[NEW_PROVIDER_ID] ?? null}
              onSave={({ id: _id, ...saved }) =>
                onAdd(saved, (id) => {
                  if (saved.activeClaude !== saved.activeCodex) {
                    selectClient(saved.activeCodex ? 'codex' : 'claude');
                  } else if (!providerSupportsRole(saved, client)) { selectClient('claude'); }
                  setNewId(id);
                  closeSetup();
                })
              }
              onFetchModels={(baseUrl, apiKey, kind) => onFetchModels(NEW_PROVIDER_ID, baseUrl, apiKey, kind)}
            />
          )}
        />
      )}
      <div hidden={showNew}>
        <div className="as-provider-heading">
          <Input
            allowClear
            prefix={<SearchOutlined aria-hidden />}
            className="as-filter-providers"
            value={query}
            placeholder={t('agentHub.search')}
            aria-label={t('agentHub.search')}
            onChange={(event) => {
              setQuery(event.target.value);
              setPages({});
            }}
          />
          <Button
            ref={addButton}
            type="primary"
            disabled={loading}
            icon={<PlusOutlined />}
            onClick={() => setShowNew(true)}
          >
            {t('claudeCodeConfig.providerAdd')}
          </Button>
        </div>

        {filter && !filtered.some((group) => group.matches.length) && (
          <p role="status">{t('agentHub.notFound')}</p>
        )}
        <div className="as-provider-list">
          {filtered.map(({ id, items, matches }) => {
            const { icon: Icon, title } = providerGroups[id];
            const open = Boolean(filter) || !collapsed[id];
            const page = Math.min(pages[id] ?? 1, Math.max(1, Math.ceil(matches.length / pageSize)));
            const shown = new Set(matches.slice((page - 1) * pageSize, page * pageSize));
            return (
              <section className="as-provider-group" key={id} data-group={id} hidden={!matches.length}>
                <div className="as-group-row">
                  <button
                    type="button"
                    className="as-group-toggle"
                    aria-expanded={open}
                    disabled={Boolean(filter)}
                    onClick={() => setCollapsed((prev) => ({ ...prev, [id]: open }))}
                  >
                    <RightOutlined aria-hidden rotate={open ? 90 : 0} />
                    <Icon aria-hidden />
                    {t(title)}
                    <span>{matches.length}</span>
                  </button>
                  {open && matches.length > pageSize && (
                    <Pagination
                      className="as-pager"
                      current={page}
                      pageSize={pageSize}
                      total={matches.length}
                      onChange={(value) => setPages((prev) => ({ ...prev, [id]: value }))}
                      size="small"
                      showSizeChanger={false}
                      showLessItems
                    />
                  )}
                </div>
                {items.map((item) => renderProvider(item.provider, item.brand, open && shown.has(item)))}
              </section>
            );
          })}
          {!groups.length && <Text type="secondary">{t('claudeCodeConfig.providerEmpty')}</Text>}
        </div>
      </div>
    </div>
  );
}
