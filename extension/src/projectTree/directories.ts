/** 按目录类型展开用户数据、数据集、自定义组件和分析产物。 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { localize } from '../i18n';
import { isLocalResultPath } from '../replicationTree';
import {
  customSkillRoot, fileOrder, isAgentSkillDirectory, isAnalysisChartsDirectory,
  isUnderUserArtifactTree, listDirEntriesSafe, registeredDatasets, REPORT_IMAGE_EXT, safeStatSync, shouldHideFsEntry,
  shouldShowDirectoryInTree, shouldShowFileByExt, shouldShowFileInTreeListing, shouldShowUserFacingArtifact,
  workspaceRelativePosix,
} from './fileRules';
import { makeThemeIcon, ProjectItem, workspaceRelativeTreeTooltip } from './item';

function chartCategory(fileName: string): 'image' | 'table' | 'meta' | 'other' {
  if (REPORT_IMAGE_EXT.test(fileName)) { return 'image'; }
  switch (path.extname(fileName).toLowerCase()) {
    case '.csv':
    case '.tsv': return 'table';
    case '.json': return 'meta';
    default: return 'other';
  }
}

const chartDescriptions = {
  image: 'projectStructure.chartsCategory.image',
  table: 'projectStructure.chartsCategory.table',
  meta: 'projectStructure.chartsCategory.meta',
};

export function listDataEntries(dir: string, workspace: string): ProjectItem[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const folders: ProjectItem[] = [];
  const files: ProjectItem[] = [];
  for (const entry of entries) {
    if (shouldHideFsEntry(entry.name)) { continue; }
    const file = path.join(dir, entry.name);
    const kind = entry.isSymbolicLink() ? safeStatSync(file) : entry;
    if (!kind || (!kind.isDirectory() && !(kind.isFile() && shouldShowFileByExt(entry.name)))) { continue; }
    const state = kind.isDirectory() ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
    const item = new ProjectItem(entry.name, state, 'file', file, kind);
    item.tooltip = workspaceRelativeTreeTooltip(workspace, file);
    (kind.isDirectory() ? folders : files).push(item);
  }
  const byName = (a: ProjectItem, b: ProjectItem) => fileOrder.compare(a.label, b.label);
  return folders.sort(byName).concat(files.sort(byName));
}

function getCustomWorkspaceDirIcon(dirName: string): vscode.ThemeIcon | undefined {
  const normalized = dirName.trim().toLowerCase();
  if (normalized === 'agents') {
    return makeThemeIcon('hubot', 'charts.blue');
  }
  if (normalized === 'envs') {
    return makeThemeIcon('server-environment', 'charts.orange');
  }
  if (normalized === 'skills') {
    return makeThemeIcon('wand', 'charts.green');
  }
  return undefined;
}

export function datasetChildren(workspacePath: string): ProjectItem[] {
  const datasetsDir = path.join(workspacePath, 'datasets');
  const items: ProjectItem[] = [];
  for (const entry of registeredDatasets(datasetsDir)) {
    const fullPath = path.join(datasetsDir, entry);
    const metadataPath = path.join(fullPath, 'metadata.json');
    // 读取 metadata.json 获取友好名称
    let displayName = entry;
    let description = '';
    try {
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
      if (metadata.name) { displayName = metadata.name; }
      if (metadata.description) { description = metadata.description; }
      if (metadata.version) { displayName += ` (${metadata.version})`; }
    } catch {
      // metadata 解析失败，使用目录名
    }

    const item = new ProjectItem(
      displayName,
      vscode.TreeItemCollapsibleState.Collapsed,
      'datasetItem'
    );
    item.tooltip = description || entry;
    item.directoryPath = fullPath;
    items.push(item);
  }

  return items;
}

export function directoryChildren(element: ProjectItem, workspacePath: string): ProjectItem[] {
  const filePath = element.filePath;
  if (!filePath) { return []; }
  if (/^(user_data|datasets)\//.test(workspaceRelativePosix(workspacePath, filePath))) {
    return listDataEntries(filePath, workspacePath);
  }
  if (!safeStatSync(filePath)?.isDirectory()) { return []; }

  const items: ProjectItem[] = [];
  const chartsDir = isAnalysisChartsDirectory(filePath);
  const showArtifacts = chartsDir || isUnderUserArtifactTree(filePath);
  const charts: Record<ReturnType<typeof chartCategory>, ProjectItem[]> | undefined =
    chartsDir ? { image: [], table: [], meta: [], other: [] } : undefined;
  const entries = listDirEntriesSafe(filePath, charts ? (a, b) => a.localeCompare(b) : fileOrder.compare)
    .filter(entry => !shouldHideFsEntry(entry));

  for (const entry of entries) {
    const fullPath = path.join(filePath, entry);
    if (element.repetition && !isLocalResultPath(workspacePath, fullPath)) { continue; }
    const stat = safeStatSync(fullPath);
    if (!stat) {
      continue;
    }

    if (stat.isFile()) {
      const allowFile = showArtifacts
        ? shouldShowUserFacingArtifact(entry)
        : shouldShowFileInTreeListing(filePath, entry, workspacePath);
      if (!allowFile) {
        continue;
      }
      const fileItem = new ProjectItem(
        entry,
        vscode.TreeItemCollapsibleState.None,
        'file',
        fullPath,
        stat,
      );
      fileItem.tooltip = workspaceRelativeTreeTooltip(workspacePath, fullPath);
      if (charts) {
        const category = chartCategory(entry);
        if (category !== 'other') { fileItem.description = localize(chartDescriptions[category]); }
        charts[category].push(fileItem);
      } else {
        items.push(fileItem);
      }
    } else if (stat.isDirectory()) {
      if (!shouldShowDirectoryInTree(filePath, entry, workspacePath)) {
        continue;
      }
      const dirItem = new ProjectItem(
        entry,
        vscode.TreeItemCollapsibleState.Collapsed,
        'file',
        fullPath,
        stat,
      );
      dirItem.tooltip = workspaceRelativeTreeTooltip(workspacePath, fullPath);
      if (customSkillRoot(workspacePath, filePath)) {
        dirItem.iconPath = makeThemeIcon('folder', 'charts.blue');
      } else if (isAgentSkillDirectory(fullPath)) {
        dirItem.iconPath = makeThemeIcon('sparkle', 'charts.green');
        dirItem.description = localize('projectStructure.customSkills.skillDir');
      }
      items.push(dirItem);
    }
  }

  // 目录在前，各类型沿用文件名顺序，排序比较器不再读取文件系统。
  return charts ? items.concat(charts.image, charts.table, charts.meta, charts.other) : items;
}

export function customWorkspaceChildren(workspacePath: string): ProjectItem[] {
  const customDir = path.join(workspacePath, 'custom');
  const items: ProjectItem[] = [];
  const rank = (name: string): number => {
    switch (name.toLowerCase()) {
      case 'agents': return 0;
      case 'envs': return 1;
      case 'skills': return 2;
      default: return 3;
    }
  };
  const entries = listDirEntriesSafe(customDir, (a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .filter(entry => !shouldHideFsEntry(entry));

  for (const entry of entries) {
    const fullPath = path.join(customDir, entry);
    const stat = safeStatSync(fullPath);
    if (!stat) {
      continue;
    }

    if (stat.isDirectory()) {
      if (!shouldShowDirectoryInTree(customDir, entry, workspacePath)) {
        continue;
      }
      const dirItem = new ProjectItem(
        entry,
        vscode.TreeItemCollapsibleState.Collapsed,
        'file',
        fullPath,
        stat,
      );
      const semanticIcon = getCustomWorkspaceDirIcon(entry);
      if (semanticIcon) {
        dirItem.iconPath = semanticIcon;
        dirItem.resourceUri = undefined;
      }
      dirItem.tooltip = workspaceRelativeTreeTooltip(workspacePath, fullPath);
      if (entry.toLowerCase() === 'skills') {
        const skillCount = listDirEntriesSafe(fullPath)
          .filter((name) => !shouldHideFsEntry(name))
          .filter((name) => {
            const childPath = path.join(fullPath, name);
            const childStat = safeStatSync(childPath);
            return !!childStat?.isDirectory() && isAgentSkillDirectory(childPath);
          }).length;
        if (skillCount > 0) {
          dirItem.description = localize('projectStructure.customSkills.count', skillCount);
        }
      }
      items.push(dirItem);
    } else if (stat.isFile()) {
      if (!shouldShowFileInTreeListing(customDir, entry, workspacePath)) {
        continue;
      }
      const fileItem = new ProjectItem(
        entry,
        vscode.TreeItemCollapsibleState.None,
        'file',
        fullPath,
        stat,
      );
      fileItem.tooltip = workspaceRelativeTreeTooltip(workspacePath, fullPath);
      items.push(fileItem);
    }
  }
  return items;
}
