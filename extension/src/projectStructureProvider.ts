/** 研究工作区侧栏的节点、文件监听和按需加载。 */

import * as vscode from 'vscode';
import { hasConfiguredLlmApiKey } from './runtimeConfig';
import * as path from 'path';
import * as fs from 'fs';
import { localize, isExtensionZh } from './i18n';
import { ApiClient } from './apiClient';
import {
  type AttemptSummary, type BatchSummary, findReplicationBatches, isLocalResultPath, readAttempt, readReplicationBatch,
} from './replicationTree';
import { WorkspaceManager } from './workspaceManager';
import { getMainOutputChannel } from './shared/outputChannels';
import {
  listDirEntriesSafe, registeredDatasets, safeStatSync, shouldHideFsEntry, shouldShowFileByExt,
  shouldShowFileInTreeListing, shouldShowUserFacingArtifact,
} from './projectTree/fileRules';
import {
  type ExperimentRun, type ExperimentStatus, groupItemCount, makeThemeIcon, overviewStates,
  ProjectItem, workspaceRelativeTreeTooltip,
} from './projectTree/item';
import { customWorkspaceChildren, datasetChildren, directoryChildren, listDataEntries } from './projectTree/directories';
import { literatureChildren, literatureDirectoryChildren, literatureGroupChildren } from './projectTree/literature';
import { buildHypothesisPhaseStepItems, synthesisPhaseChildren } from './projectTree/phases';
import {
  countSynthesisReports, hypothesisReportChildren, presentationChildren, synthesisChildren,
} from './projectTree/reports';
import { paperChildren } from './projectTree/paper';

export { ProjectItem };

/**
 * ProjectStructureProvider - 项目结构数据提供者
 *
 * 实现 TreeDataProvider<ProjectItem> 接口，这是VSCode树形视图的核心。
 *
 * 主要职责：
 * 1. 提供树形视图的数据（通过getChildren方法）
 * 2. 响应文件系统变化，自动刷新视图
 * 3. 管理文件监听器和资源清理
 */
export class ProjectStructureProvider implements vscode.TreeDataProvider<ProjectItem> {
  private _onDidChangeTreeData: vscode.EventEmitter<ProjectItem | undefined | null> = new vscode.EventEmitter<ProjectItem | undefined | null>();

  readonly onDidChangeTreeData: vscode.Event<ProjectItem | undefined | null> = this._onDidChangeTreeData.event;

  // 文件系统监听器 - 监听工作区文件的变化（多个 pattern）
  private watchers: vscode.FileSystemWatcher[] = [];

  // 当前工作区的路径
  private workspacePath: string = '';

  // 批量操作标志 - 在批量文件操作期间暂停自动刷新
  private batchOperationInProgress: boolean = false;

  // 防抖定时器 - 用于限制刷新频率
  private refreshTimer: NodeJS.Timeout | undefined;

  // 防抖延迟时间（毫秒）- 文件监听触发的刷新合并窗口
  private readonly DEBOUNCE_DELAY = 800;

  // 输出通道 - 用于显示调试日志
  // 用户可以在"输出"面板中查看这些日志
  private outputChannel: vscode.OutputChannel;

  // 自定义模块缓存 - 存储扫描结果
  private customModulesCache: {
    agents: Array<{ type: string; class_name: string; description: string; file_path: string }>;
    envs: Array<{ type: string; class_name: string; description: string; file_path: string }>;
  } = { agents: [], envs: [] };

  // 树结构缓存 - 缓存节点的子项，避免重复的文件系统扫描
  private treeItemCache = new Map<ProjectItem | undefined, { items: ProjectItem[]; timestamp: number }>();

  // 缓存过期时间（5秒）
  private readonly CACHE_TTL = 5000;
  private batchSummaries = new WeakMap<ProjectItem, { data?: BatchSummary; timestamp: number }>();

  // Workspace Manager - 本地文件操作
  private workspaceManager: WorkspaceManager;

  private treeView: vscode.TreeView<ProjectItem> | undefined;
  private autoFixInProgress = false;
  private lastRepair?: string;

  /**
   * 构造函数
   * @param context - ExtensionContext，VSCode扩展的上下文对象
   * @param apiClient - ApiClient，与后端通信的客户端
   *
   * ExtensionContext包含：
   * - subscriptions: 用于注册需要清理的资源（监听器、命令等）
   * - extensionPath: 扩展的安装路径
   * - workspaceState/globalState: 存储扩展的状态数据
   */
  constructor(private context: vscode.ExtensionContext, private apiClient: ApiClient) {
    // 创建输出通道，用于显示调试日志
    // 用户可以在VSCode的"输出"面板中选择"AI Social Scientist"查看日志
    this.outputChannel = getMainOutputChannel();
    this.workspaceManager = new WorkspaceManager(context);
    this.log('ProjectStructureProvider initialized');

    // 设置文件系统监听器
    this.setupFileWatchers();

    // 监听工作区文件夹的变化
    // 当用户添加/删除工作区文件夹时，需要重新设置监听器
    context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => {
      this.log('Workspace folders changed, reinitializing watchers');
      this.disposeWatcher();  // 清理旧的监听器
      this.setupFileWatchers();
      this.refreshNow();
    }));
  }

  attachTreeView(treeView: vscode.TreeView<ProjectItem>): void {
    this.treeView = treeView;
  }

  private setTreeMessage(message: string | undefined): void {
    if (this.treeView) {
      this.treeView.message = message;
    }
  }

  private log(message: string, ...args: any[]): void {
    const timestamp = new Date().toISOString();
    const logMessage = `[${timestamp}] [ProjectStructureProvider] ${message}`;

    // 输出到VSCode的输出面板（用户可见）
    this.outputChannel.appendLine(logMessage + (args.length > 0 ? ` ${JSON.stringify(args)}` : ''));
  }

  /**
   * 设置文件系统监听器
   *
   * FileSystemWatcher可以监听文件系统的变化：
   * - onDidChange: 文件被修改
   * - onDidCreate: 文件被创建
   * - onDidDelete: 文件被删除
   *
   * 使用RelativePattern可以指定监听的范围
   * 监听模式使用双星号加斜杠加星号表示递归匹配所有文件
   */
  private setupFileWatchers(): void {
    // 获取当前打开的第一个工作区文件夹
    // workspaceFolders是一个数组，支持多根工作区
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      this.log('No workspace folder found, skipping file watcher setup');
      return;
    }

    // 保存工作区路径，后续会用到
    this.workspacePath = workspaceFolder.uri.fsPath;
    this.log(`Setting up file watcher for workspace: ${this.workspacePath}`);

    // 为避免大仓库下 `**/*` 监听带来的事件风暴，只监听本扩展核心工作区结构
    const patterns: string[] = [
      '.env',
      'TOPIC.md',
      'papers/**',
      'user_data/**',
      'datasets/**',
      'hypothesis_*/**',
      'custom/**',
      'presentation/**',
      'synthesis/**',
      'paper/**',
      'analysis/**',
      '.agentsociety/**',
      '.claude/skills/**',
    ];

    const shouldIgnorePath = (filePath: string): boolean => {
      const parts = path.relative(workspaceFolder.uri.fsPath, filePath).split(path.sep);
      if (['.env', '.agentsociety', '.claude'].includes(parts[0])) { parts.shift(); }
      return parts.some(shouldHideFsEntry);
    };

    for (const pattern of patterns) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(workspaceFolder, pattern),
      );

      watcher.onDidChange((uri) => {
        // 数据文件内容变化不影响树，只有数据集元信息需要重新读取。
        if (pattern === 'user_data/**' || (pattern === 'datasets/**' && path.basename(uri.fsPath) !== 'metadata.json')) {
          return;
        }
        // 日志文件写入频繁，避免每次追加都触发树刷新；创建/删除仍可刷新
        if (uri.fsPath.toLowerCase().endsWith('.log')) {
          return;
        }
        if (shouldIgnorePath(uri.fsPath)) {
          return;
        }
        this.log(`File changed: ${uri.fsPath}`);
        this.refresh();
      });

      watcher.onDidCreate((uri) => {
        if (shouldIgnorePath(uri.fsPath)) {
          return;
        }
        this.log(`File created: ${uri.fsPath}`);
        this.refresh();
      });

      watcher.onDidDelete((uri) => {
        if (shouldIgnorePath(uri.fsPath)) {
          return;
        }
        this.log(`File deleted: ${uri.fsPath}`);
        this.refresh();
      });

      this.watchers.push(watcher);
      this.context.subscriptions.push(watcher);
    }

    this.log(`File watcher setup completed (${this.watchers.length} patterns)`);
  }

  /**
   * 清理文件监听器
   *
   * 当工作区变化或扩展停用时调用，释放资源
   */
  private disposeWatcher(): void {
    if (this.watchers.length > 0) {
      this.log('Disposing file watchers');
      for (const watcher of this.watchers) {
        watcher.dispose();
      }
      this.watchers = [];
    }
  }

  /** 合并短时间内的文件事件，持续写入时也能定期显示新的运行状态。 */
  refresh(): void {
    if (this.batchOperationInProgress || this.refreshTimer) { return; }
    this.refreshTimer = setTimeout(() => this.refreshNow(), this.DEBOUNCE_DELAY);
  }

  /** 立即刷新（跳过防抖），用于后台修复完成后的可见更新 */
  refreshNow(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.treeItemCache = new Map();
    this.batchSummaries = new WeakMap();
    this._onDidChangeTreeData.fire(undefined);
  }

  private async runAutoFixInBackground(): Promise<void> {
    this.autoFixInProgress = true;
    this.setTreeMessage(localize('projectStructure.repairing'));
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: localize('projectStructure.repairing.progress'),
        },
        async () => {
          const result = await this.workspaceManager.init({ topic: 'Fix Workspace' });
          if (!result.success) { this.log(`Auto-fix workspace failed: ${result.message}`); }
          if (result.success && result.filesCreated && result.filesCreated.length > 0) {
            this.log(`Auto-fixed workspace: created ${result.filesCreated.length} items`);
          }
        }
      );
    } catch (error: any) {
      this.log(`Auto-fix workspace failed: ${error}`);
    } finally {
      this.autoFixInProgress = false;
      this.setTreeMessage(undefined);
      this.refreshNow();
    }
  }

  /**
   * 清理资源
   *
   * 当扩展停用时，VSCode会调用这个方法。
   * 需要清理所有资源，避免内存泄漏。
   */
  dispose(): void {
    this.log('Disposing ProjectStructureProvider');

    // 清除待执行的刷新定时器
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }

    // 清理文件监听器
    this.disposeWatcher();
    this._onDidChangeTreeData.dispose();

    // 清理 Workspace Manager
    this.workspaceManager.dispose();
  }

  /**
   * 获取树节点的显示信息
   *
   * VSCode会为每个节点调用这个方法。
   * 由于ProjectItem本身就是TreeItem，直接返回即可。
   *
   * @param element - 要显示的节点
   * @returns TreeItem对象，包含节点的显示信息
   */
  getTreeItem(element: ProjectItem): vscode.TreeItem {
    return element;
  }

  /** 按需读取展开的节点；同一刷新周期内复用最近的结果。 */
  async getChildren(element?: ProjectItem): Promise<ProjectItem[]> {
    const cache = this.treeItemCache;
    const cached = cache.get(element);
    if (cached && Date.now() - cached.timestamp < this.CACHE_TTL) {
      return cached.items;
    }
    const items = await this.loadChildren(element);
    for (const item of items) {
      if (element?.repetition && !item.repetition) { item.repetition = element.repetition; }
      if (!item.filePath && !item.directoryPath) { continue; }
      item.contextValue += ' hasPath';
      if (item.command && /^aiSocialScientist\.view(?:Json|Yaml|Csv)File$/.test(item.command.command)) {
        item.contextValue += ' dataPreview';
      }
      // 预览文件可另行打开源码；实验和假设分组可直接编辑对应说明。
      if (item.filePath && /\.(?:md|markdown|jsonl?|ya?ml|[ct]sv|html?)$/i.test(item.filePath)
          && (item.command || item.type === 'hypothesis' || item.type === 'experiment' || item.type === 'topic')) {
        item.contextValue += ' sourceFile';
      }
    }
    // 以节点实例区分同名分组。刷新后，进行中的旧请求只会写入旧缓存。
    if (element || (items.length && !this.treeView?.message)) {
      cache.set(element, { items, timestamp: Date.now() });
      if (cache.size > 100) {
        cache.delete(cache.keys().next().value);
      }
    }
    return items;
  }

  private async loadChildren(element?: ProjectItem): Promise<ProjectItem[]> {
    // 获取工作区文件夹
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      this.setTreeMessage(undefined); // 让 VS Code 显示 viewsWelcome 的打开和导入操作。
      return [];  // 没有工作区，返回空数组
    }

    const workspacePath = workspaceFolder.uri.fsPath;
    const resultPath = element?.filePath ?? element?.runDir;
    if (element?.repetition && resultPath && !isLocalResultPath(workspacePath, resultPath)) { return []; }

    // 根节点：显示研究话题
    // element为undefined表示这是根节点
    if (!element) {
      this.setTreeMessage(
        this.autoFixInProgress
          ? localize('projectStructure.repairing')
          : localize('projectStructure.loading')
      );

      const topicFile = path.join(workspacePath, 'TOPIC.md');
      const envFile = path.join(workspacePath, '.env');
      const hasTopic = fs.existsSync(topicFile);
      const { EnvManager } = await import('./envManager');
      const envManager = new EnvManager();
      if (!hasTopic && !fs.existsSync(envFile)) {
        envManager.createEnvFromExample();
      }
      const hasApiKey = hasConfiguredLlmApiKey(envManager.readEnv());
      const items: ProjectItem[] = [];

      // 未配置密钥时仍可查看本地结果，跳过后台补全。
      if (!hasApiKey) {
        const settings = new ProjectItem(
          localize('projectStructure.apiKeyRequired.label'),
          vscode.TreeItemCollapsibleState.None,
          'settings'
        );
        settings.tooltip = localize('projectStructure.apiKeyRequired.tooltip');
        items.push(settings);
        if (!hasTopic) {
          this.setTreeMessage(localize('projectStructure.apiKeyRequired.message'));
          return items;
        }
      }

      if (!hasTopic) {
        const initItem = new ProjectItem(
          localize('extension.initProject.button'),
          vscode.TreeItemCollapsibleState.None,
          'initWorkspace',
          undefined
        );
        initItem.command = {
          command: 'aiSocialScientist.initProject',
          title: localize('extension.initProject.commandTitle'),
        };
        initItem.tooltip = localize('extension.initProject.tooltip');
        items.push(initItem);

        this.setTreeMessage(localize('projectStructure.initRequired.message'));
        return items;
      }

      // 添加 AI Chat 入口
      const aiChatItem = new ProjectItem(
        localize('extension.aiChat.label'),
        vscode.TreeItemCollapsibleState.None,
        'aiChat',
        undefined
      );
      aiChatItem.command = {
        command: 'aiSocialScientist.openChat',
        title: localize('extension.aiChat.commandTitle'),
      };
      aiChatItem.tooltip = localize('extension.aiChat.tooltip');
      items.push(aiChatItem);

      // 工作区目录不完整时后台补全，不阻塞侧栏首屏
      if (hasApiKey && !this.autoFixInProgress) {
        const health = this.checkWorkspaceHealth(workspacePath);
        // A refresh after a failed repair must not schedule the same repair again.
        const key = health.isHealthy ? undefined : JSON.stringify([workspacePath, health.missingItems]);
        if (key !== this.lastRepair) {
          this.lastRepair = key;
          if (key) { void this.runAutoFixInBackground(); }
        }
      }

      const progress = this.getProjectStats(workspacePath);
      if (progress) { items.push(progress); }

      const skillMgmt = new ProjectItem(
        localize('projectStructure.skillManagement.label'),
        vscode.TreeItemCollapsibleState.None,
        'skillManagement',
        undefined
      );
      skillMgmt.command = {
        command: 'aiSocialScientist.openSkillMarketplace',
        title: localize('projectStructure.skillManagement.commandTitle'),
      };
      skillMgmt.description = localize('projectStructure.skillManagement.description');
      skillMgmt.tooltip = localize('projectStructure.skillManagement.tooltip');
      items.push(skillMgmt);

      const prefillItem = new ProjectItem(
        localize('prefillParams.groupTitle'),
        vscode.TreeItemCollapsibleState.None,
        'prefillParamsGroup',
        undefined
      );
      prefillItem.tooltip = localize('projectStructure.prefillParams.tooltip');
      items.push(prefillItem);

      const topicItem = new ProjectItem(
        localize('projectStructure.researchTopic'),
        vscode.TreeItemCollapsibleState.Expanded,
        'topic',
        topicFile
      );
      topicItem.tooltip = localize('projectStructure.researchTopic.tooltip');
      items.push(topicItem);

      if (this.autoFixInProgress) {
        this.setTreeMessage(localize('projectStructure.repairing'));
      } else {
        this.setTreeMessage(undefined);
      }
      return items;
    }

    if (element.type === 'skillManagement') {
      return [];
    }

    const isChinese = isExtensionZh();
    const topicFile = path.join(workspacePath, 'TOPIC.md');

    if (element.type === 'projectStats') {
      return (element.unfinishedRuns ?? []).map(run => this.buildExperimentItem(run, true));
    }

    // 环境与智能体节点的子节点：已移空（测试功能移至webview内）
    if (element.type === 'prefillParamsGroup') {
      return [];
    }

    // 自定义模块节点的子节点：显示扫描结果（已废弃，保留兼容性）
    if (element.type === 'custom') {
      const items: ProjectItem[] = [];

      // 如果有扫描结果,显示分组
      if (this.customModulesCache.agents.length > 0) {
        items.push(new ProjectItem(
          `${localize('projectStructure.customAgents')} (${this.customModulesCache.agents.length})`,
          vscode.TreeItemCollapsibleState.Collapsed,
          'customAgentsGroup',
          undefined
        ));
      }

      if (this.customModulesCache.envs.length > 0) {
        items.push(new ProjectItem(
          `${localize('projectStructure.customEnvs')} (${this.customModulesCache.envs.length})`,
          vscode.TreeItemCollapsibleState.Collapsed,
          'customEnvsGroup',
          undefined
        ));
      }

      return items;
    }

    // 自定义Agents分组节点：显示所有Agent
    if (element.type === 'customAgentsGroup') {
      return this.customModulesCache.agents.map(agent => {
        const item = new ProjectItem(
          agent.class_name,
          vscode.TreeItemCollapsibleState.None,
          'customAgentItem',
          agent.file_path
        );
        item.tooltip = agent.description;
        item.isCustom = true;
        item.moduleType = 'agent';
        item.className = agent.class_name;
        return item;
      });
    }

    // 自定义Envs分组节点：显示所有环境模块
    if (element.type === 'customEnvsGroup') {
      return this.customModulesCache.envs.map(env => {
        const item = new ProjectItem(
          env.class_name,
          vscode.TreeItemCollapsibleState.None,
          'customEnvItem',
          env.file_path
        );
        item.tooltip = env.description;
        item.isCustom = true;
        item.moduleType = 'env';
        item.className = env.class_name;
        return item;
      });
    }

    // Topic节点的子节点：显示假设和论文
    if (element.type === 'topic') {
      const items: ProjectItem[] = [];

      if (fs.existsSync(topicFile)) {
        const topicFileItem = new ProjectItem(
          'TOPIC.md',
          vscode.TreeItemCollapsibleState.None,
          'topic',
          topicFile
        );
        topicFileItem.iconPath = makeThemeIcon('markdown');
        topicFileItem.tooltip = localize('projectStructure.topicFile.tooltip');
        items.push(topicFileItem);
      }

      // 查找所有假设目录（hypothesis_12345格式）
      // findDirectories方法会匹配符合正则表达式的目录名
      const hypothesisDirs = this.findDirectories(workspacePath, /^hypothesis_\d+$/);
      if (hypothesisDirs.length > 0) {
        for (const dir of hypothesisDirs) {
          const hypothesisFile = path.join(dir, 'HYPOTHESIS.md');
          const dirName = path.basename(dir);  // 如hypothesis_12345
          // 提取数字部分，转换为友好的显示名称（如"假设 12345"）
          const match = dirName.match(/^hypothesis_(\d+)$/);

          // 统计实验数量和完成数量
          const experimentDirs = this.findDirectories(dir, /^experiment_\d+$/);
          const totalExperiments = experimentDirs.length;
          let completedExperiments = 0;
          let runningExperiments = 0;
          let failedExperiments = 0;
          let batchExperiments = 0;
          let singleRuns = 0;

          for (const expDir of experimentDirs) {
            const { status, hasBatches } = this.readExperimentRun(expDir, workspacePath);
            if (hasBatches) { batchExperiments++; }
            if (status !== 'batches') { singleRuns++; }
            if (status === 'completed') { completedExperiments++; }
            else if (status === 'running') { runningExperiments++; }
            else if (status === 'failed') { failedExperiments++; }
          }

          const displayName = match
            ? `${localize('projectStructure.hypothesis')} ${match[1]}`
            : dirName;  // 如果格式不匹配，使用原目录名

          const item = new ProjectItem(
            displayName,  // 显示为"假设 12345"或"Hypothesis 12345"
            vscode.TreeItemCollapsibleState.Collapsed,  // 可展开
            'hypothesis',
            fs.existsSync(hypothesisFile) ? hypothesisFile : undefined  // 如果存在HYPOTHESIS.md，点击可打开
          );

          item.directoryPath = dir;

          // 设置 tooltip 显示详细状态
          if (totalExperiments > 0) {
            item.tooltip = `${localize('projectStructure.experiments')}: ${totalExperiments}\n${localize('projectStructure.completed')}: ${completedExperiments}`;
            if (runningExperiments > 0) {
              item.tooltip += `\n${localize('projectStructure.running')}: ${runningExperiments}`;
            }
            if (failedExperiments > 0) {
              item.tooltip += `\n${localize('projectStructure.statusFailed')}: ${failedExperiments}`;
            }
          }

          // 将状态信息放到 description，避免 label 过长/混入符号
          if (totalExperiments > 0) {
            const bits = singleRuns ? [batchExperiments
              ? localize('projectStructure.singleRunStatus', `${completedExperiments}/${singleRuns}`)
              : `${completedExperiments}/${singleRuns}`] : [];
            if (batchExperiments) {
              const batches = localize('projectStructure.batchExperimentCount', batchExperiments);
              bits.push(batches);
              item.tooltip += '\n' + batches;
            }
            if (runningExperiments > 0) {
              bits.push(`${localize('projectStructure.running')}:${runningExperiments}`);
            }
            if (failedExperiments > 0) {
              bits.push(`${localize('projectStructure.statusFailed')}:${failedExperiments}`);
            }
            item.description = bits.join(' · ');

            // 为假设节点提供语义化图标：失败优先，其次运行中，否则完成/默认
            if (failedExperiments > 0) {
              item.iconPath = makeThemeIcon('warning', 'charts.red');
            } else if (runningExperiments > 0) {
              item.iconPath = makeThemeIcon('sync', 'charts.yellow');
            } else if (completedExperiments === totalExperiments && totalExperiments > 0) {
              item.iconPath = makeThemeIcon('pass-filled', 'charts.green');
            } else {
              item.iconPath = makeThemeIcon('lightbulb', 'charts.blue');
            }
          }

          items.push(item);
        }
      }

      // 查找papers目录，如果有论文文件，创建一个"文献库"节点
      const papersDir = path.join(workspacePath, 'papers');
      if (fs.existsSync(papersDir)) {
        // 创建一个"文献库"节点，可展开显示所有论文
        items.push(new ProjectItem(
          localize('projectStructure.literature'),  // 显示为"文献库"
          vscode.TreeItemCollapsibleState.Collapsed,  // 可展开
          'papers',  // 节点类型为papers
          papersDir
        ));
        items[items.length - 1].contextValue = 'papers literatureRoot';
        items[items.length - 1].tooltip = localize('projectStructure.literature.tooltip');
      }

      // 查找user_data目录，如果存在，创建一个"用户数据"节点
      const userDataDir = path.join(workspacePath, 'user_data');
      if (fs.existsSync(userDataDir)) {
        // 创建一个"用户数据"节点，可展开显示所有文件
        items.push(new ProjectItem(
          localize('projectStructure.userData'),  // 显示为"用户数据"
          vscode.TreeItemCollapsibleState.Collapsed,  // 可展开
          'userdata',
          userDataDir
        ));
        items[items.length - 1].tooltip = localize('projectStructure.userData.tooltip');
      }

      // 查找datasets目录，如果存在，创建一个"数据集"节点
      const datasetsDir = path.join(workspacePath, 'datasets');
      if (fs.existsSync(datasetsDir)) {
        // 统计本地数据集数量（每个含 metadata.json 的子目录视为一个数据集）
        const datasetCount = registeredDatasets(datasetsDir).length;

        const datasetsItem = new ProjectItem(
          localize('projectStructure.datasets'),
          vscode.TreeItemCollapsibleState.Collapsed,
          'datasets',
          datasetsDir
        );
        if (datasetCount > 0) {
          datasetsItem.description = groupItemCount(datasetCount);
        }
        datasetsItem.tooltip = localize('projectStructure.datasets.tooltip');
        items.push(datasetsItem);
      }

      // 查找custom目录，如果存在，创建一个"自定义模块"节点
      const customDir = path.join(workspacePath, 'custom');
      if (fs.existsSync(customDir)) {
        // 创建一个"自定义模块"节点，可展开显示子目录
        items.push(new ProjectItem(
          localize('projectStructure.customModules'),
          vscode.TreeItemCollapsibleState.Collapsed,
          'customWorkspace',
          customDir
        ));
        items[items.length - 1].tooltip = localize('projectStructure.customModules.tooltip');
      }

      // 查找presentation目录（分析报告）
      const presentationDir = path.join(workspacePath, 'presentation');
      if (fs.existsSync(presentationDir)) {
        items.push(new ProjectItem(
          localize('projectStructure.presentation'),
          vscode.TreeItemCollapsibleState.Collapsed,
          'presentation',
          presentationDir
        ));
        items[items.length - 1].tooltip = localize('projectStructure.presentation.tooltip');
      }

      // 查找synthesis目录（综合报告）
      const synthesisDir = path.join(workspacePath, 'synthesis');
      if (fs.existsSync(synthesisDir)) {
        const synItem = new ProjectItem(
          localize('projectStructure.synthesis'),
          vscode.TreeItemCollapsibleState.Collapsed,
          'synthesis',
          synthesisDir
        );
        synItem.tooltip = localize('projectStructure.synthesis.tooltip');
        const synReportCount = countSynthesisReports(synthesisDir);
        if (synReportCount > 0) {
          synItem.description = localize(
            'projectStructure.presentationReportsAvailable',
            synReportCount
          );
        }
        items.push(synItem);
      }

      // paper-toolkit 论文工作区
      const paperDir = path.join(workspacePath, 'paper');
      if (fs.existsSync(paperDir)) {
        const paperItem = new ProjectItem(
          localize('projectStructure.paperWorkspace'),
          vscode.TreeItemCollapsibleState.Collapsed,
          'paperWorkspace',
          paperDir
        );
        paperItem.tooltip = localize('projectStructure.paperWorkspace.tooltip');
        paperItem.iconPath = makeThemeIcon('book', 'charts.purple');
        items.push(paperItem);
      }

      // paper-toolkit 分析管线产物
      const analysisDir = path.join(workspacePath, 'analysis');
      if (fs.existsSync(analysisDir)) {
        const analysisItem = new ProjectItem(
          localize('projectStructure.analysisWorkspace'),
          vscode.TreeItemCollapsibleState.Collapsed,
          'analysisWorkspace',
          analysisDir
        );
        analysisItem.tooltip = localize('projectStructure.analysisWorkspace.tooltip');
        analysisItem.iconPath = makeThemeIcon('beaker', 'charts.purple');
        items.push(analysisItem);
      }

      return items;
    }

    // Hypothesis节点的子节点：显示实验和SIM设置
    if (element.type === 'hypothesis') {
      const hypothesisDir = element.directoryPath;
      if (!hypothesisDir) { return []; }

      // 查找该假设下的所有实验目录（experiment_123格式）
      const experimentDirs = this.findDirectories(hypothesisDir, /^experiment_\d+$/);

      const items: ProjectItem[] = [];

      // Show HYPOTHESIS.md as the first child for quick access
      if (element.filePath && fs.existsSync(element.filePath)) {
        const hypItem = new ProjectItem(
          'HYPOTHESIS.md',
          vscode.TreeItemCollapsibleState.None,
          'file',
          element.filePath,
        );
        items.push(hypItem);
      }

      // 为每个实验目录创建节点
      for (const dir of experimentDirs) {
        items.push(this.buildExperimentItem(this.readExperimentRun(dir, workspacePath)));
      }

      // 添加SIM_SETTINGS.json文件节点（如果存在）
      const simSettingsFile = path.join(hypothesisDir, 'SIM_SETTINGS.json');
      if (fs.existsSync(simSettingsFile)) {
        items.push(new ProjectItem(
          localize('projectStructure.simSettings'),  // 显示标签（国际化）
          vscode.TreeItemCollapsibleState.None,  // 文件没有子节点
          'file',
          simSettingsFile
        ));
      }

      return items;
    }

    // Experiment节点的子节点：显示初始化结果和运行结果
    if (element.type === 'experiment') {
      const experimentDir = element.directoryPath;
      if (!experimentDir) { return []; }
      const items: ProjectItem[] = [];

      // Show EXPERIMENT.md as the first child for quick access
      const experimentMdPath = path.join(experimentDir, 'EXPERIMENT.md');
      if (fs.existsSync(experimentMdPath)) {
        items.push(new ProjectItem(
          'EXPERIMENT.md',
          vscode.TreeItemCollapsibleState.None,
          'file',
          experimentMdPath,
        ));
      }

      // 检查init目录（配置文件分组）
      const initDir = path.join(experimentDir, 'init');
      if (fs.existsSync(initDir)) {
        const hasConfig = listDirEntriesSafe(initDir).some(file => safeStatSync(path.join(initDir, file))?.isFile());
        if (hasConfig) {
          // 创建配置文件分组节点
          const configGroup = new ProjectItem(
            isChinese ? '配置文件' : 'Configuration',
            vscode.TreeItemCollapsibleState.Collapsed,
            'experimentInitGroup'
          );
          configGroup.directoryPath = initDir;
          items.push(configGroup);
        }
      }

      const runDir = path.join(experimentDir, 'run');
      if (isLocalResultPath(workspacePath, runDir)) {
        const run = new ProjectItem(localize('projectStructure.singleRun'),
          vscode.TreeItemCollapsibleState.Collapsed, 'experimentRunGroup');
        run.directoryPath = run.runDir = runDir;
        run.hypothesisId = element.hypothesisId;
        run.experimentId = element.experimentId;
        const { status } = this.readExperimentRun(experimentDir, workspacePath);
        run.runState = status === 'batches' ? 'pending' : status;
        if (this.runResultItems(workspacePath, run).length) { items.push(run); }
      }

      const batches = findReplicationBatches(workspacePath, experimentDir);
      if (batches.length === 1) {
        items.push(await this.buildBatchItem(workspacePath, batches[0], element));
      } else if (batches.length > 1) {
        const groups = new ProjectItem(localize('projectStructure.replicationGroups', batches.length),
          vscode.TreeItemCollapsibleState.Collapsed, 'replicationGroups');
        groups.directoryPath = path.join(experimentDir, 'batches');
        groups.hypothesisId = element.hypothesisId;
        groups.experimentId = element.experimentId;
        items.push(groups);
      }
      return items;
    }

    if (element.type === 'replicationGroups' && element.directoryPath) {
      const items: ProjectItem[] = [];
      for (const batch of findReplicationBatches(workspacePath, path.dirname(element.directoryPath))) {
        items.push(await this.buildBatchItem(workspacePath, batch, element));
      }
      return items;
    }

    if (element.type === 'replicationBatch' && element.directoryPath) {
      const batch = element.directoryPath;
      if (!isLocalResultPath(workspacePath, batch)) { return []; }
      const registered = await this.readBatchSummary(workspacePath, element);
      const rows = registered?.seeds;
      const items: ProjectItem[] = [];
      for (const row of rows ?? []) {
        const expandable = row.selected !== undefined || Boolean(row.receipt);
        const item = new ProjectItem(localize('projectStructure.replicationSeed', row.seed),
          expandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None, 'replicationSeed');
        item.seedResult = row;
        item.hypothesisId = element.hypothesisId;
        item.experimentId = element.experimentId;
        if (row.selected !== undefined) {
          item.runDir = path.join(row.slot, 'attempt-' + row.selected);
          item.repetition = { batch: path.basename(batch), seed: row.seed, attempt: row.selected };
          item.directoryPath = item.runDir;
        } else if (row.receipt) {
          item.directoryPath = row.slot;
        }
        this.describeRepetition(item, row, row.attempts.length > 1 || (row.selected ?? 0) > 1 ? row.selected : undefined);
        items.push(item);
      }
      return items;
    }

    // 实验配置文件分组
    if (element.type === 'experimentInitGroup') {
      const initDir = element.directoryPath;
      if (!initDir || !fs.existsSync(initDir)) {
        return [];
      }
      const items: ProjectItem[] = [];
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(initDir, { withFileTypes: true });
      } catch {
        return items;
      }
      for (const entry of entries) {
        const file = entry.name;
        if (shouldHideFsEntry(file) || !shouldShowFileByExt(file)) { continue; }
        const filePath = path.join(initDir, file);
        if (!entry.isFile() && !(entry.isSymbolicLink() && safeStatSync(filePath)?.isFile())) { continue; }
        const item = new ProjectItem(file, vscode.TreeItemCollapsibleState.None, 'file', filePath, entry);
        if (file === 'steps.yaml') {
          item.contextValue = 'yaml stepsYaml';
          item.command = {
            command: 'aiSocialScientist.viewStepsYaml',
            title: localize('extension.openAsset.commandTitle'),
            arguments: [{ filePath }],
          };
        }
        items.push(item);
      }
      return items;
    }

    // 实验运行结果分组
    if (element.type === 'experimentRunGroup' || element.type === 'replicationSeed') {
      const items: ProjectItem[] = [];
      const row = element.seedResult;
      if (row?.receipt && !element.runDir && isLocalResultPath(workspacePath, row.receipt)) {
        items.push(new ProjectItem(path.basename(row.receipt), vscode.TreeItemCollapsibleState.None, 'file', row.receipt));
      }
      items.push(...this.runResultItems(workspacePath, element));
      if (row && element.repetition && row.attempts.length > 1) {
        const history = new ProjectItem(localize('projectStructure.attemptHistory', row.attempts.length - 1),
          vscode.TreeItemCollapsibleState.Collapsed, 'attemptHistory');
        history.seedResult = row;
        history.repetition = element.repetition;
        history.hypothesisId = element.hypothesisId;
        history.experimentId = element.experimentId;
        items.push(history);
      }
      return items;
    }

    if (element.type === 'attemptHistory' && element.seedResult && element.repetition) {
      const items: ProjectItem[] = [];
      const row = element.seedResult;
      for (const attempt of row.attempts) {
        if (attempt === row.selected) { continue; }
        const directory = path.join(row.slot, 'attempt-' + attempt);
        if (!isLocalResultPath(workspacePath, directory)) { continue; }
        const previous = new ProjectItem(localize('projectStructure.replicationAttempt', attempt),
          vscode.TreeItemCollapsibleState.Collapsed, 'experimentRunGroup');
        previous.runDir = previous.directoryPath = directory;
        previous.hypothesisId = element.hypothesisId;
        previous.experimentId = element.experimentId;
        previous.repetition = { ...element.repetition, attempt };
        this.describeRepetition(previous, await readAttempt(workspacePath, directory));
        items.push(previous);
      }
      return items;
    }

    const file = element.filePath;
    switch (element.type) {
      case 'papers': return literatureChildren(workspacePath);
      case 'paper': return file ? literatureDirectoryChildren(file, workspacePath) : [];
      case 'paperPdfGroup':
      case 'paperMdGroup':
      case 'paperJsonGroup': return literatureGroupChildren(element, workspacePath);
      case 'userdata': return listDataEntries(path.join(workspacePath, 'user_data'), workspacePath);
      case 'datasetItem': return element.directoryPath ? listDataEntries(element.directoryPath, workspacePath) : [];
      case 'datasets': return datasetChildren(workspacePath);
      case 'file': return directoryChildren(element, workspacePath);
      case 'customWorkspace': return customWorkspaceChildren(workspacePath);
      case 'presentation': return presentationChildren(workspacePath);
      case 'presentationHypothesis': return file ? hypothesisReportChildren(file, workspacePath) : [];
      case 'analysisPhaseGroup': return file ? buildHypothesisPhaseStepItems(file) : [];
      case 'synthesisPhaseGroup': return file ? synthesisPhaseChildren(file) : [];
      case 'synthesis': return synthesisChildren(workspacePath);
      default: return paperChildren(element);
    }
  }

  /** 单次运行和每个种子的尝试共用同一套结果入口。原始记录由资源管理器提供。 */
  private runResultItems(workspace: string, run: ProjectItem): ProjectItem[] {
    const dir = run.runDir;
    if (!dir || !isLocalResultPath(workspace, dir)) { return []; }
    const items: ProjectItem[] = [];
    const leaf = vscode.TreeItemCollapsibleState.None;
    const folder = vscode.TreeItemCollapsibleState.Collapsed;
    const artifacts = path.join(dir, 'artifacts');
    if (isLocalResultPath(workspace, artifacts)) {
      const entries = listDirEntriesSafe(artifacts).filter(name => {
        const file = path.join(artifacts, name);
        return !shouldHideFsEntry(name) && isLocalResultPath(workspace, file)
          && (safeStatSync(file)?.isDirectory() || shouldShowFileInTreeListing(artifacts, name, workspace));
      });
      if (entries.length) {
        const target = entries.length === 1 ? path.join(artifacts, entries[0]) : artifacts;
        items.push(new ProjectItem(localize('projectStructure.stepResults'),
          safeStatSync(target)?.isDirectory() ? folder : leaf, 'file', target));
      }
    }

    const replayDir = path.join(dir, 'replay');
    if (run.hypothesisId && run.experimentId && isLocalResultPath(workspace, path.join(replayDir, '_schema.json'))) {
      const replay = new ProjectItem(localize('projectStructure.resultsDatabase'), leaf, 'file', replayDir);
      replay.command = {
        command: 'aiSocialScientist.openReplay', title: localize('projectStructure.openReplay'),
        arguments: [{ hypothesisId: run.hypothesisId, experimentId: run.experimentId, filePath: replayDir,
          ...(run.repetition && { repetition: run.repetition }) }],
      };
      replay.hypothesisId = run.hypothesisId;
      replay.experimentId = run.experimentId;
      replay.contextValue = 'replayableDatabase hasReplay';
      items.push(replay);
    }

    // 兼容直接在运行目录写出的问卷、汇总表和图。快照与恢复文件仅在原始目录中展示。
    const runtimeFiles = new Set(['agents', 'artifacts', 'env', 'trace', 'replay', 'input_snapshots',
      'SOCIETY.json', 'SOCIETY_STEP.json', 'LLM_STATS.json', 'run_manifest.json',
      'run_manifest.resume.json', 'pid.json', 'exit.json']);
    for (const name of listDirEntriesSafe(dir).sort()) {
      if (runtimeFiles.has(name) || shouldHideFsEntry(name) || name.startsWith('.')) { continue; }
      const file = path.join(dir, name);
      if (!isLocalResultPath(workspace, file)) { continue; }
      const stat = safeStatSync(file);
      if (stat?.isDirectory() && listDirEntriesSafe(file).some(entry => !shouldHideFsEntry(entry))) {
        items.push(new ProjectItem(name, folder, 'file', file));
      } else if (stat?.isFile() && stat.size <= 50 * 1024 * 1024 && shouldShowUserFacingArtifact(name)) {
        items.push(new ProjectItem(name, leaf, 'file', file));
      }
    }
    if (run.runState !== 'completed' || !items.length) {
      const log = ['console.log', 'stderr.log', 'output.log', 'stdout.log', 'launcher.log']
        .map(name => path.join(dir, name))
        .filter(file => isLocalResultPath(workspace, file) && safeStatSync(file)?.isFile());
      const selected = log.find(file => safeStatSync(file)?.size) ?? log[0];
      if (selected) { items.unshift(new ProjectItem(localize('projectStructure.runLog'), leaf, 'file', selected)); }
      else if (run.repetition && !items.length) {
        const record = ['exit.json', 'pid.json'].map(name => path.join(dir, name)).find(file => isLocalResultPath(workspace, file));
        if (record) { items.push(new ProjectItem(path.basename(record), leaf, 'file', record)); }
      }
    }
    return items;
  }

  private async buildBatchItem(workspacePath: string, batch: string, parent: ProjectItem): Promise<ProjectItem> {
    const cache = this.batchSummaries;
    const summary = await readReplicationBatch(workspacePath, batch);
    const item = new ProjectItem(parent.type === 'replicationGroups' ? path.basename(batch) : localize('projectStructure.replicationBatch', path.basename(batch)),
      summary?.seeds.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      'replicationBatch');
    cache.set(item, { data: summary, timestamp: Date.now() });
    item.directoryPath = batch;
    item.hypothesisId = parent.hypothesisId;
    item.experimentId = parent.experimentId;
    const tooltip: string[] = [];
    if (summary) {
      item.contextValue += ' runnableBatch';
      const counts = new Map<string, number>();
      for (const row of summary.seeds) { counts.set(row.state, (counts.get(row.state) ?? 0) + 1); }
      const progress = [localize('projectStructure.replicationCompleted', counts.get('completed') ?? 0, summary.seeds.length)];
      for (const state of ['failed', 'unknown', 'running', 'awaiting_receipt', 'not_run', 'pending']) {
        if (counts.has(state)) { progress.push(localize('projectStructure.replication.' + state) + ' ' + counts.get(state)); }
      }
      item.description = progress.join(' · ');
      if (summary.temperatures) {
        const { default: base, coder } = summary.temperatures;
        const fallback = localize('projectStructure.providerDefault');
        tooltip.push(localize('projectStructure.requestedTemperature', base ?? fallback));
        if (coder !== base) { tooltip.push(localize('projectStructure.coderTemperature', coder ?? fallback)); }
      }
    } else {
      item.description = localize('projectStructure.replication.invalidPlan');
    }
    item.tooltip = [item.description, ...tooltip, workspaceRelativeTreeTooltip(workspacePath, batch)].join('\n');
    return item;
  }

  private async readBatchSummary(workspace: string, item: ProjectItem): Promise<BatchSummary | undefined> {
    const cache = this.batchSummaries;
    const previous = cache.get(item);
    if (previous && Date.now() - previous.timestamp < this.CACHE_TTL) { return previous.data; }
    const data = await readReplicationBatch(workspace, item.directoryPath!);
    cache.set(item, { data, timestamp: Date.now() });
    return data;
  }

  private describeRepetition(item: ProjectItem, summary: AttemptSummary, attempt?: number): void {
    const details = [localize('projectStructure.replication.' + summary.state)];
    if (attempt !== undefined) { details.push(localize('projectStructure.replicationAttempt', attempt)); }
    item.runState = summary.state;
    if (summary.statusPath) {
      item.runStatusPath = summary.statusPath;
      item.contextValue += ' hasRunStatus';
    }
    item.description = details.join(' · ');
    if (summary.steps !== undefined) { details.push(localize('projectStructure.replicationSteps', summary.steps)); }
    if (summary.seconds !== undefined) { details.push(localize('projectStructure.replicationSeconds', summary.seconds)); }
    if (item.directoryPath) { details.push(item.directoryPath); }
    item.tooltip = details.join('\n');
    const state = summary.state;
    item.iconPath = this.getExperimentStatusIcon(
      state === 'awaiting_receipt' || state === 'not_run' ? 'pending' : state);
  }

  private readExperimentRun(directory: string, workspace: string): ExperimentRun {
    const hasBatches = findReplicationBatches(workspace, directory).length > 0;
    const statusPath = path.join(directory, 'run', 'pid.json');
    if (!fs.existsSync(statusPath)) {
      return { directory, hasBatches, status: hasBatches ? 'batches' : 'pending' };
    }
    try {
      const record = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
      return { directory, hasBatches, status: this.normalizeExperimentStatus(record.status), statusPath };
    } catch {
      return { directory, hasBatches, status: 'unknown' };
    }
  }

  /** 进度列表跨假设展示实验，使用与研究话题下相同的节点操作。 */
  private buildExperimentItem(run: ExperimentRun, showHypothesis = false): ProjectItem {
    const experimentId = path.basename(run.directory).slice('experiment_'.length);
    const hypothesisId = path.basename(path.dirname(run.directory)).slice('hypothesis_'.length);
    const name = `${localize('projectStructure.experiment')} ${experimentId}`;
    const label = showHypothesis ? `${localize('projectStructure.hypothesis')} ${hypothesisId} · ${name}` : name;
    const file = path.join(run.directory, 'EXPERIMENT.md');
    const item = new ProjectItem(label, vscode.TreeItemCollapsibleState.Collapsed, 'experiment',
      fs.existsSync(file) ? file : undefined);
    item.directoryPath = run.directory;
    item.experimentId = experimentId;
    item.hypothesisId = hypothesisId;
    if (safeStatSync(path.join(run.directory, 'run', 'replay', '_schema.json'))?.isFile()) {
      item.contextValue += ' hasReplay';
    }
    const status = this.getExperimentStatusLabel(run.status, isExtensionZh());
    item.description = run.hasBatches && run.status !== 'batches'
      ? localize('projectStructure.singleRunStatus', status) : status;
    item.iconPath = this.getExperimentStatusIcon(run.status);
    if (run.statusPath) {
      item.runStatusPath = run.statusPath;
      item.contextValue += ' hasRunStatus';
    }
    return item;
  }

  private getProjectStats(workspacePath: string): ProjectItem | undefined {
    const groups: Record<typeof overviewStates[number], ExperimentRun[]> = {
      failed: [], unknown: [], running: [], pending: [], batches: [],
    };
    let completed = 0;
    let singleRuns = 0;
    let batchExperiments = 0;
    for (const hypothesis of this.findDirectories(workspacePath, /^hypothesis_\d+$/)) {
      for (const directory of this.findDirectories(hypothesis, /^experiment_\d+$/)) {
        const run = this.readExperimentRun(directory, workspacePath);
        if (run.status !== 'batches') { singleRuns++; }
        if (run.hasBatches) { batchExperiments++; }
        if (run.status === 'completed') {
          completed++;
          if (run.hasBatches) { groups.batches.push(run); }
        } else { groups[run.status].push(run); }
      }
    }
    if (!singleRuns && !batchExperiments) { return undefined; }
    const active = overviewStates.filter(status => groups[status].length > 0);
    const item = new ProjectItem(localize('projectStructure.experimentStats.label'),
      active.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      'projectStats');
    const progress: string[] = [];
    if (singleRuns) {
      const done = localize('projectStructure.experimentStats.done', completed, singleRuns);
      progress.push(batchExperiments ? localize('projectStructure.singleRunStatus', done) : done);
    }
    for (const status of active) {
      if (status !== 'batches') { progress.push(`${this.getExperimentStatusLabel(status, isExtensionZh())} ${groups[status].length}`); }
    }
    if (batchExperiments) { progress.push(localize('projectStructure.batchExperimentCount', batchExperiments)); }
    item.description = progress.slice(0, 2).join(' · ');
    item.tooltip = progress.join('\n');
    item.iconPath = this.getExperimentStatusIcon(active[0] ?? 'completed');
    item.unfinishedRuns = active.flatMap(status => groups[status]);
    return item;
  }

  private normalizeExperimentStatus(status: unknown): ExperimentStatus {
    if (typeof status !== 'string') {
      return 'unknown';
    }
    const normalized = status.trim().toLowerCase();
    if (normalized === 'completed' || normalized === 'running' || normalized === 'failed') {
      return normalized;
    }
    if (normalized === 'pending' || normalized === 'queued' || normalized === 'created') {
      return 'pending';
    }
    return 'unknown';
  }

  private getExperimentStatusIcon(status: ExperimentStatus): vscode.ThemeIcon {
    switch (status) {
      case 'completed':
        return makeThemeIcon('pass-filled', 'charts.green');
      case 'batches':
        return makeThemeIcon('layers', 'charts.blue');
      case 'running':
        return makeThemeIcon('sync', 'charts.yellow');
      case 'failed':
        return makeThemeIcon('error', 'charts.red');
      case 'pending':
        return makeThemeIcon('clock', 'descriptionForeground');
      default:
        return makeThemeIcon('question', 'descriptionForeground');
    }
  }

  private getExperimentStatusLabel(
    status: ExperimentStatus,
    isChinese: boolean
  ): string {
    if (status === 'batches') { return localize('projectStructure.batchExperiments'); }
    if (isChinese) {
      if (status === 'completed') { return '已完成'; }
      if (status === 'running') { return '运行中'; }
      if (status === 'failed') { return '失败'; }
      if (status === 'pending') { return '待运行'; }
      return '未知';
    }
    if (status === 'completed') { return 'completed'; }
    if (status === 'running') { return 'running'; }
    if (status === 'failed') { return 'failed'; }
    if (status === 'pending') { return 'pending'; }
    return 'unknown';
  }

  /**
   * 查找符合模式的目录
   *
   * 辅助方法，用于查找符合特定命名模式的目录。
   * 例如：查找所有hypothesis_12345格式的目录。
   *
   * @param parentDir - 父目录路径
   * @param pattern - 正则表达式，用于匹配目录名
   * @returns 匹配的目录路径数组（已排序）
   */
  private findDirectories(parentDir: string, pattern: RegExp): string[] {
    // 如果父目录不存在，返回空数组
    if (!fs.existsSync(parentDir)) {
      return [];
    }

    // 读取目录内容，忽略mineru_output文件夹
    return fs.readdirSync(parentDir)
      .filter(name => {
        // 忽略mineru_output文件夹
        if (name === 'mineru_output') {
          return false;
        }
        const fullPath = path.join(parentDir, name);
        // 检查是否为目录且名称匹配正则表达式
        return pattern.test(name) && safeStatSync(fullPath)?.isDirectory();
      })
      .map(name => path.join(parentDir, name))  // 转换为完整路径
      .sort();  // 排序，确保顺序一致
  }

  /**
   * 初始化研究项目
   *
   * 创建一个新的研究项目，包括：
   * 1. 创建TOPIC.md文件
   * 2. 创建papers目录
   *
   * 这个方法通常由命令调用（如"Initialize Research Project"命令）。
   *
   * @param topic - 研究话题的标题
   */
  async initProject(topic: string): Promise<boolean> {
    // 获取工作区文件夹
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showErrorMessage(localize('projectStructure.noWorkspace'));
      return false;
    }

    // init() 是幂等的，所有写入都有 existsSync 守卫，直接执行

    try {
      // 使用进度提示显示初始化过程
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: localize('workspaceInit.initializing'),
          cancellable: false,
        },
        async (progress) => {
          // 使用本地 WorkspaceManager 初始化，传递 progress 对象
          return await this.workspaceManager.init({ topic, progress });
        }
      );

      if (result.success) {
        vscode.window.showInformationMessage(localize('workspaceInit.success', topic));
      } else {
        // 失败时显示错误消息
        vscode.window.showErrorMessage(result.message);
      }
      return result.success;
    } catch (error: any) {
      // 异常时也显示错误消息
      vscode.window.showErrorMessage(localize('projectStructure.initWorkspace.failed', error.message || error));
      return false;
    } finally {
      this.refresh();
    }
  }

  /**
   * 扫描自定义模块（供后续树节点或 API 集成使用）
   */
  async scanCustomModules(): Promise<void> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showErrorMessage(localize('customModules.noWorkspace'));
      return;
    }

    const workspacePath = workspaceFolder.uri.fsPath;

    try {
      const response = await this.apiClient.scanCustomModules({
        workspace_path: workspacePath
      });

      if (response.success) {
        const listResponse = await this.apiClient.listCustomModules();

        if (listResponse.success) {
          this.customModulesCache.agents = listResponse.agents.filter(a => a.is_custom);
          this.customModulesCache.envs = listResponse.envs.filter(e => e.is_custom);

          this.log(`Custom modules scan completed: ${this.customModulesCache.agents.length} agents, ${this.customModulesCache.envs.length} envs`);
          this.refresh();
        }
      } else {
        vscode.window.showErrorMessage(localize('customModules.scanFailed', response.message || 'Unknown error'));
      }
    } catch (error: any) {
      this.log(`Scan custom modules failed: ${error}`);
      vscode.window.showErrorMessage(localize('customModules.scanFailed', error.message || error));
    }
  }

  /**
   * 测试自定义模块
   */
  async testCustomModules(): Promise<void> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showErrorMessage(localize('customModules.noWorkspace'));
      return;
    }

    const workspacePath = workspaceFolder.uri.fsPath;

    try {
      vscode.window.showInformationMessage(localize('customModules.testing'));

      const response = await this.apiClient.testCustomModules({
        workspace_path: workspacePath
      });

      if (response.success) {
        vscode.window.showInformationMessage(
          localize('customModules.testSuccess')
        );

        // 如果有测试输出，显示在输出通道
        if (response.test_output) {
          this.outputChannel.show();
          this.outputChannel.appendLine('=== Custom Modules Test Output ===');
          this.outputChannel.appendLine(response.test_output);
        }
      } else {
        vscode.window.showErrorMessage(
          localize('customModules.testFailed', response.error || 'Unknown error')
        );
      }
    } catch (error: any) {
      this.log(`Test custom modules failed: ${error}`);
      vscode.window.showErrorMessage(localize('customModules.testFailed', error.message || error));
    }
  }

  /**
   * 检查工作区目录结构健康状态
   * @returns 工作区健康状态信息
   */
  checkWorkspaceHealth(workspacePath: string): {
    isHealthy: boolean;
    missingItems: string[];
    issues: string[];
  } {
    const missingItems: string[] = [];
    const issues: string[] = [];

    // 必需的目录
    const requiredDirs = [
      'papers',
      'user_data',
      'datasets',
      'custom',
      'custom/agents',
      'custom/envs',
      '.agentsociety',
      '.claude',
      '.claude/skills'
    ];

    // 必需的文件
    const requiredFiles = [
      'TOPIC.md',
      'CLAUDE.md',
      'AGENTS.md',
      '.env',
      'papers/literature_index.json',
      '.agentsociety/prefill_params.json'
    ];

    // 检查目录
    for (const dir of requiredDirs) {
      const dirPath = path.join(workspacePath, dir);
      if (!fs.existsSync(dirPath)) {
        missingItems.push(`${dir}/`);
      }
    }

    // 检查文件
    for (const file of requiredFiles) {
      const filePath = path.join(workspacePath, file);
      if (!fs.existsSync(filePath)) {
        missingItems.push(file);
      }
    }

    // 检查custom目录中是否有示例文件（仅作为警告）
    const customAgentsDir = path.join(workspacePath, 'custom', 'agents');
    if (fs.existsSync(customAgentsDir)) {
      const agents = fs.readdirSync(customAgentsDir);
      if (agents.length === 0 || agents.every(f => f.startsWith('__') || f === 'examples')) {
        issues.push('custom/agents/ 目录为空或只有示例文件');
      }
    }

    return {
      isHealthy: missingItems.length === 0,
      missingItems,
      issues
    };
  }

  /**
   * 修复工作区目录结构
   */
  async fixWorkspace(): Promise<void> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showErrorMessage(localize('customModules.noWorkspace'));
      return;
    }

    const workspacePath = workspaceFolder.uri.fsPath;
    const health = this.checkWorkspaceHealth(workspacePath);

    if (health.isHealthy) {
      vscode.window.showInformationMessage(localize('workspaceFix.healthy'));
      return;
    }

    try {
      const result = await this.workspaceManager.init({ topic: 'Fix Workspace' });

      if (result.success) {
        this.log(`Workspace fixed: created ${result.filesCreated?.length || 0} items`);
        this.refresh();
      } else {
        vscode.window.showErrorMessage(localize('workspaceFix.failed', result.message));
      }
    } catch (error: any) {
      this.log(`Fix workspace failed: ${error}`);
      vscode.window.showErrorMessage(localize('workspaceFix.failed', error.message || error));
    }
  }

  /**
   * Update extension-bundled skills by re-syncing to workspace .claude/skills/
   * AgentSociety skills (incl. analysis support under agentsociety-analysis/support/) and Office skills.
   */
  syncBundledClaudeSkillToWorkspace(skillName: string): { success: boolean; message: string } {
    return this.workspaceManager.syncSingleBundledSkill(skillName);
  }

  /**
   * Expose the BundledSkillManager so the skill marketplace webview / commands
   * can snapshot and sync built-in skills without re-creating the manager.
   */
  getBundledSkillManager() {
    return this.workspaceManager.getBundledSkillManager();
  }

  getWorkspaceManager() {
    return this.workspaceManager;
  }

  async updateExtensionSkills(): Promise<void> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      vscode.window.showErrorMessage(localize('projectStructure.noWorkspace'));
      return;
    }

    this.batchOperationInProgress = true;
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: localize('projectStructure.updateSkills.sync'),
        },
        async () => {
          const result = this.workspaceManager.syncClaudeCodeResources();
          if (!result.success) { throw new Error(result.message); }
          this.log(`Synchronized ${result.synced.length} workspace resources`);
        }
      );
    } catch (error: any) {
      const errorMessage = localize('projectStructure.updateSkills.failed', error.message || error);
      this.outputChannel.appendLine(`[updateExtensionSkills] Error: ${error.stack || error}`);

      // Offer to view output for debugging
      const viewOutput = await vscode.window.showErrorMessage(
        errorMessage,
        localize('projectStructure.updateSkills.viewOutput'),
        localize('projectStructure.updateSkills.close')
      );

      if (viewOutput === localize('projectStructure.updateSkills.viewOutput')) {
        this.workspaceManager.showOutput();
      }
    } finally {
      // 结束批量操作模式，恢复文件监视器的自动刷新
      this.batchOperationInProgress = false;

      // 批量操作完成后，手动触发一次刷新以显示所有更改
      this.refresh();
    }
  }

  /**
   * 打开 Skill 文档（SKILL.md）
   *
   * 对于内置 skill，文件路径在 Python 包内，前端无法直接访问，
   * 因此需要通过 API 获取内容并创建临时文件显示。
   * 对于自定义 skill，直接打开工作区中的文件。
   *
   * @param skillName - Skill 名称
   * @param skillPath - Skill 目录路径
   * @param isBuiltin - 是否为内置 skill
   */
  async openAgentSkillDoc(
    skillName: string,
    skillPath: string,
    isBuiltin: boolean,
    skillId?: string
  ): Promise<void> {
    // 对于内置 skill，始终通过 API 获取内容（路径在 Python 包内，前端无法直接访问）
    if (isBuiltin) {
      await this._openBuiltinSkillDoc(skillName, skillId ?? `built-in@${skillName}`);
      return;
    }

    // 对于自定义 skill，尝试直接打开文件
    const skillMdPath = path.join(skillPath, 'SKILL.md');
    if (fs.existsSync(skillMdPath) && fs.statSync(skillMdPath).isFile()) {
      const uri = vscode.Uri.file(skillMdPath);
      await vscode.commands.executeCommand('markdown.showPreview', uri);
      return;
    }

    // 如果文件不存在，也尝试通过 API 获取
    await this._openBuiltinSkillDoc(skillName, skillId ?? `custom@${skillName}`);
  }

  /**
   * 通过 API 获取 skill 文档内容并显示
   */
  private async _openBuiltinSkillDoc(skillName: string, skillId: string): Promise<void> {
    try {
      const response = await this.apiClient.getAgentSkillInfo(skillId);
      if (response.success && response.skill_md && response.skill_md.trim()) {
        // 创建临时文件显示内容
        const tempDir = path.join(this.context.globalStorageUri.fsPath, 'skill-docs');
        if (!fs.existsSync(tempDir)) {
          fs.mkdirSync(tempDir, { recursive: true });
        }

        const tempFilePath = path.join(tempDir, `${skillName}.md`);
        fs.writeFileSync(tempFilePath, response.skill_md, 'utf-8');

        const uri = vscode.Uri.file(tempFilePath);
        await vscode.commands.executeCommand('markdown.showPreview', uri);
      } else {
        vscode.window.showWarningMessage(localize('extension.skill.noDoc', skillName));
      }
    } catch (error: any) {
      vscode.window.showErrorMessage(localize('extension.skill.openDocFailed'));
    }
  }
}
