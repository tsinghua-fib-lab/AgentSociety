/** 文献库索引、分组快照和子目录中的文献节点。 */

import * as vscode from 'vscode';
import * as path from 'path';
import { localize } from '../i18n';
import { readLiteratureIndex } from '../services/literatureIndex';
import { listDirEntriesSafe, safeStatSync, shouldHideFsEntry, shouldShowFileByExt, shouldShowFileInTreeListing } from './fileRules';
import { groupItemCount, type LiteratureFile, ProjectItem, workspaceRelativeTreeTooltip } from './item';

function indexItem(filePath: string, workspacePath: string): ProjectItem {
  const fileItem = new ProjectItem(
    localize('projectStructure.literatureIndex'),
    vscode.TreeItemCollapsibleState.None,
    'paper',
    filePath
  );
  try {
    const data = readLiteratureIndex(filePath);
    fileItem.description = localize('projectStructure.literatureIndex.countSuffix', data.entries.length);
    fileItem.tooltip = [
      localize('projectStructure.literatureIndex.detail', data.entries.length),
      workspaceRelativeTreeTooltip(workspacePath, filePath),
    ].join('\n');
    fileItem.command = {
      command: 'aiSocialScientist.viewLiteratureIndex',
      title: localize('projectStructure.literatureIndex'),
      arguments: [{ filePath }]
    };
  } catch {
    fileItem.description = localize('projectStructure.literatureIndex.invalid');
    fileItem.contextValue = 'invalidIndex json';
    fileItem.command = {
      command: 'aiSocialScientist.openTreeFileInEditor',
      title: fileItem.description,
      arguments: [{ filePath }]
    };
  }
  return fileItem;
}

export function literatureChildren(workspacePath: string): ProjectItem[] {
  const papersDir = path.join(workspacePath, 'papers');
  const items: ProjectItem[] = [];
  const pdfFiles: LiteratureFile[] = [];
  const mdFiles: LiteratureFile[] = [];
  const jsonFiles: LiteratureFile[] = [];
  const otherFiles: LiteratureFile[] = [];
  const directories: (LiteratureFile & { count: number })[] = [];

  for (const entry of listDirEntriesSafe(papersDir)) {
    if (shouldHideFsEntry(entry)) { continue; }
    const fullPath = path.join(papersDir, entry);
    const stat = safeStatSync(fullPath);
    if (stat?.isFile() && shouldShowFileByExt(entry)) {
      const file = { name: entry, path: fullPath };
      const ext = path.extname(entry).toLowerCase();
      if (entry === 'literature_index.json') { items.push(indexItem(fullPath, workspacePath)); }
      else if (ext === '.pdf') { pdfFiles.push(file); }
      else if (ext === '.md' || ext === '.markdown') { mdFiles.push(file); }
      else if (ext === '.json') { jsonFiles.push(file); }
      else { otherFiles.push(file); }
    } else if (stat?.isDirectory()) {
      const count = listDirEntriesSafe(fullPath).filter(name =>
        !shouldHideFsEntry(name) && shouldShowFileByExt(name) && safeStatSync(path.join(fullPath, name))?.isFile()
      ).length;
      directories.push({ name: entry, path: fullPath, count });
    }
  }

  const groups = [
    ['paperPdfGroup', 'projectStructure.pdfFiles', pdfFiles],
    ['paperMdGroup', 'projectStructure.mdFiles', mdFiles],
    ['paperJsonGroup', 'projectStructure.jsonFiles', jsonFiles],
  ] as const;
  for (const [type, label, files] of groups) {
    if (files.length === 0) { continue; }
    const group = new ProjectItem(localize(label), vscode.TreeItemCollapsibleState.Collapsed, type, papersDir);
    group.description = groupItemCount(files.length);
    group.fileList = files;
    items.push(group);
  }

  // 其他文件
  for (const file of otherFiles) {
    items.push(new ProjectItem(file.name, vscode.TreeItemCollapsibleState.None, 'paper', file.path));
  }

  // 子目录
  for (const dir of directories) {
    const displayName = dir.name === 'full_texts'
      ? localize('projectStructure.fullTextPdfs')
      : dir.name;
    const dirItem = new ProjectItem(
      displayName,
      vscode.TreeItemCollapsibleState.Collapsed,
      'paper',
      dir.path
    );
    if (dir.count > 0) {
      dirItem.description = groupItemCount(dir.count);
    }
    dirItem.tooltip = [
      `${displayName} — ${dir.count} ${localize('projectStructure.files')}`,
      workspaceRelativeTreeTooltip(workspacePath, dir.path),
    ].join('\n');
    items.push(dirItem);
  }
  return items;
}

export function literatureGroupChildren(group: ProjectItem, workspacePath: string): ProjectItem[] {
  return (group.fileList ?? []).map(file => {
    const item = new ProjectItem(file.name, vscode.TreeItemCollapsibleState.None, 'paper', file.path);
    item.tooltip = workspaceRelativeTreeTooltip(workspacePath, file.path);
    return item;
  });
}

export function literatureDirectoryChildren(dir: string, workspacePath: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  for (const name of listDirEntriesSafe(dir)) {
    if (shouldHideFsEntry(name)) { continue; }
    const filePath = path.join(dir, name);
    const stat = safeStatSync(filePath);
    if (!stat || (!stat.isDirectory() && !(stat.isFile() && shouldShowFileInTreeListing(dir, name)))) { continue; }
    const state = stat.isDirectory() ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
    const item = new ProjectItem(name, state, 'paper', filePath, stat);
    item.tooltip = workspaceRelativeTreeTooltip(workspacePath, filePath);
    items.push(item);
  }
  return items;
}
