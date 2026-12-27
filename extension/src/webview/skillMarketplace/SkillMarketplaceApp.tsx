import { skillPresentation, templatePresentation } from './components/skillPresentation';
import { SkillList } from './components/SkillList';
import { buildClaudeCatalog, matchesClaudeEntry, type CatalogEntry } from './skillCatalog';
import { PageHeading } from '../PageHeading';
import * as React from 'react';
import {
  ConfigProvider, Layout, Input, Button, Typography, Tag, Space, Spin, Skeleton,
  message, Modal, Tooltip, Tabs, Switch, Collapse, Alert, Dropdown, Segmented, Select,
} from 'antd';
import {
  SearchOutlined, DownloadOutlined, DeleteOutlined, FolderOpenOutlined, UnorderedListOutlined, ScanOutlined,
  ReloadOutlined, AppstoreOutlined, BookOutlined,
  ToolOutlined, RobotOutlined, ThunderboltOutlined, ShopOutlined,
  SyncOutlined, ImportOutlined, InboxOutlined, CloudSyncOutlined, SettingOutlined,
  QuestionCircleOutlined, ApiOutlined, MoreOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  VSCodeAPI, MarketplaceSkill, AgentSkill, ClaudeCodeSkill, BuiltinSkill, BundledPlugin,
  AgentSkillDetailPayload,
  MarketplaceLoadError, MarketplaceChannelsPayload, SkillSourceConfig,
  McpServerRecord, McpProbeResult, McpPresetCatalogItem,
} from './types';
import {
  isBuiltinAgentSkill,
  resolveAgentSkillSourceKind,
} from '../../agentSkillSource';
import { useVscodeTheme } from '../theme';
import 'antd/dist/reset.css';
import {
  McpIntegrationsPanel,
  AgentSkillCard,
  SkillEntryCard,
  SkillMarkdownPreview,
  versionTag,
  SourcesConfigPanel,
} from './components';
import { mcpConnectionKey } from '../../services/mcpClient';
import { SKILL_UI } from './uiTokens';

const { Content } = Layout;
const { Title, Text } = Typography;


interface SkillManagementAppProps { vscode: VSCodeAPI; }
type SkillTab = 'agent' | 'claudeCode' | 'marketplace' | 'integrations';
type MarketplaceTarget = 'agent' | 'claudeCode';

export const SkillMarketplaceApp: React.FC<SkillManagementAppProps> = ({ vscode }) => {
  const { t, i18n } = useTranslation();
  const { palette, themeConfig, isDark } = useVscodeTheme();
  const [view, setView] = React.useState(() => (vscode.getState() as { skillView?: string } | undefined)?.skillView === 'list' ? 'list' : 'gallery');
  const [activeTab, setActiveTab] = React.useState<SkillTab>('agent');
  const [marketplaceTarget, setMarketplaceTarget] = React.useState<MarketplaceTarget>('agent');
  const [agentSkills, setAgentSkills] = React.useState<AgentSkill[]>([]);
  const [agentSkillsLoading, setAgentSkillsLoading] = React.useState(true);
  const [agentLoadError, setAgentLoadError] = React.useState<string | null>(null);
  const [claudeCodeSkills, setClaudeCodeSkills] = React.useState<ClaudeCodeSkill[]>([]);
  const [claudeCodeSkillsLoading, setClaudeCodeSkillsLoading] = React.useState(true);
  const [builtinSkills, setBuiltinSkills] = React.useState<BuiltinSkill[]>([]);
  const [builtinSkillsLoading, setBuiltinSkillsLoading] = React.useState(false);
  const [bundledPlugins, setBundledPlugins] = React.useState<BundledPlugin[]>([]);
  const [bundledPluginsLoading, setBundledPluginsLoading] = React.useState(false);
  const [agentMarketplaceSkills, setAgentMarketplaceSkills] = React.useState<MarketplaceSkill[]>([]);
  const [claudeMarketplaceSkills, setClaudeMarketplaceSkills] = React.useState<MarketplaceSkill[]>([]);
  const [marketStatus, setMarketStatus] = React.useState('all');
  const [marketState, setMarketState] = React.useState<Record<MarketplaceTarget, 'idle' | 'loading' | 'ready'>>({
    agent: 'idle', claudeCode: 'idle',
  });
  const marketplaceLoading = marketState[marketplaceTarget] !== 'ready';
  const [defaults, setDefaults] = React.useState<Record<MarketplaceTarget, SkillSourceConfig[]>>({ agent: [], claudeCode: [] });
  const [agentMarketplaceLoadErrors, setAgentMarketplaceLoadErrors] = React.useState<MarketplaceLoadError[]>([]);
  const [claudeMarketplaceLoadErrors, setClaudeMarketplaceLoadErrors] = React.useState<MarketplaceLoadError[]>([]);
  const [scope, setScope] = React.useState('all');
  const [searchInput, setSearchInput] = React.useState('');
  const searchQuery = React.useDeferredValue(searchInput.trim().toLowerCase());
  const [installingSkills, setInstallingSkills] = React.useState<Set<string>>(new Set());
  const [agentSkillDetails, setAgentSkillDetails] = React.useState<Record<string, AgentSkillDetailPayload>>({});
  const [agentDetailLoading, setAgentDetailLoading] = React.useState<Record<string, boolean>>({});
  const [localMdByPath, setLocalMdByPath] = React.useState<Record<string, string | null>>({});
  const [localMdLoading, setLocalMdLoading] = React.useState<Record<string, boolean>>({});
  const [vsixSyncLoading, setVsixSyncLoading] = React.useState<Set<string>>(new Set());
  // 市场源配置状态
  const [agentSkillSources, setAgentSkillSources] = React.useState<SkillSourceConfig[]>([]);
  const [claudeSkillSources, setClaudeSkillSources] = React.useState<SkillSourceConfig[]>([]);
  const [skillSourcesLoading, setSkillSourcesLoading] = React.useState(false);
  const [updateDiffModal, setUpdateDiffModal] = React.useState<{
    open: boolean;
    skill?: MarketplaceSkill;
    diff?: {
      skillId: string;
      skillName: string;
      localVersion: string;
      remoteVersion: string;
      filesAdded: string[];
      filesDeleted: string[];
      filesModified: string[];
      fileDiffs: Array<{
        path: string;
        status: 'added' | 'deleted' | 'modified';
        hunks: Array<{
          oldStart: number;
          oldLines: number;
          newStart: number;
          newLines: number;
          lines: string[];
        }>;
      }>;
    };
  }>({ open: false });
  const [updateDiffLoadingById, setUpdateDiffLoadingById] = React.useState<Record<string, boolean>>({});
  const pendingUpdateSkillRef = React.useRef<Record<string, MarketplaceSkill>>({});
  // 帮助弹窗状态
  const [helpModalOpen, setHelpModalOpen] = React.useState(false);
  // 高级设置弹窗状态
  const [sourcesModalTarget, setSourcesModalTarget] = React.useState<'agent' | 'claudeCode' | null>(null);
  // GitHub Token 状态
  const [githubToken, setGithubToken] = React.useState('');
  const [mcpServers, setMcpServers] = React.useState<McpServerRecord[]>([]);
  const [mcpPresets, setMcpPresets] = React.useState<McpPresetCatalogItem[]>([]);
  const [mcpLoading, setMcpLoading] = React.useState(false);
  const [mcpProbeById, setMcpProbeById] = React.useState<Record<string, McpProbeResult | undefined>>({});
  const [mcpProbingIds, setMcpProbingIds] = React.useState<Set<string>>(() => new Set());
  const mcpConnections = React.useRef(new Map<string, string>());

  React.useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || !msg.type) { return; }
      switch (msg.type) {
        case 'agentSkillsFailed':
          setAgentLoadError(msg.payload || t('skillManagement.runtimeUnavailable'));
          setAgentSkillsLoading(false);
          break;
        case 'agentSkillsLoaded':
          setAgentLoadError(null);
          setAgentSkillDetails({});
          setAgentSkills(msg.payload || []);
          setAgentSkillsLoading(false);
          break;
        case 'agentSkillImported':
          message.success(t('skillManagement.importSuccess'));
          vscode.postMessage({ type: 'listAgentSkills' });
          break;
        case 'claudeCodeSkillImported':
          message.success(t('skillManagement.importClaudeSuccess'));
          break;
        case 'claudeCodeSkillsLoaded':
          setClaudeCodeSkills(msg.payload || []);
          setLocalMdByPath({});
          setClaudeCodeSkillsLoading(false);
          setVsixSyncLoading(new Set());
          break;
        case 'claudeCodeSkillDeleted':
          message.success(t('skillManagement.deleteSuccess'));
          break;
        case 'builtinSkillsLoaded':
          setBuiltinSkills(msg.payload || []);
          setBuiltinSkillsLoading(false);
          break;
        case 'bundledPluginsLoaded':
          setBundledPlugins(msg.payload || []);
          setBundledPluginsLoading(false);
          break;
        case 'agentSkillDetailLoaded': {
          const p = msg.payload as AgentSkillDetailPayload;
          const key = p.skill_id || p.path;
          setAgentDetailLoading((l) => {
            const n = { ...l };
            delete n[key];
            return n;
          });
          setAgentSkillDetails((d) => ({ ...d, [key]: p }));
          break;
        }
        case 'localSkillMarkdownLoaded': {
          const p = msg.payload as { path: string; content: string };
          setLocalMdLoading((l) => {
            const n = { ...l };
            delete n[p.path];
            return n;
          });
          setLocalMdByPath((d) => ({ ...d, [p.path]: p.content }));
          break;
        }
        case 'skillDetailError': {
          const p = msg.payload as { key: string; error: string };
          const { key } = p;
          if (key.startsWith('agent:')) {
            const name = key.slice('agent:'.length);
            setAgentDetailLoading((l) => {
              const n = { ...l };
              delete n[name];
              return n;
            });
          } else if (key.startsWith('path:')) {
            const dirPath = key.slice('path:'.length);
            setLocalMdLoading((l) => {
              const n = { ...l };
              delete n[dirPath];
              return n;
            });
          }
          message.error(p.error || t('skillManagement.detailLoadFailed'));
          break;
        }
        case 'marketplaceSkillsLoaded': {
          const p = msg.payload as MarketplaceChannelsPayload;
          if (p.agent) {
            setAgentMarketplaceSkills(p.agent.skills);
            setAgentMarketplaceLoadErrors(p.agent.errors ?? []);
            setMarketState(prev => ({ ...prev, agent: 'ready' }));
          }
          if (p.claude) {
            setClaudeMarketplaceSkills(p.claude.skills);
            setClaudeMarketplaceLoadErrors(p.claude.errors ?? []);
            setMarketState(prev => ({ ...prev, claudeCode: 'ready' }));
          }
          break;
        }
        case 'installProgress':
          if (msg.payload?.status === 'downloading' || msg.payload?.status === 'installing') {
            setInstallingSkills(prev => new Set(prev).add(msg.payload.skillId));
          }
          break;
        case 'installComplete':
          setInstallingSkills(prev => { const next = new Set(prev); next.delete(msg.payload.skillId); return next; });
          message.success(t('skillManagement.installSuccess', { name: msg.payload.name }));
          if (msg.payload.skillType === 'agent') {
            vscode.postMessage({ type: 'listAgentSkills' });
          } else {
            vscode.postMessage({ type: 'listClaudeCodeSkills' });
          }
          break;
        case 'installFailed':
          setInstallingSkills(prev => { const next = new Set(prev); next.delete(msg.payload.skillId); return next; });
          message.error(t('skillManagement.installFailed', { error: msg.payload.error }));
          break;
        case 'error':
          message.error(msg.payload || t('skillManagement.error'));
          setClaudeCodeSkillsLoading(false);
          setBuiltinSkillsLoading(false);
          setBundledPluginsLoading(false);
          setVsixSyncLoading(new Set());
          break;
        case 'skillSourcesLoaded': {
          const payload = msg.payload as {
            target: 'agent' | 'claudeCode';
            sources: SkillSourceConfig[];
          };
          setDefaults(prev => ({ ...prev, [payload.target]: msg.payload.defaults ?? [] }));
          if (payload.target === 'agent') {
            setAgentSkillSources(payload.sources);
          } else {
            setClaudeSkillSources(payload.sources);
          }
          setSkillSourcesLoading(false);
          break;
        }
        case 'skillSourcesSaved': {
          const payload = msg.payload as {
            target: 'agent' | 'claudeCode';
            sources: SkillSourceConfig[];
          };
          if (payload.target === 'agent') {
            setAgentSkillSources(payload.sources);
          } else {
            setClaudeSkillSources(payload.sources);
          }
          setSkillSourcesLoading(false);
          setMarketState(prev => ({ ...prev, [payload.target]: 'idle' }));
          if (payload.target === 'agent') {
            setAgentMarketplaceSkills([]);
            setAgentMarketplaceLoadErrors([]);
          } else {
            setClaudeMarketplaceSkills([]);
            setClaudeMarketplaceLoadErrors([]);
          }
          message.success(t('skillManagement.sourcesSaved'));
          break;
        }
        case 'skillSourcesError': {
          const payload = msg.payload as { target: string; error: string };
          setSkillSourcesLoading(false);
          message.error(payload.error || t('skillManagement.sourcesSaveFailed'));
          break;
        }
        case 'githubTokenLoaded': {
          const payload = msg.payload as { token: string };
          setGithubToken(payload.token || '');
          break;
        }
        case 'githubTokenSaved': {
          message.success(t('skillManagement.tokenSaved'));
          break;
        }
        case 'skillUpdateDiffLoaded': {
          const p = msg.payload as any;
          const skillId = String(p?.skillId || '');
          if (skillId) {
            setUpdateDiffLoadingById((m) => {
              const n = { ...m };
              delete n[skillId];
              return n;
            });
          }
          // 用 ref 记录的 skill，避免 effect 闭包拿到旧 state
          const skill = pendingUpdateSkillRef.current[skillId];
          setUpdateDiffModal({ open: true, skill, diff: p });
          break;
        }
        case 'skillUpdateDiffError': {
          const p = msg.payload as { error: string; skillId?: string };
          const skillId = String(p?.skillId || '');
          if (skillId) {
            setUpdateDiffLoadingById((m) => {
              const n = { ...m };
              delete n[skillId];
              return n;
            });
          }
          message.error(p?.error || t('skillManagement.detailLoadFailed'));
          break;
        }
        case 'mcpServersLoaded': {
          const payload = msg.payload as { servers?: McpServerRecord[]; presets?: McpPresetCatalogItem[] } | McpServerRecord[];
          const servers = Array.isArray(payload) ? payload : payload?.servers ?? [];
          const next = new Map(servers.map((server) => [server.id, mcpConnectionKey(server)]));
          const previous = mcpConnections.current;
          setMcpProbeById((results) => Object.fromEntries(Object.entries(results).filter(([id]) => previous.get(id) === next.get(id) && next.has(id))));
          mcpConnections.current = next;
          setMcpServers(servers);
          if (!Array.isArray(payload)) { setMcpPresets(payload?.presets ?? []); }
          setMcpLoading(false);
          setMcpProbingIds((ids) => new Set([...ids].filter((id) => next.has(id))));
          break;
        }
        case 'mcpProbeResult': {
          const p = msg.payload as { id?: string; result?: McpProbeResult };
          if (p?.id && p.result) {
            setMcpProbeById((prev) => ({ ...prev, [p.id as string]: p.result }));
            setMcpProbingIds((ids) => { const next = new Set(ids); next.delete(p.id!); return next; });
          }
          break;
        }
        case 'mcpError':
          setMcpLoading(false);
          message.error(msg.payload?.error || t('skillManagement.mcpError'));
          break;
      }
    };
    window.addEventListener('message', handleMessage);
    vscode.postMessage({ type: 'listAgentSkills' });
    vscode.postMessage({ type: 'listClaudeCodeSkills' });
    vscode.postMessage({ type: 'listBuiltinSkills' });
    vscode.postMessage({ type: 'listBundledPlugins' });
    vscode.postMessage({ type: 'listMcpServers' });
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const handleImportAgentSkill = () => vscode.postMessage({ type: 'importAgentSkill' });
  const handleImportClaudeCodeSkill = () => vscode.postMessage({ type: 'importClaudeCodeSkill' });
  const handleScanAgentSkills = () => vscode.postMessage({ type: 'scanAgentSkills' });
  const handleRefreshAgentList = () => {
    setAgentSkillsLoading(true);
    vscode.postMessage({ type: 'listAgentSkills' });
  };
  const handleRefreshClaudeList = () => {
    setClaudeCodeSkillsLoading(true);
    setBuiltinSkillsLoading(true);
    setBundledPluginsLoading(true);
    vscode.postMessage({ type: 'listClaudeCodeSkills' });
    vscode.postMessage({ type: 'listBuiltinSkills' });
    vscode.postMessage({ type: 'listBundledPlugins' });
  };
  const handleUpdateExtensionSkills = () => vscode.postMessage({ type: 'updateExtensionSkills' });
  const handleSnapshotSkill = (name?: string) =>
    vscode.postMessage({ type: 'invokeSnapshotSkillCommand', payload: { skillName: name } });
  const handleRestoreSkillSnapshot = (name?: string) =>
    vscode.postMessage({ type: 'invokeRestoreSkillSnapshotCommand', payload: { skillName: name } });

  const handleSyncOneBundledClaudeSkill = (name: string) => {
    setVsixSyncLoading((prev) => new Set(prev).add(name));
    vscode.postMessage({ type: 'syncOneClaudeSkillFromVsix', payload: { name } });
  };

  const handleOpenAgentSkillDoc = (skill: AgentSkill) => {
    vscode.postMessage({
      type: 'openAgentSkillDoc',
      payload: {
        skillName: skill.name,
        skillPath: skill.path,
        isBuiltin: isBuiltinAgentSkill(skill),
        skillId: skill.skill_id,
      },
    });
  };
  const handleOpenLocalSkillMarkdown = (skillDir: string) => {
    vscode.postMessage({ type: 'openLocalSkillMarkdown', payload: { skillDir } });
  };

  const handleSetClaudeSkillActive = (name: string, origin: 'workspace' | 'global', active: boolean) => {
    vscode.postMessage({ type: 'setClaudeSkillActive', payload: { name, origin, active } });
  };

  const handlePurgeClaudeCodeSkill = (name: string, origin: 'workspace' | 'global') => {
    Modal.confirm({
      title: t('skillManagement.purgeClaudeConfirmTitle'),
      content: t('skillManagement.purgeClaudeConfirmContent', {
        name: `${name} · ${t(`skillManagement.claudeOrigin.${origin}`)}`,
      }),
      okType: 'danger',
      okText: t('skillManagement.purgeClaudeSkill'),
      cancelText: t('skillManagement.cancel'),
      onOk: () => vscode.postMessage({ type: 'purgeClaudeCodeSkill', payload: { name, origin } }),
    });
  };

  // 市场源配置操作
  const handleGetSkillSources = (target: 'agent' | 'claudeCode') => {
    setSkillSourcesLoading(true);
    vscode.postMessage({ type: 'getSkillSources', payload: target });
  };

  const handleSaveSkillSources = (target: 'agent' | 'claudeCode', sources: SkillSourceConfig[]) => {
    setSkillSourcesLoading(true);
    vscode.postMessage({ type: 'saveSkillSources', payload: { target, sources } });
  };

  const handleGetGithubToken = () => {
    vscode.postMessage({ type: 'getGithubToken' });
  };

  const handleSaveGithubToken = (token: string) => {
    vscode.postMessage({ type: 'saveGithubToken', payload: { token } });
  };

  const handlePreviewUpdateDiff = (skill: MarketplaceSkill) => {
    pendingUpdateSkillRef.current[skill.id] = skill;
    setUpdateDiffLoadingById((m) => ({ ...m, [skill.id]: true }));
    vscode.postMessage({ type: 'getSkillUpdateDiff', payload: { skill } });
  };

  const handleConfirmUpdate = (skill: MarketplaceSkill) => {
    vscode.postMessage({ type: 'confirmSkillUpdate', payload: { skill } });
    setUpdateDiffModal({ open: false });
  };

  // Marketplace
  const isInstalling = (id: string) => installingSkills.has(id);
  const handleInstallAgentFromMarket = (skill: MarketplaceSkill) => {
    if (isInstalling(skill.id)) { return; }
    setInstallingSkills(prev => new Set(prev).add(skill.id));
    vscode.postMessage({ type: 'installAgentSkill', payload: { skill } });
  };
  const handleInstallClaudeFromMarket = (skill: MarketplaceSkill) => {
    if (isInstalling(skill.id)) { return; }
    setInstallingSkills(prev => new Set(prev).add(skill.id));
    vscode.postMessage({ type: 'installClaudeCodeSkill', payload: { skill } });
  };
  const handleOpenFolder = (path: string) => vscode.postMessage({ type: 'openSkillFolder', payload: { path } });
  // Only fetch the visible installation target, once the source picker is closed.
  React.useEffect(() => {
    if (activeTab !== 'marketplace' || sourcesModalTarget || marketState[marketplaceTarget] !== 'idle') { return; }
    setMarketState(prev => ({ ...prev, [marketplaceTarget]: 'loading' }));
    vscode.postMessage({ type: 'refreshMarketplace', payload: marketplaceTarget });
  }, [activeTab, marketplaceTarget, sourcesModalTarget, marketState, vscode]);

  const handleRefreshMarketplace = () => setMarketState(prev => ({ ...prev, [marketplaceTarget]: 'idle' }));

  const formatMpError = (e: MarketplaceLoadError): string => {
    switch (e.code) {
      case 'RATE_LIMIT':
        return t('skillManagement.marketplaceErr.rateLimit');
      case 'NETWORK':
        return t('skillManagement.marketplaceErr.network');
      case 'GITHUB_SOURCE_FAILED':
        return t('skillManagement.marketplaceErr.sourceFailed', { source: e.source });
      default:
        return '';
    }
  };

  const ensureAgentDetail = (skill: AgentSkill) => {
    const key = skill.skill_id || skill.path;
    if (agentSkillDetails[key] || agentDetailLoading[key]) {
      return;
    }
    setAgentDetailLoading((l) => ({ ...l, [key]: true }));
    vscode.postMessage({ type: 'fetchAgentSkillDetail', payload: skill });
  };

  const ensureLocalSkillMd = (skillDir: string) => {
    if (localMdByPath[skillDir] !== undefined || localMdLoading[skillDir]) {
      return;
    }
    setLocalMdLoading((l) => ({ ...l, [skillDir]: true }));
    vscode.postMessage({ type: 'fetchLocalSkillMarkdown', payload: { skillDir } });
  };

  /** 打开技能源弹窗 */
  const openSourcesModal = (target: 'agent' | 'claudeCode') => {
    handleGetSkillSources(target);
    handleGetGithubToken();
    setSourcesModalTarget(target);
  };

  const renderSourcesModalContent = () => {
    if (!sourcesModalTarget) {
      return null;
    }
    const sources = sourcesModalTarget === 'agent' ? agentSkillSources : claudeSkillSources;
    return (
      <SourcesConfigPanel
        key={sourcesModalTarget}
        sources={sources}
        target={sourcesModalTarget}
        defaultSources={defaults[sourcesModalTarget]}
        loading={skillSourcesLoading}
        githubToken={githubToken}
        onGithubTokenChange={setGithubToken}
        onSaveGithubToken={() => handleSaveGithubToken(githubToken)}
        onSaveSources={(next) => handleSaveSkillSources(sourcesModalTarget, next)}
      />
    );
  };

  const filteredAgentSkills = React.useMemo(() => agentSkills.filter(skill => {
    const source = resolveAgentSkillSourceKind(skill);
    if (scope !== 'all' && source !== scope) { return false; }
    if (!searchQuery) { return true; }
    const display = source === 'custom' ? undefined : skillPresentation(skill.name, 'simulation', t);
    return [skill.name, skill.description, skill.script, display?.title, display?.summary]
      .join(' ').toLowerCase().includes(searchQuery);
  }), [agentSkills, searchQuery, scope, t]);

  const claudeCatalog = React.useMemo(() => buildClaudeCatalog(builtinSkills, claudeCodeSkills, bundledPlugins),
    [builtinSkills, claudeCodeSkills, bundledPlugins]);
  const filteredClaude = React.useMemo(() => claudeCatalog.filter(row => {
    const display = searchQuery && row.kind === 'bundled' ? templatePresentation(row, t) : undefined;
    return matchesClaudeEntry(row, scope, searchQuery, display ? `${display.title} ${display.summary}` : '');
  }), [claudeCatalog, scope, searchQuery, t]);

  const installedNames = React.useMemo(() => ({
    agent: new Set(agentSkills.map(skill => skill.name)),
    claudeCode: new Set(claudeCodeSkills.map(skill => skill.name)),
  }), [agentSkills, claudeCodeSkills]);
  const marketplaceInstalled = React.useCallback((skill: MarketplaceSkill, target: MarketplaceTarget) =>
    Boolean(skill.installedVersion) || installedNames[target].has(skill.id), [installedNames]);
  const clearFilters = () => {
    setSearchInput('');
    setScope('all');
    setMarketStatus('all');
  };
  const changeTab = (tab: SkillTab) => {
    clearFilters();
    setActiveTab(tab);
  };
  const filterMarketplace = React.useCallback((skills: MarketplaceSkill[], target: MarketplaceTarget) =>
    skills.filter(skill => {
      if (searchQuery) {
        const text = [skill.id, skill.name, skill.description, skill.descriptionZh, skill.repo, skill.author, ...skill.tags];
        if (!text.join(' ').toLowerCase().includes(searchQuery)) { return false; }
      }
      if (marketStatus === 'all') { return true; }
      if (marketStatus === 'updates') { return Boolean(skill.updateAvailable && skill.installedVersion); }
      return marketplaceInstalled(skill, target) === (marketStatus === 'installed');
    }), [marketplaceInstalled, marketStatus, searchQuery]);
  const filteredAgentMarketplaceSkills = React.useMemo(() =>
    filterMarketplace(agentMarketplaceSkills, 'agent'), [filterMarketplace, agentMarketplaceSkills]);
  const filteredClaudeMarketplaceSkills = React.useMemo(() =>
    filterMarketplace(claudeMarketplaceSkills, 'claudeCode'), [filterMarketplace, claudeMarketplaceSkills]);

  const marketplaceTotalCount = agentMarketplaceSkills.length + claudeMarketplaceSkills.length;

  const getDescription = (skill: MarketplaceSkill) => {
    const zh = i18n.language === 'zh-CN' && skill.descriptionZh?.trim();
    const text = (zh || skill.description || '').trim();
    return text || t('skillManagement.noDescription');
  };

  const renderTabTitle = (icon: React.ReactNode, label: string, count: number) => (
    <span className="skills-tab-label">{icon}{label}<span>{count}</span></span>
  );

  const detailLabelStyle: React.CSSProperties = {
    fontSize: 13,
    marginBottom: 2,
  };

  const detailValueStyle: React.CSSProperties = {
    fontSize: 14,
    wordBreak: 'break-all',
    color: palette.editorForeground,
  };

  const renderAgentSkill = (skill: AgentSkill) => (
    <AgentSkillCard
      key={skill.skill_id || skill.path}
      skill={skill}
      sourceKind={resolveAgentSkillSourceKind(skill)}
      palette={palette}
      isDark={isDark}
      detail={agentSkillDetails[skill.skill_id || skill.path]}
      detailLoading={!!agentDetailLoading[skill.skill_id || skill.path]}
      t={t}
      onOpenDoc={handleOpenAgentSkillDoc}
      onOpenFolder={handleOpenFolder}
      onExpandDetail={ensureAgentDetail}
    />
  );

  const renderClaudeCodeSkillCard = (skill: ClaudeCodeSkill) => {
    const mdKey = skill.path;
    const mdLoading = !!localMdLoading[mdKey];
    const mdText = localMdByPath[mdKey];
    const isActive = skill.active !== false;
    const isWorkspace = skill.origin === 'workspace';
    const accent = !isActive ? 'var(--as-muted)' : isWorkspace ? 'var(--as-chart-blue)' : 'var(--as-plum)';
    return (
      <SkillEntryCard
        key={`${skill.origin}-${skill.name}`}
        label={t(`skillManagement.claudeOrigin.${skill.origin}`)}
        onOpenDetail={skill.hasSkillMd ? () => ensureLocalSkillMd(skill.path) : undefined}
        loading={mdLoading && mdText === undefined}
        accent={accent}
        icon={isWorkspace
          ? <FolderOpenOutlined style={{ fontSize: 18 }} />
          : <CloudSyncOutlined style={{ fontSize: 18 }} />}
        title={skill.name}
        tags={
          <>
            <Tag color={isWorkspace ? 'blue' : 'geekblue'} style={{ margin: 0 }}>
              {t(`skillManagement.claudeOrigin.${skill.origin}`)}
            </Tag>
            {!isActive ? <Tag color="warning" style={{ margin: 0 }}>{t('skillManagement.claudeSkillInactive')}</Tag> : null}
          </>
        }
        description={skill.description || t('skillManagement.noDescription')}
        actions={
          <>
            <Tooltip title={isActive ? t('skillManagement.disable') : t('skillManagement.enable')}>
              <Switch aria-label={skill.name} checked={isActive} onChange={() => handleSetClaudeSkillActive(skill.name, skill.origin, !isActive)} size="small" />
            </Tooltip>
            <Dropdown autoFocus
              trigger={['click']}
              menu={{
                items: [
                  ...(skill.hasSkillMd
                    ? [{
                      key: 'doc',
                      label: t('skillManagement.viewDocumentation'),
                      icon: <BookOutlined />,
                      onClick: () => handleOpenLocalSkillMarkdown(skill.path),
                    }]
                    : []),
                  {
                    key: 'folder',
                    label: t('skillManagement.openFolder'),
                    icon: <FolderOpenOutlined />,
                    onClick: () => handleOpenFolder(skill.path),
                  },
                  {
                    key: 'purge',
                    label: t('skillManagement.purgeClaudeSkill'),
                    icon: <DeleteOutlined />,
                    danger: true,
                    onClick: () => handlePurgeClaudeCodeSkill(skill.name, skill.origin),
                  },
                ],
              }}
            >
              <Button type="text" icon={<MoreOutlined />} aria-label={`${t('skillManagement.moreActions')} · ${skill.name}`} />
            </Dropdown>
          </>
        }
      >
        <SkillMarkdownPreview
          content={mdText}
          palette={palette}
          isDark={isDark}
          extraFacts={[
            { label: t('skillManagement.detailPath'), value: <span style={detailValueStyle}>{skill.path}</span> },
            { label: t('skillManagement.detailFiles'), value: <span style={{ fontSize: 14 }}>{skill.files.length ? skill.files.join(', ') : '—'}</span> },
          ]}
        />
      </SkillEntryCard>
    );
  };

  const renderMarketplaceCard = (
    skill: MarketplaceSkill,
    installTarget: 'agent' | 'claudeCode'
  ) => {
    const installing = isInstalling(skill.id);
    const alreadyInstalled = marketplaceInstalled(skill, installTarget);
    const hasUpdate = skill.updateAvailable && skill.installedVersion;
    const cardKey = installTarget === 'agent' ? `agent-mp-${skill.id}` : `claude-mp-${skill.id}`;
    const handleInstall = installTarget === 'agent'
      ? handleInstallAgentFromMarket
      : handleInstallClaudeFromMarket;

    return (
      <SkillEntryCard
        key={cardKey}
        label={skill.author}
        accent="var(--as-ochre)"
        icon={<ShopOutlined style={{ fontSize: 18 }} />}
        title={skill.name}
        tags={
          <>
            <Tag color="blue" style={{ margin: 0 }}>{skill.author}</Tag>
            {hasUpdate ? <Tag color="orange" style={{ margin: 0 }}>{t('skillManagement.updateAvailable')}</Tag> : null}
            {alreadyInstalled ? <Tag color="success" style={{ margin: 0 }}>{t('skillManagement.installed')}</Tag> : null}
            {(skill.tags ?? []).slice(0, 4).map(tag => (
              <Tag key={tag} style={{ margin: 0, fontSize: 13 }}>{tag}</Tag>
            ))}
          </>
        }
        description={getDescription(skill)}
        actions={
          hasUpdate ? (
            <Button
              type="primary"
              icon={<SyncOutlined />}
              onClick={() => handlePreviewUpdateDiff(skill)}
              disabled={installing}
              loading={installing || !!updateDiffLoadingById[skill.id]}
            >
              {t('skillManagement.reviewUpdate')}
            </Button>
          ) : alreadyInstalled ? (
            <span className="skill-installed">{t('skillManagement.installed')}</span>
          ) : (
            <Button
              icon={<DownloadOutlined />}
              onClick={() => handleInstall(skill)}
              disabled={installing}
              loading={installing}
            >
              {installing
                ? t('skillManagement.installing')
                : t('skillManagement.install')}
            </Button>
          )
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {hasUpdate && skill.installedVersion ? (
            <>
              <div>
                <Text type="secondary" style={detailLabelStyle}>{t('skillManagement.detailInstalledVersion')}</Text>
                <div style={detailValueStyle}>v{skill.installedVersion}</div>
              </div>
              {skill.version ? (
                <div>
                  <Text type="secondary" style={detailLabelStyle}>{t('skillManagement.detailLatestVersion')}</Text>
                  <div style={detailValueStyle}>v{skill.version}</div>
                </div>
              ) : null}
            </>
          ) : !alreadyInstalled && skill.version ? (
            <div>
              <Text type="secondary" style={detailLabelStyle}>{t('skillManagement.skillVersion')}</Text>
              <div style={detailValueStyle}>v{skill.version}</div>
            </div>
          ) : null}
          <div>
            <Text type="secondary" style={detailLabelStyle}>{t('skillManagement.detailRepo')}</Text>
            <div style={detailValueStyle}>{skill.repo}</div>
          </div>
          {(skill.compatibility ?? []).length > 0 ? (
            <div>
              <Text type="secondary" style={{ ...detailLabelStyle, display: 'block', marginBottom: 4 }}>
                {t('skillManagement.detailCompat')}
              </Text>
              <Space wrap size={[4, 4]}>
                {(skill.compatibility ?? []).map((c) => (
                  <Tag key={c} style={{ margin: 0 }}>{c}</Tag>
                ))}
              </Space>
            </div>
          ) : null}
          {skill.skillMdContent ? (
            <SkillMarkdownPreview content={skill.skillMdContent} palette={palette} isDark={isDark} />
          ) : null}
          {skill.homepage ? (
            <Button
              type="link"
              style={{ padding: 0, height: 'auto' }}
              onClick={() => vscode.postMessage({ type: 'openExternal', payload: { url: skill.homepage } })}
            >
              {t('skillManagement.viewHomepage')}
            </Button>
          ) : null}
        </div>
      </SkillEntryCard>
    );
  };

  const renderClaudeUnifiedRow = (row: CatalogEntry) => {
    if (row.kind === 'plugin') {
      return renderPlugin(row.skill);
    }
    if (row.kind === 'other') {
      return renderClaudeCodeSkillCard(row.skill);
    }

    const { skill, workspaceSkill } = row;
    const workspaceSynced = !!workspaceSkill;
    const wsActive = workspaceSkill ? workspaceSkill.active !== false : false;
    const displayPath = workspaceSkill?.path ?? skill.path;
    const detailFiles = workspaceSkill?.files ?? [];
    const mdKey = displayPath;
    const mdLoading = !!localMdLoading[mdKey];
    const mdText = localMdByPath[mdKey];
    const accent = workspaceSynced && !wsActive ? 'var(--as-muted)' : 'var(--as-accent)';

    return (
      <SkillEntryCard
        key={`vsix-${skill.name}`}
        presentation={templatePresentation(row, t)}
        label={t(workspaceSynced ? 'skillManagement.vsixWorkspaceSynced' : 'skillManagement.vsixTemplateTag')}
        onOpenDetail={() => ensureLocalSkillMd(displayPath)}
        loading={mdLoading && mdText === undefined}
        accent={accent}
        icon={<InboxOutlined style={{ fontSize: 18 }} />}
        title={skill.name}
        tags={
          <>
            <Tag color="purple" style={{ margin: 0 }}>{t('skillManagement.vsixTemplateTag')}</Tag>
            {workspaceSynced ? (
              wsActive ? (
                <Tag color="success" style={{ margin: 0 }}>{t('skillManagement.vsixWorkspaceSynced')}</Tag>
              ) : (
                <Tag color="warning" style={{ margin: 0 }}>{t('skillManagement.vsixWorkspaceInactive')}</Tag>
              )
            ) : (
              <Tag style={{ margin: 0 }}>{t('skillManagement.vsixWorkspacePending')}</Tag>
            )}
          </>
        }
        description={workspaceSkill?.description || skill.description || t('skillManagement.noDescription')}
        actions={
          <>
            {!workspaceSynced && <Button
              icon={<CloudSyncOutlined />}
              loading={vsixSyncLoading.has(skill.name)}
              onClick={() => handleSyncOneBundledClaudeSkill(skill.name)}
            >
              {t('skillManagement.syncVsixToWorkspace')}
            </Button>}
            {workspaceSynced ? (
              <Tooltip title={wsActive ? t('skillManagement.disable') : t('skillManagement.enable')}>
                <Switch aria-label={skill.name} checked={wsActive} onChange={() => handleSetClaudeSkillActive(skill.name, 'workspace', !wsActive)} size="small" />
              </Tooltip>
            ) : null}
            <Dropdown autoFocus
              trigger={['click']}
              menu={{
                items: [
                  ...(workspaceSynced ? [{
                    key: 'resync',
                    label: t('skillManagement.resyncVsixToWorkspace'),
                    icon: <CloudSyncOutlined />,
                    disabled: vsixSyncLoading.has(skill.name),
                    onClick: () => handleSyncOneBundledClaudeSkill(skill.name),
                  }] : []),
                  ...(skill.isVersioned
                    ? [
                      {
                        key: 'snapshot',
                        label: t('skillManagement.snapshotSkill'),
                        icon: <InboxOutlined />,
                        onClick: () => handleSnapshotSkill(skill.name),
                      },
                      ...((skill.snapshotCount ?? 0) > 0
                        ? [{
                          key: 'restore-snapshot',
                          label: t('skillManagement.restoreSkillSnapshot'),
                          icon: <SyncOutlined />,
                          onClick: () => handleRestoreSkillSnapshot(skill.name),
                        }]
                        : []),
                    ]
                    : []),
                  ...(skill.hasSkillMd
                    ? [{
                      key: 'doc',
                      label: t('skillManagement.viewDocumentation'),
                      icon: <BookOutlined />,
                      onClick: () => handleOpenLocalSkillMarkdown(displayPath),
                    }]
                    : []),
                  {
                    key: 'folder',
                    label: t('skillManagement.openFolder'),
                    icon: <FolderOpenOutlined />,
                    onClick: () => handleOpenFolder(displayPath),
                  },
                  ...(workspaceSynced
                    ? [{
                      key: 'purge',
                      label: t('skillManagement.purgeClaudeSkill'),
                      icon: <DeleteOutlined />,
                      danger: true,
                      onClick: () => handlePurgeClaudeCodeSkill(skill.name, 'workspace'),
                    }]
                    : []),
                ],
              }}
            >
              <Button type="text" icon={<MoreOutlined />} aria-label={`${t('skillManagement.moreActions')} · ${skill.name}`} />
            </Dropdown>
          </>
        }
      >
        <SkillMarkdownPreview
          content={mdText}
          palette={palette}
          isDark={isDark}
          extraFacts={[
            { label: t('skillManagement.detailPath'), value: <span style={detailValueStyle}>{displayPath}</span> },
            ...(workspaceSynced
              ? [{ label: t('skillManagement.detailFiles'), value: <span style={{ fontSize: 14 }}>{detailFiles.length ? detailFiles.join(', ') : '—'}</span> }]
              : []),
          ]}
        />
      </SkillEntryCard>
    );
  };

  const renderPlugin = (plugin: BundledPlugin) => (
    <SkillEntryCard
      key={`plugin-${plugin.name}`}
      label={t('skillManagement.pluginsSection')}
      accent="var(--as-ochre)"
      icon={<AppstoreOutlined style={{ fontSize: 18 }} />}
      title={plugin.name}
      tags={
        <>
          {versionTag(plugin.version)}
          {plugin.author ? <Tag color="blue" style={{ margin: 0 }}>{plugin.author}</Tag> : null}
          {plugin.skills.length > 0 ? (
            <Tag icon={<ToolOutlined />} style={{ fontSize: 13, margin: 0 }}>
              {plugin.skills.length} {t('skillManagement.pluginSkills')}
            </Tag>
          ) : null}
          {plugin.commands.length > 0 ? (
            <Tag icon={<ThunderboltOutlined />} style={{ fontSize: 13, margin: 0 }}>
              {plugin.commands.length} {t('skillManagement.pluginCommands')}
            </Tag>
          ) : null}
        </>
      }
      description={plugin.description || undefined}
    >
      {(plugin.skills.length > 0 || plugin.commands.length > 0) && (
        <Collapse ghost size="small">
          {plugin.skills.length > 0 ? (
            <Collapse.Panel header={`${t('skillManagement.pluginSkills')} (${plugin.skills.length})`} key="skills">
              {plugin.skills.map((skill) => (
                <div
                  key={skill.name}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 14 }}
                >
                  <ToolOutlined style={{ color: palette.linkForeground, fontSize: 14 }} />
                  <span style={{ fontWeight: 500 }}>{skill.name}</span>
                  {skill.description ? (
                    <span style={{ color: palette.descriptionForeground }}>— {skill.description}</span>
                  ) : null}
                  {skill.hasSkillMd ? (
                    <Button
                      type="link"
                      style={{ fontSize: 13, padding: 0, height: 'auto' }}
                      onClick={() => {
                        vscode.postMessage({ type: 'openLocalSkillMarkdown', payload: { skillDir: skill.path } });
                      }}
                    >
                      {t('skillManagement.viewDoc')}
                    </Button>
                  ) : null}
                </div>
              ))}
            </Collapse.Panel>
          ) : null}
          {plugin.commands.length > 0 ? (
            <Collapse.Panel header={`${t('skillManagement.pluginCommands')} (${plugin.commands.length})`} key="commands">
              {plugin.commands.map((cmd) => (
                <div
                  key={cmd.name}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 14 }}
                >
                  <ThunderboltOutlined style={{ color: palette.linkForeground, fontSize: 14 }} />
                  <code style={{
                    fontSize: 13,
                    padding: '1px 6px',
                    borderRadius: 4,
                    background: `${palette.linkForeground}15`,
                    color: palette.linkForeground,
                  }}>
                    /{cmd.name}
                  </code>
                  {cmd.description ? (
                    <span style={{ color: palette.descriptionForeground }}>— {cmd.description}</span>
                  ) : null}
                </div>
              ))}
            </Collapse.Panel>
          ) : null}
        </Collapse>
      )}
    </SkillEntryCard>
  );

  const renderMarketplace = () => {
    const isAgent = marketplaceTarget === 'agent';
    const errors = isAgent ? agentMarketplaceLoadErrors : claudeMarketplaceLoadErrors;
    const skills = isAgent ? filteredAgentMarketplaceSkills : filteredClaudeMarketplaceSkills;
    return (
      <>
        {errors.length > 0 && (
          <Alert type={skills.length ? 'info' : 'warning'} showIcon
            message={t('skillManagement.marketplaceLoadIssues')}
            description={Array.from(new Set(errors.map(formatMpError)), text => <div key={text}>{text}</div>)} />
        )}
        {marketplaceLoading && !skills.length ? <Skeleton active /> : (
          <SkillList viewControl={viewControl} hint={headerSubtitle} items={skills} resetKey={JSON.stringify([marketplaceTarget, marketStatus, searchQuery])}
            renderItem={skill => renderMarketplaceCard(skill, marketplaceTarget)}
            onClear={searchQuery || marketStatus !== 'all' ? clearFilters : undefined}
            emptyText={t(isAgent ? 'skillManagement.noMarketplaceSkillsAgent' : 'skillManagement.noMarketplaceSkillsClaude')}
            emptyAction={<Button onClick={() => openSourcesModal(marketplaceTarget)}>{t('skillManagement.openSkillSourcesSettings')}</Button>} />
        )}
      </>
    );
  };

  const renderLocalTab = (target: MarketplaceTarget) => {
    const isAgent = target === 'agent';
    if (isAgent && agentLoadError) {
      return (
        <div className="skills-unavailable" role="status">
          <ApiOutlined aria-hidden />
          <div>
            <Text strong>{t('skillManagement.runtimeUnavailable')}</Text>
            {agentLoadError !== t('skillManagement.runtimeUnavailable') && <Text type="secondary">{agentLoadError}</Text>}
            <Space wrap>
              <Button type="primary" onClick={() => vscode.postMessage({ type: 'openConfigPage' })}>{t('skillManagement.openConfiguration')}</Button>
              <Button icon={<ReloadOutlined />} onClick={handleRefreshAgentList} loading={agentSkillsLoading}>{t('skillManagement.retry')}</Button>
              <Button type="link" onClick={() => changeTab('claudeCode')}>{t('skillManagement.claudeCodeSkillsTab')}</Button>
            </Space>
          </div>
        </div>
      );
    }
    if (isAgent ? agentSkillsLoading && !agentSkills.length : claudeLoading && !claudeCatalog.length) {
      return <Skeleton active />;
    }
    const props = {
      viewControl,
      hint: headerSubtitle,
      resetKey: JSON.stringify([scope, searchQuery]),
      onClear: searchQuery || scope !== 'all' ? clearFilters : undefined,
      emptyText: t(isAgent ? 'skillManagement.noAgentSkills' : 'skillManagement.noClaudeCodeSkills'),
      emptyAction: (
        <Button icon={<ShopOutlined />} onClick={() => { setMarketplaceTarget(target); changeTab('marketplace'); }}>
          {t('skillManagement.goToMarketplace')}
        </Button>
      ),
    };
    return isAgent
      ? <SkillList {...props} items={filteredAgentSkills} renderItem={renderAgentSkill} />
      : <SkillList {...props} items={filteredClaude} renderItem={renderClaudeUnifiedRow} />;
  };

  const headerSubtitle = React.useMemo(() => {
    if (activeTab === 'integrations') {
      return t('skillManagement.subtitleIntegrations');
    }
    if (activeTab === 'claudeCode') {
      return t('skillManagement.subtitleClaude');
    }
    if (activeTab === 'marketplace') {
      return t('skillManagement.subtitleMarketplace');
    }
    return t('skillManagement.subtitleAgent');
  }, [activeTab, t]);

  const searchPlaceholder = React.useMemo(() => {
    if (activeTab === 'marketplace') {
      return t('skillManagement.searchMarketplacePlaceholder');
    }
    if (activeTab === 'claudeCode') {
      return t('skillManagement.searchClaudePlaceholder');
    }
    return t('skillManagement.searchAgentPlaceholder');
  }, [activeTab, t]);

  const claudeLoading = claudeCodeSkillsLoading || builtinSkillsLoading || bundledPluginsLoading;
  const scopeOptions = activeTab === 'agent'
    ? [['all', 'allSources'], ['built-in', 'builtinAgentSkillTag'], ['env', 'tagAgentEnv'], ['custom', 'workspace']]
    : [['all', 'allSources'], ['bundled', 'vsixTemplateTag'], ['workspace', 'workspace'],
      ['global', 'global'], ['plugin', 'pluginsSection'], ['disabled', 'claudeSkillInactive']];

  const viewControl = (
    <div className="skills-view" role="group" aria-label={t('skillManagement.viewMode')}>
      {(['gallery', 'list'] as const).map(mode => {
        const label = t(mode === 'gallery' ? 'skillManagement.galleryView' : 'skillManagement.listView');
        return (
          <Tooltip key={mode} title={label}>
            <button type="button" aria-label={label} aria-pressed={view === mode}
              onClick={() => {
                setView(mode);
                vscode.setState({ ...(vscode.getState() as object), skillView: mode });
              }}>
              {mode === 'gallery' ? <AppstoreOutlined /> : <UnorderedListOutlined />}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );

  const renderToolbar = () => {
    const agent = activeTab === 'agent';
    const market = activeTab === 'marketplace';
    const refresh = market ? handleRefreshMarketplace : agent ? handleRefreshAgentList : handleRefreshClaudeList;
    const loading = market ? marketplaceLoading : agent ? agentSkillsLoading : claudeLoading;
    return (
      <div className="skills-toolbar">
        <div className="skills-search">
          <Input prefix={<SearchOutlined />} placeholder={searchPlaceholder} aria-label={searchPlaceholder}
            allowClear value={searchInput} onChange={event => setSearchInput(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) { clearFilters(); }
            }} />
          {market ? (
            <Select aria-label={t('skillManagement.marketStatus')} value={marketStatus} onChange={setMarketStatus}
              options={['all', 'available', 'installed', 'updates'].map(value => ({ value, label: t(`skillManagement.marketStatus_${value}`) }))} />
          ) : (
            <Select aria-label={t('skillManagement.agentZonesTitle')} value={scope} onChange={setScope}
              options={scopeOptions.map(([value, key]) => ({ value, label: t(`skillManagement.${key}`) }))} />
          )}
        </div>
        <div className="skills-actions">
          {market ? (
            <Segmented aria-label={t('skillManagement.marketplaceTabTitle')} value={marketplaceTarget}
              onChange={value => setMarketplaceTarget(value as MarketplaceTarget)}
              options={[
                { label: t('skillManagement.marketplaceTargetAgent'), value: 'agent' },
                { label: t('skillManagement.marketplaceTargetClaude'), value: 'claudeCode' },
              ]} />
          ) : (
            <>
              <Button type="primary" icon={<ImportOutlined />} onClick={agent ? handleImportAgentSkill : handleImportClaudeCodeSkill}>
                {t('skillManagement.importLocal')}
              </Button>
              {agent ? (
                <Button icon={<ScanOutlined />} onClick={handleScanAgentSkills}>{t('skillManagement.scanProject')}</Button>
              ) : (
                <Tooltip title={t('skillManagement.syncExtensionSkills')}>
                  <Button icon={<CloudSyncOutlined />} onClick={handleUpdateExtensionSkills}>{t('skillManagement.syncTemplates')}</Button>
                </Tooltip>
              )}
            </>
          )}
          <Tooltip title={t('skillManagement.refresh')}>
            <Button aria-label={t('skillManagement.refresh')} icon={<ReloadOutlined />} loading={loading} onClick={refresh} />
          </Tooltip>
        </div>
      </div>
    );
  };

  return (
    <ConfigProvider theme={themeConfig}>
      <Layout style={{ minHeight: '100vh', background: 'transparent' }}>
        <Content className="as-page-content skills-page">
          <Modal
            open={updateDiffModal.open}
            title={t('skillManagement.updateDiffTitle', {
              name: updateDiffModal.skill?.name || updateDiffModal.diff?.skillName || '',
              from: updateDiffModal.diff?.localVersion || updateDiffModal.skill?.installedVersion || '',
              to: updateDiffModal.diff?.remoteVersion || updateDiffModal.skill?.version || '',
            })}
            width={920}
            okText={t('skillManagement.confirmUpdate')}
            cancelText={t('skillManagement.cancel')}
            onCancel={() => setUpdateDiffModal({ open: false })}
            onOk={() => {
              if (updateDiffModal.skill) {
                handleConfirmUpdate(updateDiffModal.skill);
              }
            }}
            okButtonProps={{ disabled: !updateDiffModal.skill }}
          >
            {!updateDiffModal.diff ? (
              <div style={{ padding: 16, textAlign: 'center' }}>
                <Spin />
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 14 }}>
                  <Tag color="green">{t('skillManagement.diffAdded', { count: updateDiffModal.diff.filesAdded.length })}</Tag>
                  <Tag color="red">{t('skillManagement.diffDeleted', { count: updateDiffModal.diff.filesDeleted.length })}</Tag>
                  <Tag color="blue">{t('skillManagement.diffModified', { count: updateDiffModal.diff.filesModified.length })}</Tag>
                </div>
                <div style={{ maxHeight: 460, overflow: 'auto', border: `1px solid ${palette.panelBorder}`, borderRadius: SKILL_UI.radius.md }}>
                  <div style={{ padding: 12 }}>
                    {(updateDiffModal.diff.fileDiffs || []).map((f: any) => (
                      <div key={f.path} style={{ marginBottom: 14 }}>
                        <Text strong style={{ fontSize: 14 }}>{f.path}</Text>
                        <Tag style={{ marginLeft: 8 }} color={f.status === 'added' ? 'green' : f.status === 'deleted' ? 'red' : 'blue'}>
                          {f.status}
                        </Tag>
                        {(f.hunks || []).map((h: any, idx: number) => (
                          <pre
                            key={idx}
                            style={{
                              marginTop: 8,
                              marginBottom: 0,
                              padding: '10px 12px',
                              background: palette.codeBlockBackground,
                              border: `1px solid ${palette.panelBorder}`,
                              borderRadius: SKILL_UI.radius.sm,
                              fontSize: 13,
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                              color: palette.editorForeground,
                            }}
                          >
                            {h.lines?.join('\n') || ''}
                          </pre>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </Modal>
          {/* 帮助弹窗 */}
          <Modal
            open={helpModalOpen}
            title={t('skillManagement.helpTitle')}
            onCancel={() => setHelpModalOpen(false)}
            footer={null}
            width={720}
          >
            <div style={{ fontSize: 13, lineHeight: 1.7 }}>
              <Title level={5} style={{ marginTop: 0 }}>{t('skillManagement.helpAgentTabTitle')}</Title>
              <Text style={{ display: 'block', marginBottom: 8 }}>{t('skillManagement.helpAgentTabDescFull')}</Text>
              <ul style={{ margin: '0 0 12px', paddingLeft: 20 }}>
                <li>{t('skillManagement.helpAgentEnable')}</li>
                <li>{t('skillManagement.helpAgentImport')}</li>
                <li>{t('skillManagement.helpAgentScan')}</li>
              </ul>
              <Text type="secondary" style={{ display: 'block', fontSize: 14, marginBottom: 16 }}>
                {t('skillManagement.helpAgentZones')}
              </Text>

              <Title level={5}>{t('skillManagement.helpClaudeTabTitle')}</Title>
              <Text style={{ display: 'block', marginBottom: 8 }}>{t('skillManagement.helpClaudeTabDescFull')}</Text>
              <ul style={{ margin: '0 0 12px', paddingLeft: 20 }}>
                <li>{t('skillManagement.helpClaudeSync')}</li>
                <li>{t('skillManagement.helpClaudeToggle')}</li>
                <li>{t('skillManagement.helpClaudeDelete')}</li>
              </ul>
              <Text type="secondary" style={{ display: 'block', fontSize: 14, marginBottom: 16 }}>
                {t('skillManagement.helpClaudeZones')}
              </Text>
              <Text type="secondary" style={{ display: 'block', fontSize: 14, marginBottom: 16 }}>
                {t('skillManagement.helpVersionManage')}
              </Text>

              <Title level={5}>{t('skillManagement.helpMarketplaceTitle')}</Title>
              <Text style={{ display: 'block', marginBottom: 8 }}>{t('skillManagement.helpMarketplaceDesc')}</Text>
              <ul style={{ margin: '0 0 16px', paddingLeft: 20 }}>
                <li>{t('skillManagement.helpMarketplaceInstall')}</li>
                <li>{t('skillManagement.helpMarketplaceSources')}</li>
                <li>{t('skillManagement.helpMarketplaceUpdate')}</li>
              </ul>

              <Title level={5} style={{ marginTop: 16 }}>{t('skillManagement.helpMcpTitle')}</Title>
              <Text style={{ display: 'block', marginBottom: 8 }}>{t('skillManagement.helpMcpDesc')}</Text>
              <ul style={{ margin: 0, paddingLeft: 20 }}>
                <li>{t('skillManagement.helpMcpSync')}</li>
                <li>{t('skillManagement.helpMcpLiterature')}</li>
              </ul>
            </div>
          </Modal>
          <Modal
            destroyOnHidden
            open={sourcesModalTarget !== null}
            title={sourcesModalTarget === 'claudeCode'
              ? t('skillManagement.skillSourcesClaudeTitle')
              : t('skillManagement.skillSourcesAgentTitle')}
            onCancel={() => setSourcesModalTarget(null)}
            footer={null}
            width={560}
          >
            {renderSourcesModalContent()}
          </Modal>
          <div className="skills-shell" data-view={view} style={{ maxWidth: SKILL_UI.maxWidth }}>
            <div className="skills-heading">
              <div className="skills-heading-line">
                <PageHeading title={t('skillManagement.title')} />
                <div className="skills-utilities">
                  {activeTab !== 'integrations' && (
                    <Tooltip title={t('skillManagement.skillSourcesHint')}>
                      <Button type="text" icon={<SettingOutlined />} aria-label={t('skillManagement.sourceSettings')}
                        onClick={() => openSourcesModal(activeTab === 'marketplace' ? marketplaceTarget : activeTab)}>
                        {t('skillManagement.sourceSettings')}
                      </Button>
                    </Tooltip>
                  )}
                  <Tooltip title={t('skillManagement.helpTooltip')}>
                    <Button type="text" icon={<QuestionCircleOutlined />} aria-label={t('skillManagement.helpTooltip')}
                      onClick={() => setHelpModalOpen(true)} />
                  </Tooltip>
                </div>
              </div>
              <label className="skills-navigation">
                <select aria-label={t('skillManagement.section')} value={activeTab}
                  onChange={event => changeTab(event.target.value as SkillTab)}>
                  <option value="agent">{t('skillManagement.agentSkillsTab')}</option>
                  <option value="claudeCode">{t('skillManagement.claudeCodeSkillsTab')}</option>
                  <option value="marketplace">{t('skillManagement.marketplaceTab')}</option>
                  <option value="integrations">{t('skillManagement.integrationsTab')}</option>
                </select>
              </label>
            </div>
            <Tabs
              className="skills-tabs"
              centered
              activeKey={activeTab}
              onChange={(key) => changeTab(key as SkillTab)}
              tabBarStyle={{ marginBottom: 0 }}
              items={[
                {
                  key: 'agent',
                  label: renderTabTitle(
                    <RobotOutlined />,
                    t('skillManagement.agentSkillsTab'),
                    agentSkills.length
                  ),
                  children: activeTab === 'agent' && <>{!agentLoadError && renderToolbar()}{renderLocalTab('agent')}</>,
                },
                {
                  key: 'claudeCode',
                  label: renderTabTitle(
                    <ThunderboltOutlined />,
                    t('skillManagement.claudeCodeSkillsTab'),
                    claudeCatalog.length
                  ),
                  children: activeTab === 'claudeCode' && <>{renderToolbar()}{renderLocalTab('claudeCode')}</>,
                },
                {
                  key: 'marketplace',
                  label: renderTabTitle(
                    <ShopOutlined />,
                    t('skillManagement.marketplaceTab'),
                    marketplaceTotalCount
                  ),
                  children: activeTab === 'marketplace' && <>{renderToolbar()}{renderMarketplace()}</>,
                },
                {
                  key: 'integrations',
                  label: renderTabTitle(
                    <ApiOutlined />,
                    t('skillManagement.integrationsTab'),
                    mcpServers.length
                  ),
                  children: (
                    <McpIntegrationsPanel
                      hint={headerSubtitle}
                      vscode={vscode}
                      servers={mcpServers}
                      presets={mcpPresets}
                      loading={mcpLoading}
                      probeById={mcpProbeById}
                      probingIds={mcpProbingIds}
                      onRefresh={() => setMcpLoading(true)}
                      onProbeStart={(id) => setMcpProbingIds((ids) => new Set(ids).add(id))}
                    />
                  ),
                },
              ]}
            />
          </div>
        </Content>
      </Layout>
    </ConfigProvider>
  );
};
