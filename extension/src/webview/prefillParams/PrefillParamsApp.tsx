import { PageHeading } from '../PageHeading';
import * as React from 'react';
import { useSaveShortcut } from '../useSaveShortcut';
import {
  Alert,
  Button,
  ConfigProvider,
  Empty,
  Input,
  Modal,
  Segmented,
  Space,
  Spin,
  Tag,
  Tabs,
  Typography,
  message,
} from 'antd';
import {
  ApiOutlined,
  AppstoreOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  ReadOutlined,
  CodeOutlined,
  CopyOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
  SettingOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  AvailableClasses,
  ClassItem,
  ClassKind,
  ListFilter,
  PrefillParams,
  TestStatus,
  VSCodeAPI,
} from './types';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { useVscodeTheme } from '../theme';
import { SKILL_UI, iconBadgeStyle } from '../skillMarketplace/uiTokens';
import { configExample, describe } from './catalog';
import 'antd/dist/reset.css';
import '../i18n';
import './prefillParams.css';

const { Text, Title } = Typography;
const { TextArea } = Input;

interface PrefillParamsAppProps {
  vscode: VSCodeAPI;
}

function moduleKey(item: Pick<ClassItem, 'kind' | 'type'>): string {
  return `${item.kind}-${item.type}`;
}

function buildInitSnippet(item: ClassItem, params: Record<string, unknown>): string {
  if (item.kind === 'env_module') {
    return JSON.stringify({ module_type: item.type, kwargs: params }, null, 2);
  }
  return JSON.stringify(
    {
      agent_id: params.id ?? 0,
      agent_type: item.type,
      kwargs: { id: 0, ...params },
    },
    null,
    2
  );
}

function parseParamsJson(
  raw: string
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: {} };
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'object' };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: 'json' };
  }
}

function isBackendOfflineError(text: string): boolean {
  return /未连接|not connected|ECONNREFUSED|Failed to fetch|fetch failed|NetworkError|后端服务/i.test(
    text
  );
}

export const PrefillParamsApp: React.FC<PrefillParamsAppProps> = ({ vscode }) => {
  const { t } = useTranslation();
  const { isDark, palette, themeConfig } = useVscodeTheme();
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [backendOffline, setBackendOffline] = React.useState(false);
  const [startingBackend, setStartingBackend] = React.useState(false);
  const [classes, setClasses] = React.useState<ClassItem[]>([]);
  const [selectedKey, setSelectedKey] = React.useState<string | null>(null);
  const [searchText, setSearchText] = React.useState('');
  const [activeTab, setActiveTab] = React.useState<ClassKind>('env_module');
  const [listFilter, setListFilter] = React.useState<ListFilter>('all');
  const [testStatuses, setTestStatuses] = React.useState<Record<string, TestStatus>>({});
  const [testResults, setTestResults] = React.useState<Record<string, string>>({});
  const [editorText, setEditorText] = React.useState('{}');
  const [editorDirty, setEditorDirty] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const detailRef = React.useRef<HTMLElement>(null);
  const [section, setSection] = React.useState('params');

  React.useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const messageData = event.data as Record<string, unknown>;
      const command = messageData.command;

      if (command === 'initialData') {
        try {
          const classesData = messageData.classes as AvailableClasses;
          const prefillParams = messageData.prefillParams as PrefillParams;
          const classItems: ClassItem[] = [];

          Object.entries(classesData.env_modules || {}).forEach(([type, info]) => {
            classItems.push({
              type,
              kind: 'env_module',
              info,
              params: (prefillParams.env_modules?.[type] || {}) as Record<string, unknown>,
            });
          });
          Object.entries(classesData.agents || {}).forEach(([type, info]) => {
            classItems.push({
              type,
              kind: 'agent',
              info,
              params: (prefillParams.agents?.[type] || {}) as Record<string, unknown>,
            });
          });

          setClasses(classItems);
          setLoading(false);
          setError(null);
          setBackendOffline(false);
          setEditorDirty(false);
        } catch (err) {
          console.error(err);
          setError(t('prefillParams.errorMessages.loadFailed'));
          setBackendOffline(false);
          setLoading(false);
          setClasses([]);
          setSelectedKey(null);
        }
        return;
      }

      if (command === 'error') {
        const errText = (messageData.error as string) || t('prefillParams.errorMessages.loadFailed');
        setError(errText);
        setBackendOffline(
          Boolean(messageData.backendOffline) || isBackendOfflineError(errText)
        );
        setLoading(false);
        setClasses([]);
        setSelectedKey(null);
        return;
      }

      if (command === 'startBackendResult') {
        setStartingBackend(false);
        if (messageData.success) {
          message.success(t('prefillParams.backend.started'));
          setLoading(true);
          setError(null);
          vscode.postMessage({ command: 'refresh' });
        } else {
          message.error(
            (messageData.error as string) || t('prefillParams.backend.startFailed')
          );
        }
        return;
      }

      if (command === 'testResult') {
        const key = messageData.moduleKey as string;
        if (!key) {
          return;
        }
        setTestStatuses((prev) => ({
          ...prev,
          [key]: messageData.success ? 'success' : 'error',
        }));
        setTestResults((prev) => ({
          ...prev,
          [key]:
            (messageData.output as string) ||
            (messageData.error as string) ||
            '',
        }));
        return;
      }

      if (command === 'saveResult') {
        setSaving(false);
        if (messageData.success) {
          message.success(t('prefillParams.save.success'));
          setEditorDirty(false);
          const kind = messageData.kind as ClassKind;
          const type = messageData.type as string;
          const params = (messageData.params || {}) as Record<string, unknown>;
          setClasses((prev) =>
            prev.map((item) => {
              if (item.kind !== kind || item.type !== type) {
                return item;
              }
              return {
                ...item,
                params,
                info: {
                  ...item.info,
                  has_prefill: Object.keys(params).length > 0,
                },
              };
            })
          );
        } else {
          message.error((messageData.error as string) || t('prefillParams.save.failed'));
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [t]);

  React.useEffect(() => {
    vscode.postMessage({ command: 'requestData' });
  }, [vscode]);

  const filteredClasses = React.useMemo(() => {
    const lower = searchText.trim().toLowerCase();
    return classes.filter((item) => {
      if (item.kind !== activeTab) {
        return false;
      }
      if (listFilter === 'prefill' && !item.info.has_prefill && Object.keys(item.params).length === 0) {
        return false;
      }
      if (listFilter === 'custom' && !item.info.is_custom) {
        return false;
      }
      if (!lower) {
        return true;
      }
      return (
        describe(item, t).name.toLowerCase().includes(lower) ||
        item.type.toLowerCase().includes(lower) ||
        item.info.class_name.toLowerCase().includes(lower) ||
        (item.info.description || '').toLowerCase().includes(lower)
      );
    });
  }, [classes, activeTab, listFilter, searchText, t]);

  React.useEffect(() => {
    if (editorDirty || saving) { return; }
    if (filteredClasses.length === 0) {
      setSelectedKey(null);
      return;
    }
    if (!selectedKey || !filteredClasses.some((item) => moduleKey(item) === selectedKey)) {
      setSelectedKey(moduleKey(filteredClasses[0]));
    }
  }, [filteredClasses, selectedKey, editorDirty, saving]);

  const selectedClass = React.useMemo(
    () => classes.find((item) => moduleKey(item) === selectedKey) ?? null,
    [classes, selectedKey]
  );

  React.useEffect(() => {
    if (!selectedClass) {
      setEditorText('{}');
      setEditorDirty(false);
      return;
    }
    setEditorText(JSON.stringify(selectedClass.params ?? {}, null, 2));
    setSection('params');
    detailRef.current?.scrollTo(0, 0);
    setEditorDirty(false);
  }, [selectedClass?.kind, selectedClass?.type]);

  const [modal, dialog] = Modal.useModal();
  const discardThen = (action: () => void) => {
    if (saving) { return; }
    if (!editorDirty) { return action(); }
    modal.confirm({
      title: t('prefillParams.unsavedConfirm'),
      okText: t('initConfig.confirm'), cancelText: t('initConfig.cancel'),
      onOk: () => { setEditorDirty(false); action(); },
    });
  };

  const handleRefresh = () => discardThen(() => {
    setLoading(true);
    setError(null);
    setBackendOffline(false);
    setClasses([]);
    setSelectedKey(null);
    vscode.postMessage({ command: 'refresh' });
  });

  const handleStartBackend = () => {
    setStartingBackend(true);
    vscode.postMessage({ command: 'startBackend' });
  };

  const handleOpenConfigPage = () => {
    vscode.postMessage({ command: 'openConfigPage' });
  };

  const handleSelect = (item: ClassItem) => {
    if (moduleKey(item) !== selectedKey) { discardThen(() => setSelectedKey(moduleKey(item))); }
  };

  const handleSave = () => {
    if (!selectedClass) {
      return;
    }
    const parsed = parseParamsJson(editorText);
    if (!parsed.ok) {
      message.error(t('prefillParams.save.invalidJson'));
      return;
    }
    setSaving(true);
    vscode.postMessage({
      command: 'saveClassPrefill',
      kind: selectedClass.kind,
      type: selectedClass.type,
      params: parsed.value,
    });
  };

  useSaveShortcut(editorDirty && !saving && !!selectedClass, handleSave);

  const handleCopySnippet = async () => {
    if (!selectedClass) {
      return;
    }
    const parsed = parseParamsJson(editorText);
    if (!parsed.ok) {
      message.error(t('prefillParams.save.invalidJson'));
      return;
    }
    const snippet = buildInitSnippet(selectedClass, parsed.value);
    try {
      await navigator.clipboard.writeText(snippet);
      message.success(t('prefillParams.copy.success'));
    } catch {
      vscode.postMessage({ command: 'copyText', text: snippet });
      message.success(t('prefillParams.copy.success'));
    }
  };

  const handleTest = () => {
    if (!selectedClass?.info.is_custom) {
      return;
    }
    const key = moduleKey(selectedClass);
    setTestStatuses((prev) => ({ ...prev, [key]: 'testing' }));
    setTestResults((prev) => ({ ...prev, [key]: '' }));
    vscode.postMessage({
      command: 'testCustomModule',
      moduleKey: key,
      moduleType: selectedClass.kind,
      moduleTypeValue: selectedClass.type,
      moduleClassName: selectedClass.info.class_name,
    });
  };

  const handleOpenSource = () => {
    if (!selectedClass?.info.is_custom) {
      return;
    }
    vscode.postMessage({
      command: 'openCustomModuleSource',
      kind: selectedClass.kind,
      className: selectedClass.info.class_name,
    });
  };

  const envCount = classes.filter((c) => c.kind === 'env_module').length;
  const agentCount = classes.filter((c) => c.kind === 'agent').length;
  const doc = selectedClass?.info.init_description;
  const sample = React.useMemo(() => configExample(doc), [doc]);
  const selectedTestKey = selectedClass ? moduleKey(selectedClass) : '';
  const selectedTestStatus = selectedTestKey ? testStatuses[selectedTestKey] || 'idle' : 'idle';
  const selectedTestResult = selectedTestKey ? testResults[selectedTestKey] || '' : '';

  const shell = (children: React.ReactNode) => (
    <ConfigProvider theme={themeConfig}>
      <main className="as-page-content module-page">
        <div className="module-shell">{children}</div>
      </main>
    </ConfigProvider>
  );

  if (loading) {
    return shell(
      <div style={{ textAlign: 'center', padding: '48px 24px' }}>
        <Spin size="large" />
        <div style={{ marginTop: 12 }}>
          <Text type="secondary">{t('prefillParams.loading')}</Text>
        </div>
      </div>
    );
  }

  if (error) {
    return shell(
      <div style={{ paddingBlock: 24 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: SKILL_UI.space.lg }}>
          <span style={iconBadgeStyle(backendOffline ? palette.warningForeground : palette.errorForeground)}>
            <ApiOutlined style={{ fontSize: 18 }} />
          </span>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              {backendOffline
                ? t('prefillParams.backend.offlineTitle')
                : t('prefillParams.error')}
            </Title>
            <Text type="secondary" style={{ fontSize: 13 }}>
              {backendOffline ? t('prefillParams.backend.offlineBody') : error}
            </Text>
          </div>
        </div>
        {!backendOffline ? (
          <Alert type="error" showIcon message={error} style={{ marginBottom: SKILL_UI.space.md }} />
        ) : null}
        <Space wrap>
          {backendOffline ? (
            <>
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={startingBackend}
                onClick={handleStartBackend}
              >
                {t('prefillParams.backend.start')}
              </Button>
              <Button icon={<SettingOutlined />} onClick={handleOpenConfigPage}>
                {t('prefillParams.backend.openConfig')}
              </Button>
            </>
          ) : null}
          <Button icon={<ReloadOutlined />} onClick={handleRefresh} disabled={startingBackend}>
            {t('prefillParams.refresh')}
          </Button>
        </Space>
      </div>
    );
  }

  const selected = selectedClass && describe(selectedClass, t);
  const parsed = parseParamsJson(editorText);
  const previewExample = sample && editorText === '{}' && !editorDirty;
  const resetSearch = () => { setSearchText(''); setListFilter('all'); };
  const edit = (text: string) => {
    setEditorText(text);
    setEditorDirty((text.trim() || '{}') !== JSON.stringify(selectedClass?.params ?? {}, null, 2));
  };

  return (
    <ConfigProvider theme={themeConfig}>
      {dialog}
      <main className="as-page-content module-page">
        <div className="module-shell">
          <header className="module-header">
            <PageHeading title={t('prefillParams.groupTitle')} />
            <Segmented value={activeTab} disabled={saving}
              onChange={value => discardThen(() => {
                resetSearch();
                setActiveTab(value as ClassKind);
                setSelectedKey(null);
              })}
              options={[
                { value: 'env_module', icon: <AppstoreOutlined />, label: t('prefillParams.classInfo.envModule') + '  ' + envCount },
                { value: 'agent', icon: <TeamOutlined />, label: t('prefillParams.classInfo.agent') + '  ' + agentCount },
              ]} />
            <div className="module-tools">
              <Button type="text" icon={<FileTextOutlined />} aria-label={t('prefillParams.openConfigFile')} title=".agentsociety/prefill_params.json"
                onClick={() => vscode.postMessage({ command: 'openPrefillParamsJson' })}>
                {t('prefillParams.openConfigFile')}
              </Button>
              <Button icon={<ReloadOutlined />} aria-label={t('prefillParams.refresh')}
                title={t('prefillParams.refresh')} onClick={handleRefresh} disabled={saving} />
            </div>
          </header>
          <div className="module-workspace">
            <aside className="module-picker">
              <Input prefix={<SearchOutlined />} value={searchText} allowClear
                placeholder={t('prefillParams.searchPlaceholder')} aria-label={t('prefillParams.searchPlaceholder')}
                onChange={e => setSearchText(e.target.value)} onPressEnter={() => filteredClasses[0] && handleSelect(filteredClasses[0])}
                onKeyDown={event => { if (event.key === 'Escape') { resetSearch(); } }} />
              <div className="module-filters">
                {(['all', 'prefill', 'custom'] as const).map(filter => (
                  <button type="button" key={filter} aria-pressed={listFilter === filter} onClick={() => setListFilter(filter)}>
                    {t('prefillParams.filter.' + filter)}
                  </button>
                ))}
              </div>
              <div className="module-options" key={activeTab}>
                {!filteredClasses.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('prefillParams.noClasses')}>
                  {(searchText || listFilter !== 'all') && <Button onClick={resetSearch}>{t('prefillParams.resetSearch')}</Button>}
                </Empty>}
                {filteredClasses.map(item => {
                  const key = moduleKey(item);
                  const entry = describe(item, t);
                  const hasParams = item.info.has_prefill || Object.keys(item.params).length > 0;
                  return (
                    <button type="button" key={key} className="module-option" aria-pressed={selectedKey === key}
                      disabled={saving} title={item.type} onClick={() => handleSelect(item)}>
                      <span className="module-symbol" style={{ color: 'var(--as-' + entry.tone + ')' }}>{entry.icon}</span>
                      <span className="module-name">
                        <strong>{entry.name}</strong>
                        <span>{entry.name === item.type ? entry.summary : item.type}</span>
                      </span>
                      {hasParams && <CheckCircleOutlined className="module-saved" title={t('prefillParams.classInfo.hasPrefill')} />}
                    </button>
                  );
                })}
              </div>
            </aside>
            <section className="module-detail" ref={detailRef}>
              {!selectedClass || !selected ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('prefillParams.selectClass')} />
              ) : (
                <>
                  <div className="module-overview" style={{ '--module-tone': 'var(--as-' + selected.tone + ')' } as React.CSSProperties}>
                    <div className="module-identity">
                      <span className="module-symbol">{selected.icon}</span>
                      <div className="module-name">
                        <h2 title={selected.name}>{selected.name}</h2>
                        <span title={selectedClass.info.class_name}>{selectedClass.info.class_name}</span>
                      </div>
                      <Tag>{t(selectedClass.info.is_custom ? 'prefillParams.classInfo.custom' : 'prefillParams.classInfo.builtin')}</Tag>
                    </div>
                    <p>{selected.summary}</p>
                    {selectedClass.info.is_custom && (
                      <Space wrap>
                        <Button size="small" icon={<FolderOpenOutlined />} onClick={handleOpenSource}>{t('prefillParams.openSource')}</Button>
                        <Button size="small" icon={<PlayCircleOutlined />} loading={selectedTestStatus === 'testing'}
                          onClick={handleTest}>{t('prefillParams.classInfo.test')}</Button>
                      </Space>
                    )}
                  </div>
                  {selectedClass.info.is_custom && (selectedTestStatus === 'success' || selectedTestStatus === 'error') && (
                    <Alert type={selectedTestStatus} showIcon
                      message={t(selectedTestStatus === 'success' ? 'prefillParams.test.success' : 'prefillParams.test.failed')}
                      description={selectedTestResult && <pre>{selectedTestResult}</pre>} />
                  )}
                  <Tabs className="module-tabs" activeKey={section} onChange={setSection} destroyOnHidden
                    items={[
                      {
                        key: 'params', label: t('prefillParams.edit'), icon: <CodeOutlined />,
                        children: (
                          <div className="module-editor">
                            <div className="module-edit-head">
                              <span>{t('prefillParams.editorHint')}</span>
                              {sample && <Button type="link" disabled={saving || !parsed.ok || Object.keys(parsed.value).length > 0}
                                onClick={() => edit(sample)}>{t('prefillParams.example')}</Button>}
                            </div>
                            <TextArea readOnly={saving} aria-label={t('initConfig.parameters')} value={previewExample ? '' : editorText}
                              placeholder={previewExample ? t('prefillParams.examplePlaceholder') + '\n' + sample : undefined}
                              onChange={event => edit(event.target.value)} status={!parsed.ok ? 'error' : undefined}
                              spellCheck={false} autoSize={{ minRows: 8, maxRows: 18 }} />
                            <div className="module-footer">
                              <span role="status" className={!parsed.ok ? 'module-invalid' : undefined}>
                                {!parsed.ok ? t('prefillParams.save.invalidJson') : editorDirty ? t('prefillParams.dirty') : ''}
                              </span>
                              <Button icon={<ClearOutlined />} onClick={() => edit('{}')} disabled={saving || editorText === '{}'}>
                                {t('prefillParams.clear')}
                              </Button>
                              <Button type="primary" icon={<SaveOutlined />} loading={saving} aria-keyshortcuts="Control+S Meta+S"
                                disabled={!editorDirty || !parsed.ok} onClick={handleSave}>{t('prefillParams.save.button')}</Button>
                            </div>
                          </div>
                        ),
                      },
                      {
                        key: 'docs', label: t('prefillParams.docs'), icon: <ReadOutlined />,
                        children: <MarkdownRenderer isDark={isDark}
                          content={selectedClass.info.init_description?.trim() || selectedClass.info.description || selectedClass.info.class_name} />,
                      },
                      {
                        key: 'preview', label: t('prefillParams.preview'), icon: <CopyOutlined />,
                        children: parsed.ok ? (
                          <>
                            <div className="module-edit-head">
                              <code>init_config.json</code>
                              <Button icon={<CopyOutlined />} onClick={handleCopySnippet}>{t('prefillParams.copy.button')}</Button>
                            </div>
                            <pre>{buildInitSnippet(selectedClass, parsed.value)}</pre>
                          </>
                        ) : <Alert type="warning" showIcon message={t('prefillParams.save.invalidJson')} />,
                      },
                    ]} />
                </>
              )}
            </section>
          </div>
        </div>
      </main>
    </ConfigProvider>
  );
};
