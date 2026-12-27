/** 项目树节点的图标、菜单上下文、点击动作和提示。 */

import * as vscode from 'vscode';
import * as path from 'path';
import type * as fs from 'fs';
import { localize, isExtensionZh } from '../i18n';
import type { ReplayRepetition } from '../replayWebviewProvider';
import type { AttemptSummary, SeedResult } from '../replicationTree';
import { REPORT_IMAGE_EXT, safeStatSync, workspaceRelativePosix } from './fileRules';

type ProjectItemType =
  | 'initWorkspace' | 'configureEnv' | 'fixWorkspace' | 'aiChat' | 'topic'
  | 'hypothesis' | 'experiment' | 'paper' | 'file' | 'papers'
  | 'userdata' | 'prefillParams' | 'prefillParamsGroup' | 'prefillParamsEnv' | 'prefillParamsAgent'
  | 'settings' | 'custom' | 'customScan' | 'customTest' | 'customClean'
  | 'customAgentItem' | 'customEnvItem' | 'customAgentsGroup' | 'customEnvsGroup' | 'customWorkspace'
  | 'presentation' | 'presentationHypothesis' | 'presentationExperiment' | 'synthesis' | 'analysisPhaseGroup'
  | 'analysisPhaseStep' | 'synthesisPhaseGroup' | 'reportHtml' | 'reportMd' | 'skillManagement'
  | 'datasets' | 'datasetItem' | 'paperPdfGroup' | 'paperMdGroup' | 'paperJsonGroup'
  | 'experimentInitGroup' | 'experimentRunGroup' | 'replicationGroups' | 'replicationBatch' | 'replicationSeed'
  | 'attemptHistory' | 'projectStats' | 'paperWorkspace' | 'paperSections' | 'paperFigures'
  | 'paperFigureSpecs' | 'paperTables' | 'paperTableSpecs' | 'paperCompileRuns' | 'paperCompileRun'
  | 'paperReviews' | 'paperReviewRound' | 'paperReviewer' | 'paperLit' | 'paperArtifact'
  | 'analysisWorkspace' | 'analysisHypothesis' | 'analysisExperiment' | 'analysisEda';

const iconMap: { [key: string]: string } = {
  'initWorkspace': 'add',      // 加号图标，初始化工作区
  'configureEnv': 'gear',      // 齿轮图标，配置环境变量
  'fixWorkspace': 'tools',     // 工具图标，修复工作区
  'aiChat': 'comment-discussion',  // 聊天气泡图标，AI Chat
  'topic': 'book',           // 书籍图标，表示研究话题
  'hypothesis': 'lightbulb',  // 灯泡图标，表示假设
  'experiment': 'beaker',     // 烧杯图标，表示实验
  'papers': 'library', // 文献库
  'userdata': 'database', // 用户数据（持久化存储）
  'datasets': 'table', // 数据集（与用户数据的 database 区分）
  'datasetItem': 'folder', // 单个数据集目录
  'prefillParams': 'settings', // 设置图标，表示预填充参数
  'prefillParamsGroup': 'server-environment', // 环境与智能体：运行环境/工作负荷
  'prefillParamsEnv': 'symbol-namespace', // 命名空间图标，表示环境模块预置参数
  'prefillParamsAgent': 'symbol-interface', // 接口图标，表示智能体类预置参数
  'settings': 'gear', // 齿轮设置图标，表示配置设置
  'custom': 'extensions', // 自定义模块 / 插件扩展
  'customWorkspace': 'library', // custom/ 根：研究扩展资产
  'customScan': 'search', // 搜索图标，扫描
  'customTest': 'debug-start', // 播放图标，测试
  'customAgentItem': 'hubot',
  'customEnvItem': 'server-environment',
  'customAgentsGroup': 'folder', // Agents组图标
  'customEnvsGroup': 'folder', // Envs组图标
  'presentation': 'graph-line', // 分析报告（图表/结果展示）
  'presentationHypothesis': 'folder', // 假设文件夹
  'presentationExperiment': 'folder', // 实验文件夹
  'analysisPhaseGroup': 'list-tree',
  'analysisPhaseStep': 'circle-filled',
  'synthesisPhaseGroup': 'list-tree',
  'synthesis': 'notebook', // 综合报告（汇总文档）
  'reportHtml': 'file-code', // HTML 报告图标
  'reportMd': 'markdown', // Markdown 报告图标
  'skillManagement': 'extensions', // 技能管理（打开面板）
  'paperPdfGroup': 'file-pdf',
  'paperMdGroup': 'markdown',
  'paperJsonGroup': 'list-tree',
  'experimentInitGroup': 'settings-gear', // 实验配置文件组
  'replicationGroups': 'folder',
  'replicationBatch': 'layers',
  'replicationSeed': 'symbol-number',
  'attemptHistory': 'history',
  'experimentRunGroup': 'graph-line', // 实验运行结果组
  'projectStats': 'graph', // 项目统计概览
  'paperWorkspace': 'file-text',
  'paperSections': 'symbol-file',
  'paperFigures': 'file-media',
  'paperFigureSpecs': 'symbol-file',
  'paperTables': 'table',
  'paperTableSpecs': 'symbol-file',
  'paperCompileRuns': 'output',
  'paperCompileRun': 'file-pdf',
  'paperReviews': 'feedback',
  'paperReviewRound': 'comment-discussion',
  'paperReviewer': 'person',
  'paperLit': 'search',
  'paperArtifact': 'file',
  'analysisWorkspace': 'beaker',
  'analysisHypothesis': 'lightbulb',
  'analysisExperiment': 'flame',
  'analysisEda': 'graph',
};

const nodeColors: Record<string, string> = {
  skillManagement: 'charts.blue', experiment: 'charts.blue', projectStats: 'charts.blue',
  prefillParamsGroup: 'charts.blue', customWorkspace: 'charts.purple', customAgentItem: 'charts.blue',
  customEnvItem: 'charts.orange', paperPdfGroup: 'charts.red', paperJsonGroup: 'charts.blue',
  papers: 'charts.purple', userdata: 'charts.blue', datasets: 'charts.green',
};

const fileIcons: Record<string, string> = {
  pdf: 'file-pdf', md: 'markdown', markdown: 'markdown', json: 'json', jsonl: 'json',
  py: 'python', yaml: 'code', yml: 'code', toml: 'code', html: 'browser', htm: 'browser',
  csv: 'table', tsv: 'table', db: 'database', sqlite: 'database', log: 'output',
  tex: 'file-code', bib: 'library', cfg: 'settings-gear', conf: 'settings-gear',
};

export const overviewStates = ['failed', 'unknown', 'running', 'pending', 'batches'] as const;
export type ExperimentStatus = typeof overviewStates[number] | 'completed';

export interface ExperimentRun {
  hasBatches: boolean;
  directory: string;
  status: ExperimentStatus;
  statusPath?: string;
}

export function makeThemeIcon(id: string, colorId?: string): vscode.ThemeIcon {
  return new vscode.ThemeIcon(id, colorId ? new vscode.ThemeColor(colorId) : undefined);
}

export function groupItemCount(n: number): string {
  return n === 1 && !isExtensionZh() ? '1 item' : localize('projectStructure.groupItemCount', n);
}

export function workspaceRelativeTreeTooltip(workspaceRoot: string, absolutePath: string): string {
  const rel = workspaceRelativePosix(workspaceRoot, absolutePath);
  if (rel === absolutePath) {
    return rel;
  }
  return localize('projectStructure.treeItem.pathHint', rel);
}

/** 保存文献分组快照，展开时复用已扫描的文件。 */
export interface LiteratureFile {
  name: string;
  path: string;
}

/**
 * ProjectItem - 项目树视图中的单个节点
 *
 * 继承自 vscode.TreeItem，这是VSCode树形视图的基础类。
 * 每个节点可以显示标签、图标，并且可以展开/折叠。
 */
export class ProjectItem extends vscode.TreeItem {
  // Additional properties for experiment context
  public hypothesisId?: string;
  public experimentId?: string;
  /** 假设或实验分组的目录，与可选的 Markdown 说明文件分别记录。 */
  public directoryPath?: string;
  public runStatusPath?: string;
  public runDir?: string;
  public seedResult?: SeedResult;
  public runState?: AttemptSummary['state'];
  public repetition?: ReplayRepetition;
  public unfinishedRuns?: ExperimentRun[];
  public fileList?: LiteratureFile[];
  // Custom module properties
  public isCustom?: boolean;
  public moduleType?: string;
  public className?: string;

  /**
   * 构造函数
   * @param label - 节点显示的文本标签
   * @param collapsibleState - 节点的折叠状态：
   *   - Collapsed: 可以展开（有子节点）
   *   - Expanded: 已展开
   *   - None: 没有子节点，不能展开
   * @param type - 节点类型，用于区分不同类型的项目项（用于上下文菜单等）
   * @param filePath - 可选的文件路径，如果提供，点击节点会打开该文件
   */
  constructor(
    public readonly label: string,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly type: ProjectItemType,
    public readonly filePath?: string,
    entry?: Pick<fs.Dirent, 'isDirectory'>
  ) {
    // 调用父类构造函数，初始化树节点
    super(label, collapsibleState);

    // tooltip: 鼠标悬停时显示的提示信息
    this.tooltip = filePath || label;

    const suffix = filePath ? path.extname(filePath).slice(1).toLowerCase() : '';
    const needsFileType = type === 'file' || type === 'paper' || suffix === 'csv' || suffix === 'tsv';
    const isDirectoryPath = entry?.isDirectory() ?? Boolean(filePath && needsFileType && safeStatSync(filePath)?.isDirectory());
    const ext = isDirectoryPath ? '' : suffix;

    // 检查是否为 markdown 文件（用于后续的 contextValue 和命令设置）
    const isMarkdown = ext === 'md' || ext === 'markdown';

    // 检查是否为 JSON 文件
    const isJson = ext === 'json' || ext === 'jsonl';

    // 检查是否为 YAML 文件
    const isYaml = ext === 'yaml' || ext === 'yml';

    const underPapers =
      !!filePath && filePath.replace(/\\/g, '/').toLowerCase().includes('/papers/');

    if (type === 'paperReviewRound' || type === 'paperReviewer') {
      this.contextValue = type;
    } else if (type === 'papers') {
      this.contextValue = 'papers literatureRoot';
    } else if (type === 'paper' && filePath && underPapers) {
      if (isDirectoryPath) {
        this.contextValue = 'paperFolder';
      } else if (path.basename(filePath).toLowerCase() === 'literature_index.json') {
        this.contextValue = 'literatureIndex json';
      } else if (path.basename(filePath).toLowerCase() === 'library.bib') {
        this.contextValue = 'literatureBib';
      } else if (isMarkdown) {
        this.contextValue = 'literatureFile markdown';
      } else if (isJson) {
        this.contextValue = 'literatureFile json';
      } else {
        this.contextValue = ext === 'pdf' ? 'literatureFile pdf' : 'literatureFile';
      }
    } else if (isMarkdown) {
      this.contextValue = `${type} markdown`;
    } else if (isJson) {
      this.contextValue = `${type} json`;
    } else if (isYaml) {
      this.contextValue = `${type} yaml`;
    } else if (ext === 'pdf') {
      this.contextValue = `${type} pdf`;
    } else if (ext === 'html' || ext === 'htm') {
      this.contextValue = `${type} html`;
    } else if (ext === 'tex' || ext === 'bib') {
      this.contextValue = `${type} tex`;
    } else {
      this.contextValue = type;
    }

    if (filePath && !isDirectoryPath && (ext === 'csv' || ext === 'tsv')) {
      this.contextValue = `${this.contextValue} tabular`.trim();
    }

    const fileNode = type === 'paper' || type === 'file' || type === 'paperArtifact';
    if (fileNode && filePath && !isDirectoryPath && REPORT_IMAGE_EXT.test(filePath)) {
      this.resourceUri = vscode.Uri.file(filePath);
    } else if (fileNode) {
      this.iconPath = makeThemeIcon(isDirectoryPath ? 'folder' : fileIcons[ext] || 'file-text');
    } else {
      this.iconPath = makeThemeIcon(iconMap[type] || 'file', nodeColors[type]);
    }

    // 如果提供了文件路径，设置点击命令
    // 当用户点击这个节点时，会执行相应的命令打开文件
    // 注意：可展开的目录节点不应设置 command，否则点击会执行命令而非展开
    const isHarnessStatusNode =
      type === 'analysisPhaseStep' ||
      type === 'analysisPhaseGroup' ||
      type === 'synthesisPhaseGroup';

    if (type === 'paperReviewRound' || type === 'paperReviewer') {
      this.command = {
        command: 'aiSocialScientist.viewPaperReview',
        title: localize('extension.viewPaperReview.commandTitle'),
        arguments: [filePath]
      };
    } else if (filePath && collapsibleState === vscode.TreeItemCollapsibleState.None && !isDirectoryPath && !isHarnessStatusNode) {
      if (type === 'reportHtml' || ext === 'html' || ext === 'htm') {
        this.command = {
          command: 'aiSocialScientist.openHtmlReport',
          title: localize('extension.openAsset.commandTitle'),
          arguments: [vscode.Uri.file(filePath)]
        };
      } else if (isMarkdown) {
        // Markdown 文件默认以预览模式打开
        this.command = {
          command: 'markdown.showPreview',  // VSCode内置命令：预览 Markdown 文件
          title: localize('extension.openAsset.commandTitle'),
          arguments: [vscode.Uri.file(filePath)]  // 传递文件URI作为参数
        };
      } else if (isJson) {
        // JSON 文件：检查是否有专门的自定义编辑器
        const fileName = path.basename(filePath);
        const parentDir = path.basename(path.dirname(filePath));
        const hasCustomEditor =
          fileName === 'SIM_SETTINGS.json' ||
          (fileName === 'init_config.json' && parentDir === 'init');

        if (hasCustomEditor) {
          // 有自定义编辑器的配置文件：让 VSCode 自动选择对应插件编辑器。
          this.command = {
            command: 'vscode.open',
            title: localize('extension.openDocument.commandTitle'),
            arguments: [vscode.Uri.file(filePath)]
          };
        } else {
          // 其他 JSON 文件（含 paper/analysis）：使用通用可视化查看器
          this.command = {
            command: 'aiSocialScientist.viewJsonFile',
            title: localize('extension.openAsset.commandTitle'),
            arguments: [filePath]
          };
        }
      } else if (isYaml) {
        // YAML 文件：使用通用可视化查看器
        this.command = {
          command: 'aiSocialScientist.viewYamlFile',
          title: localize('extension.openAsset.commandTitle'),
          arguments: [filePath]
        };
      } else if (ext === 'csv' || ext === 'tsv') {
        this.command = {
          command: 'aiSocialScientist.viewCsvFile',
          title: localize('extension.viewCsv.commandTitle'),
          arguments: [filePath]
        };
      } else if (ext === 'pdf') {
        this.command = {
          command: 'aiSocialScientist.openPdfPreview',
          title: localize('extension.openAsset.commandTitle'),
          arguments: [filePath]
        };
      } else {
        this.command = {
          command: 'vscode.open',
          title: localize('extension.openDocument.commandTitle'),
          arguments: [vscode.Uri.file(filePath)]
        };
      }
    } else if (type === 'prefillParamsGroup') {
      // 环境与智能体节点：点击时打开统一的管理界面
      this.command = {
        command: 'agentsociety.viewPrefillParams',
        title: localize('prefillParams.title'),
      };
    } else if (type === 'settings') {
      // 配置设置节点：点击时打开配置页（而非 VS Code 设置）
      this.command = {
        command: 'aiSocialScientist.openConfigPage',
        title: localize('projectStructure.settings')
      };
    }
  }
}
