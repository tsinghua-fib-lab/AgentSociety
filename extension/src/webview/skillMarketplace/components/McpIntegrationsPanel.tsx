import * as React from 'react';
import {
  Alert, Button, Checkbox, Collapse, Dropdown, Input, Skeleton, Modal, Popconfirm, Select, Space, Switch, Tag, Tooltip, Typography, message,
} from 'antd';
import {
  CloudServerOutlined, EditOutlined, ImportOutlined, LoginOutlined, PlusOutlined, MoreOutlined, SearchOutlined, ReloadOutlined, SyncOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { VSCodeAPI, McpServerRecord, McpProbeResult, McpPresetCatalogItem, McpTransport } from '../types';
import { SkillList } from './SkillList';
import { parseMcpArgs, parseMcpStringMap } from '../../../shared/mcpServerDraft';
import { normalizeMcpHttpEndpoint } from '../../../services/mcpClient';
import { McpRegistryBrowser } from './McpRegistryBrowser';
import { McpImportDialog } from './McpImportDialog';
import type { McpImportSource } from '../../../services/mcpImport';

const { Text } = Typography;

type Props = {
  hint: string;
  vscode: VSCodeAPI;
  servers: McpServerRecord[];
  presets: McpPresetCatalogItem[];
  loading: boolean;
  probeById: Record<string, McpProbeResult | undefined>;
  probingIds: ReadonlySet<string>;
  onRefresh?: () => void;
  onProbeStart?: (id: string) => void;
};

const EMPTY_DRAFT = {
  name: '',
  transport: 'http' as McpTransport,
  url: '',
  command: '',
  args: '[]',
  envText: '{}',
  headersText: '{}',
  bearerTokenEnvVar: '',
  enabledClaude: true,
  enabledCodex: false,
};

export function McpIntegrationsPanel({
  hint,
  vscode,
  servers,
  presets,
  loading,
  probeById,
  probingIds,
  onRefresh,
  onProbeStart,
}: Props) {
  const { t } = useTranslation();
  const [registryOpen, setRegistryOpen] = React.useState(false);
  const [importSource, setImportSource] = React.useState<McpImportSource | null>(null);
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [draft, setDraft] = React.useState(EMPTY_DRAFT);
  const [editing, setEditing] = React.useState<McpServerRecord>();
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState('');
  const saveRequest = React.useRef<string | undefined>(undefined);
  const saveCounter = React.useRef(0);
  const [query, setQuery] = React.useState('');
  const [target, setTarget] = React.useState('all');
  const [authPending, setAuthPending] = React.useState<Record<string, string>>({});
  const [authErrors, setAuthErrors] = React.useState<Record<string, string>>({});
  const authRequests = React.useRef<Record<string, string>>({});
  const authSequence = React.useRef(0);

  React.useEffect(() => {
    const listener = (event: MessageEvent) => {
      const { type, payload } = event.data ?? {};
      if (type !== 'mcpAuthenticationResult' || !payload || authRequests.current[payload.id] !== payload.requestId) { return; }
      delete authRequests.current[payload.id];
      setAuthPending((previous) => { const next = { ...previous }; delete next[payload.id]; return next; });
      if (payload.success) { message.info(t('skillManagement.mcpAuthOpened')); }
      else { setAuthErrors((previous) => ({ ...previous, [payload.id]: t(`skillManagement.mcpAuthErrors.${payload.error}`, { defaultValue: t('skillManagement.mcpAuthErrors.mcp_auth_start_failed') }) })); }
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [t]);

  const authenticate = (row: McpServerRecord, app: 'claude' | 'codex') => {
    const requestId = `mcp-auth-${Date.now()}-${++authSequence.current}`;
    authRequests.current[row.id] = requestId;
    setAuthPending((previous) => ({ ...previous, [row.id]: requestId }));
    setAuthErrors((previous) => { const next = { ...previous }; delete next[row.id]; return next; });
    vscode.postMessage({ type: 'authenticateMcpServer', payload: { id: row.id, app, requestId } });
  };

  React.useEffect(() => {
    const listener = (event: MessageEvent) => {
      const data = event.data;
      if (!saveRequest.current || data?.payload?.requestId !== saveRequest.current) { return; }
      if (data.type === 'mcpServerSaved') { setEditorOpen(false); setSaving(false); saveRequest.current = undefined; }
      if (data.type === 'mcpError') { setSaveError(t(`skillManagement.mcpImport.errors.${data.payload.error}`, { defaultValue: data.payload.error })); setSaving(false); saveRequest.current = undefined; }
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [t]);

  const filtered = servers.filter((row) => {
    const text = [row.name, row.url, row.command, ...(probeById[row.id]?.tools ?? [])].join(' ').toLowerCase();
    return text.includes(query.trim().toLowerCase()) && (target === 'all' ||
      (target === 'claude' && row.enabledClaude) || (target === 'codex' && row.enabledCodex) ||
      (target === 'disabled' && !row.enabledClaude && !row.enabledCodex));
  });
  const clearFilters = () => { setQuery(''); setTarget('all'); };

  const filtering = Boolean(query.trim()) || target !== 'all';

  const openCreate = () => {
    setDraft(EMPTY_DRAFT);
    setEditing(undefined);
    setSaveError('');
    setEditorOpen(true);
  };

  const saveDraft = () => {
    if (!draft.name.trim()) {
      message.warning(t('skillManagement.mcpNameRequired'));
      return;
    }
    if (draft.transport !== 'stdio' && !normalizeMcpHttpEndpoint(draft.url)) {
      message.warning(t('skillManagement.mcpUrlRequired'));
      return;
    }
    if (draft.transport === 'stdio' && !draft.command.trim()) {
      message.warning(t('skillManagement.mcpCommandRequired'));
      return;
    }
    try {
      const args = parseMcpArgs(draft.args);
      const env = parseMcpStringMap(draft.envText);
      const httpHeaders = parseMcpStringMap(draft.headersText);
      const requestId = `mcp-save-${Date.now()}-${++saveCounter.current}`;
      saveRequest.current = requestId;
      setSaving(true); setSaveError('');
      vscode.postMessage({ type: 'saveMcpServer', requestId, payload: {
        ...editing, name: draft.name.trim(), transport: draft.transport,
        url: draft.transport === 'stdio' ? undefined : draft.url.trim(),
        command: draft.transport === 'stdio' ? draft.command.trim() : undefined,
        args: draft.transport === 'stdio' ? args : undefined,
        env: draft.transport === 'stdio' ? env : undefined,
        httpHeaders: draft.transport === 'stdio' ? undefined : httpHeaders,
        bearerTokenEnvVar: draft.transport === 'stdio' ? undefined : draft.bearerTokenEnvVar.trim() || undefined,
        enabledClaude: draft.enabledClaude, enabledCodex: draft.transport === 'sse' ? false : draft.enabledCodex,
      } });
      onRefresh?.();
    } catch { setSaveError(t('skillManagement.mcpJsonInvalid')); }

  };

  const renderStatus = (row: McpServerRecord) => {
    if (row.transport === 'sse') {
      return <Tag>{t('skillManagement.mcpSseClaudeOnly')}</Tag>;
    }
    if (row.transport !== 'http') { return null; }
    const probe = probeById[row.id];
    if (probingIds.has(row.id)) {
      return <Tag color="processing">{t('skillManagement.mcpProbing')}</Tag>;
    }
    if (!probe) {
      return <Tag>{t('skillManagement.mcpNotProbed')}</Tag>;
    }
    if (probe.authRequired) {
      return <Tooltip title={t('skillManagement.mcpProbeAuthHint')}><Tag color="warning">{t('skillManagement.mcpAuthRequired')}</Tag></Tooltip>;
    }
    return probe.ok ? (
      <Tag color="success">{t('skillManagement.mcpTools', { count: probe.tools.length })}</Tag>
    ) : (
      <Tooltip title={t(`skillManagement.mcpErrors.${probe.error}`, { defaultValue: probe.error || t('skillManagement.mcpProbeFailed') })}><Tag color="error">{t('skillManagement.mcpProbeFailed')}{probe.status ? ` · HTTP ${probe.status}` : ''}</Tag></Tooltip>
    );
  };

  const renderServerCard = (row: McpServerRecord) => (
    <article className="skill-server" key={row.id}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <Text strong title={row.name} style={{ fontSize: 15, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.name}</Text>
          {row.builtin === 'literature' ? (
            <Text type="secondary" style={{ display: 'block', fontSize: 13, lineHeight: 1.45, marginTop: 4 }}>
              {t('skillManagement.mcpBuiltinLiteratureDesc')}
            </Text>
          ) : null}
        </div>
        <Space size={4} wrap>
          <Tag>{row.transport}</Tag>
          {row.builtin === 'literature' ? <Tag color="blue">{t('skillManagement.mcpBuiltinLiterature')}</Tag> : null}
          {row.builtin !== 'literature' && renderStatus(row)}
        </Space>
      </div>

      {row.transport === 'stdio' ? <Text type="secondary" style={{ display: 'block', fontSize: 13, overflowWrap: 'anywhere', marginBottom: 8 }}>{row.command}</Text> : row.url ? (
        <Text type="secondary" style={{ display: 'block', fontSize: 13, overflowWrap: 'anywhere', marginBottom: 8 }}>{(() => { try { const url = new URL(row.url!); return url.origin + url.pathname; } catch { return ''; } })()}</Text>
      ) : null}
      <div className="skill-server-controls">
        {row.builtin === 'literature' ? (
          <Button size="small" onClick={() => vscode.postMessage({ type: 'openLiteratureLibrary' })}>
            {t('configPage.literature.library')}
          </Button>
        ) : <div className="skill-clients">
          <span>Claude Code</span>
          <Switch
            aria-label={`${row.name} · Claude Code`}
            size="small"
            checked={row.enabledClaude}
            disabled={loading}
            onChange={(checked) => {
              onRefresh?.();
              vscode.postMessage({
                type: 'toggleMcpServerApp',
                payload: { id: row.id, app: 'claude', enabled: checked },
              });
            }}
          />
          <span>Codex</span>
          <Switch
            aria-label={`${row.name} · Codex`}
            size="small"
            checked={row.enabledCodex}
            disabled={loading || row.transport === 'sse'}
            onChange={(checked) => {
              onRefresh?.();
              vscode.postMessage({
                type: 'toggleMcpServerApp',
                payload: { id: row.id, app: 'codex', enabled: checked },
              });
            }}
          />
        </div>}
        <Space size={6} wrap>
          {row.transport === 'http' && row.builtin !== 'literature' ? (
            <Tooltip title={t('skillManagement.mcpProbeHint')}><Button
              size="small"
              icon={<ThunderboltOutlined />}
              loading={probingIds.has(row.id)}
              onClick={() => {
                onProbeStart?.(row.id);
                vscode.postMessage({ type: 'probeMcpServer', payload: { id: row.id } });
              }}
            >
              {t('skillManagement.mcpProbe')}
            </Button></Tooltip>
          ) : null}
          {row.transport === 'http' && !row.builtin ? <Tooltip title={t('skillManagement.mcpAuthHint')}>
            <Dropdown menu={{ items: [
              { key: 'claude', label: t('skillManagement.mcpAuthClaude'), disabled: !row.enabledClaude, onClick: () => authenticate(row, 'claude') },
              { key: 'codex', label: t('skillManagement.mcpAuthCodex'), disabled: !row.enabledCodex, onClick: () => authenticate(row, 'codex') },
            ] }} trigger={['click']}>
              <Button size="small" icon={<LoginOutlined />} loading={Boolean(authPending[row.id])} disabled={loading || Boolean(authPending[row.id]) || (!row.enabledClaude && !row.enabledCodex)}>{t('skillManagement.mcpAuthenticate')}</Button>
            </Dropdown>
          </Tooltip> : null}
          {row.builtin === 'literature' ? (
            <Button
              size="small"
              type="primary"
              onClick={() => vscode.postMessage({ type: 'openLiteratureMcpConfig' })}
            >
              {t('skillManagement.mcpEditInConfig')}
            </Button>
          ) : (
            <Space size={6} wrap>
              <Button size="small" icon={<EditOutlined />} disabled={loading} onClick={() => {
                setEditing(row); setSaveError('');
                setDraft({ ...EMPTY_DRAFT, ...row, name: row.name, url: row.url ?? '', command: row.command ?? '',
                  args: JSON.stringify(row.args ?? [], null, 2), envText: JSON.stringify(row.env ?? {}, null, 2),
                  headersText: JSON.stringify(row.httpHeaders ?? {}, null, 2), bearerTokenEnvVar: row.bearerTokenEnvVar ?? '',
                });
                setEditorOpen(true);
              }}>{t('skillManagement.mcpEdit')}</Button>
              <Popconfirm title={t('skillManagement.mcpRemoveConfirm', { name: row.name })} okText={t('skillManagement.mcpRemove')} cancelText={t('skillManagement.cancel')}
                onConfirm={() => { onRefresh?.(); vscode.postMessage({ type: 'removeMcpServer', payload: { id: row.id } }); }}>
                <Button size="small" danger disabled={loading}>{t('skillManagement.mcpRemove')}</Button>
              </Popconfirm>
            </Space>
          )}
        </Space>
      </div>
      {authErrors[row.id] ? <Alert type="error" showIcon title={authErrors[row.id]} style={{ marginTop: 10 }} closable onClose={() => setAuthErrors((previous) => { const next = { ...previous }; delete next[row.id]; return next; })} /> : null}
      {probeById[row.id]?.ok ? <Collapse size="small" style={{ marginTop: 10 }} items={[{
        key: 'tools', label: t('skillManagement.mcpTools', { count: probeById[row.id]!.tools.length }),
        children: <Space wrap>{probeById[row.id]!.tools.map((name) => <Tag key={name} style={{ maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{name}</Tag>)}</Space>,
      }]} /> : null}
    </article>
  );

  return (
    <div>
      <div className="skills-toolbar">
        <div className="skills-search">
          <Input allowClear prefix={<SearchOutlined />} aria-label={t('skillManagement.mcpSearch')}
            placeholder={t('skillManagement.mcpSearch')} value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) { clearFilters(); }
            }} />
          <Select aria-label={t('skillManagement.mcpTarget')} value={target} onChange={setTarget}
            options={['all', 'claude', 'codex', 'disabled'].map(value => ({ value, label: t(`skillManagement.mcpFilter_${value}`) }))} />
        </div>
        <div className="skills-actions">
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>{t('skillManagement.mcpAdd')}</Button>
          <Button icon={<CloudServerOutlined />} onClick={() => setRegistryOpen(true)}>{t('skillManagement.registry.browse')}</Button>
          <Dropdown trigger={['click']} menu={{ items: [
            { type: 'group', label: t('skillManagement.mcpImport.title'),
              children: (['claude', 'codex', 'file', 'paste'] as const).map(source => ({
                key: source, icon: <ImportOutlined />, label: t(`skillManagement.mcpImport.source_${source}`),
                onClick: () => setImportSource(source),
              })) },
            { type: 'divider' },
            { key: 'sync', icon: <SyncOutlined />, label: t('skillManagement.mcpSync'), disabled: loading,
              onClick: () => { onRefresh?.(); vscode.postMessage({ type: 'syncMcpServers' }); } },
          ] }}>
            <Button icon={<MoreOutlined />} aria-label={t('skillManagement.moreActions')} />
          </Dropdown>
          <Tooltip title={t('skillManagement.refresh')}>
            <Button icon={<ReloadOutlined />} aria-label={t('skillManagement.refresh')} loading={loading}
              onClick={() => { onRefresh?.(); vscode.postMessage({ type: 'listMcpServers' }); }} />
          </Tooltip>
        </div>
      </div>
      {loading && !servers.length ? <Skeleton active /> : (
        <SkillList hint={hint} items={filtered} renderItem={renderServerCard} pageSize={4}
          resetKey={JSON.stringify([query, target])} onClear={filtering ? clearFilters : undefined}
          emptyText={t('skillManagement.mcpEmpty')} />
      )}
      {!filtering && !loading && (
        <div className="skill-server-suggestions">
          {presets.length > 0 && (
            <div>
              <Text type="secondary">{t('skillManagement.mcpRecommended')}</Text>
              {presets.map(preset => (
                <Tooltip key={preset.presetId} title={t(preset.descriptionKey)}>
                  <Button icon={<PlusOutlined />} onClick={() => {
                    onRefresh?.();
                    vscode.postMessage({ type: 'addMcpPreset', payload: { presetId: preset.presetId } });
                  }}>{preset.name}</Button>
                </Tooltip>
              ))}
            </div>
          )}
          {!servers.some(row => row.builtin === 'literature') && (
            <div>
              <Text type="secondary">{t('skillManagement.mcpBuiltinEmpty')}</Text>
              <Button onClick={() => vscode.postMessage({ type: 'openLiteratureLibrary' })}>
                {t('configPage.literature.library')}
              </Button>
              <Button type="link" onClick={() => vscode.postMessage({ type: 'openLiteratureMcpConfig' })}>
                {t('skillManagement.mcpEditInConfig')}
              </Button>
            </div>
          )}
        </div>
      )}

      <McpRegistryBrowser open={registryOpen} vscode={vscode} onCancel={() => setRegistryOpen(false)} onSelect={(record) => {
        setRegistryOpen(false); setEditing(undefined); setSaveError('');
        setDraft({ ...EMPTY_DRAFT, ...record, url: record.url ?? '', command: record.command ?? '', args: JSON.stringify(record.args ?? [], null, 2),
          envText: JSON.stringify(record.env ?? {}, null, 2), headersText: JSON.stringify(record.httpHeaders ?? {}, null, 2), bearerTokenEnvVar: record.bearerTokenEnvVar ?? '',
        });
        setEditorOpen(true);
      }} />
      <McpImportDialog source={importSource} vscode={vscode} onClose={() => setImportSource(null)} />
      <Modal
        title={t(editing ? 'skillManagement.mcpEdit' : 'skillManagement.mcpAdd')}
        open={editorOpen}
        onCancel={() => { if (!saving) { setEditorOpen(false); } }}
        onOk={saveDraft}
        okText={t('skillManagement.mcpSave')}
        cancelText={t('skillManagement.cancel')}
        confirmLoading={saving}
        cancelButtonProps={{ disabled: saving }}
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          {saveError ? <Alert type="error" showIcon title={saveError} /> : null}
          <div>
            <Text style={{ fontSize: 13 }}>{t('skillManagement.mcpName')}</Text>
            <Input aria-label={t('skillManagement.mcpName')} value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
          </div>
          <div>
            <Text style={{ fontSize: 13 }}>{t('skillManagement.mcpTransport')}</Text>
            <Select
              aria-label={t('skillManagement.mcpTransport')}
              style={{ width: '100%' }}
              value={draft.transport}
              onChange={(v) => setDraft((d) => ({ ...d, transport: v, enabledCodex: v === 'sse' ? false : d.enabledCodex }))}
              options={[
                { value: 'http', label: 'HTTP' },
                { value: 'stdio', label: 'stdio' },
                { value: 'sse', label: 'SSE (Claude Code)' },
              ]}
            />
          </div>
          {draft.transport !== 'stdio' ? (
            <div>
              <Text style={{ fontSize: 13 }}>URL</Text>
              <Input
                aria-label="URL" value={draft.url}
                placeholder={t('skillManagement.mcpUrlPlaceholder')}
                onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))}
              />
            </div>
          ) : (
            <>
              <div>
                <Text style={{ fontSize: 13 }}>{t('skillManagement.mcpCommand')}</Text>
                <Input
                  aria-label={t('skillManagement.mcpCommand')}
                  value={draft.command}
                  placeholder={t('skillManagement.mcpCommandPlaceholder')}
                  onChange={(e) => setDraft((d) => ({ ...d, command: e.target.value }))}
                />
              </div>
              <div>
                <Text style={{ fontSize: 13 }}>{t('skillManagement.mcpArgs')}</Text>
                <Input.TextArea
                  aria-label={t('skillManagement.mcpArgs')} autoSize={{ minRows: 2, maxRows: 6 }} value={draft.args}
                  placeholder={t('skillManagement.mcpArgsPlaceholder')}
                  onChange={(e) => setDraft((d) => ({ ...d, args: e.target.value }))}
                />
              </div>
            </>
          )}
          <Collapse size="small" items={[{ key: 'advanced', label: t('skillManagement.mcpAdvanced'), children: <Space direction="vertical" size={8} style={{ width: '100%' }}>
            {draft.transport === 'stdio' ? <><Text>{t('skillManagement.mcpEnv')}</Text><Input.TextArea aria-label={t('skillManagement.mcpEnv')} value={draft.envText} onChange={(event) => setDraft((d) => ({ ...d, envText: event.target.value }))} autoSize={{ minRows: 2, maxRows: 8 }} /></>
              : <><Text>{t('skillManagement.mcpHeaders')}</Text><Input.TextArea aria-label={t('skillManagement.mcpHeaders')} value={draft.headersText} onChange={(event) => setDraft((d) => ({ ...d, headersText: event.target.value }))} autoSize={{ minRows: 2, maxRows: 8 }} />
                <Text>{t('skillManagement.mcpBearerEnv')}</Text><Input aria-label={t('skillManagement.mcpBearerEnv')} value={draft.bearerTokenEnvVar} onChange={(event) => setDraft((d) => ({ ...d, bearerTokenEnvVar: event.target.value }))} /></>}
          </Space> }]} />
          <Space>
            <Checkbox
              checked={draft.enabledClaude}
              onChange={(e) => setDraft((d) => ({ ...d, enabledClaude: e.target.checked }))}
            >
              Claude Code
            </Checkbox>
            <Checkbox
              checked={draft.enabledCodex}
              disabled={draft.transport === 'sse'}
              onChange={(e) => setDraft((d) => ({ ...d, enabledCodex: e.target.checked }))}
            >
              Codex
            </Checkbox>
          </Space>
        </Space>
      </Modal>
    </div>
  );
}
