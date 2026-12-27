/** 双语报告、分析进度和图表资源的项目树展示。 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { localize } from '../i18n';
import { safeStatSync, shouldShowChartsOutputDir } from './fileRules';
import { makeThemeIcon, ProjectItem, workspaceRelativeTreeTooltip } from './item';
import {
  appendHypothesisPhaseProgress, resolveHypothesisHarnessStatePath, resolveSynthesisHarnessStatePath,
} from './phases';

type RequiredBilingualReportSpec = {
  fileName: string;
  labelKey: string;
  itemType: 'reportMd' | 'reportHtml';
};

const REQUIRED_HYPOTHESIS_REPORTS: RequiredBilingualReportSpec[] = [
  { fileName: 'report_zh.md', labelKey: 'projectStructure.reportMdZh', itemType: 'reportMd' },
  { fileName: 'report_en.md', labelKey: 'projectStructure.reportMdEn', itemType: 'reportMd' },
  { fileName: 'report_zh.html', labelKey: 'projectStructure.reportHtmlZh', itemType: 'reportHtml' },
  { fileName: 'report_en.html', labelKey: 'projectStructure.reportHtmlEn', itemType: 'reportHtml' },
];

const REQUIRED_SYNTHESIS_REPORTS = REQUIRED_HYPOTHESIS_REPORTS.map(spec => ({
  ...spec,
  fileName: 'synthesis_' + spec.fileName,
}));

/** 直接检查约定的四份报告，不遍历目录中的数据、资源和历史文件。 */
function requiredReports(dir: string, specs: RequiredBilingualReportSpec[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const { fileName } of specs) {
    const fullPath = path.join(dir, fileName);
    if (safeStatSync(fullPath)?.isFile()) { files.set(fileName, fullPath); }
  }
  return files;
}

export function countSynthesisReports(dir: string): number {
  return requiredReports(dir, REQUIRED_SYNTHESIS_REPORTS).size;
}

function appendReportItems(
  items: ProjectItem[],
  specs: RequiredBilingualReportSpec[],
  files: Map<string, string>,
): void {
  for (const { fileName, labelKey, itemType } of specs) {
    const filePath = files.get(fileName);
    const item = new ProjectItem(localize(labelKey), vscode.TreeItemCollapsibleState.None, itemType, filePath);
    if (!filePath) {
      item.description = localize('projectStructure.reportRequiredMissing');
      item.iconPath = makeThemeIcon('warning', 'problemsWarningIcon.foreground');
    }
    items.push(item);
  }
}

/** 报告树只显示图表与资源，探索数据和分析元数据留在工作区中。 */
function appendOutputDirs(items: ProjectItem[], baseDir: string): void {
  if (shouldShowChartsOutputDir(baseDir)) {
    const chartsDir = path.join(baseDir, 'charts');
    const chartsItem = new ProjectItem(
      localize('projectStructure.reportCharts'),
      vscode.TreeItemCollapsibleState.Collapsed,
      'file',
      chartsDir
    );
    chartsItem.tooltip = localize('projectStructure.reportChartsTooltip');
    chartsItem.iconPath = makeThemeIcon('graph-line', 'charts.blue');
    chartsItem.resourceUri = undefined;
    items.push(chartsItem);
  }

  const assetsDir = path.join(baseDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    const assetsItem = new ProjectItem(
      localize('projectStructure.reportAssets'),
      vscode.TreeItemCollapsibleState.Collapsed,
      'file',
      assetsDir
    );
    assetsItem.tooltip = localize('projectStructure.reportAssetsTooltip');
    assetsItem.iconPath = makeThemeIcon('file-media', 'charts.yellow');
    assetsItem.resourceUri = undefined;
    items.push(assetsItem);
  }
}

export function presentationChildren(workspacePath: string): ProjectItem[] {
  const presentationDir = path.join(workspacePath, 'presentation');
  const items: ProjectItem[] = [];

  if (!fs.existsSync(presentationDir)) { return items; }
  for (const entry of fs.readdirSync(presentationDir)) {
    if (!entry.startsWith('hypothesis_')) { continue; }
    const fullPath = path.join(presentationDir, entry);
    if (!safeStatSync(fullPath)?.isDirectory()) { continue; }

    const match = entry.match(/^hypothesis_(\d+)$/);
    const displayName = match ? `${localize('projectStructure.hypothesis')} ${match[1]}` : entry;
    const item = new ProjectItem(displayName, vscode.TreeItemCollapsibleState.Collapsed, 'presentationHypothesis', fullPath);
    const reportCount = requiredReports(fullPath, REQUIRED_HYPOTHESIS_REPORTS).size;
    if (reportCount > 0) {
      item.description = localize('projectStructure.presentationReportsAvailable', reportCount);
    }
    items.push(item);
  }
  return items;
}

export function hypothesisReportChildren(hypothesisDir: string, workspacePath: string): ProjectItem[] {
  if (!safeStatSync(hypothesisDir)?.isDirectory()) { return []; }
  const files = requiredReports(hypothesisDir, REQUIRED_HYPOTHESIS_REPORTS);
  const statePath = resolveHypothesisHarnessStatePath(workspacePath, hypothesisDir);
  if (files.size !== REQUIRED_HYPOTHESIS_REPORTS.length && !statePath &&
    !['data', 'charts', 'assets', 'artifact_manifest.json', 'report_outline.json']
      .some(name => fs.existsSync(path.join(hypothesisDir, name)))) {
    return [];
  }
  const items: ProjectItem[] = [];
  if (statePath) { appendHypothesisPhaseProgress(items, statePath); }
  appendReportItems(items, REQUIRED_HYPOTHESIS_REPORTS, files);
  appendOutputDirs(items, hypothesisDir);
  return items;
}

export function synthesisChildren(workspacePath: string): ProjectItem[] {
  const synthesisDir = path.join(workspacePath, 'synthesis');
  if (!fs.existsSync(synthesisDir)) { return []; }
  const items: ProjectItem[] = [];
  const synthesisStatePath = resolveSynthesisHarnessStatePath(workspacePath);
  if (synthesisStatePath) {
    const group = new ProjectItem(
      localize('projectStructure.synthesisProgress'),
      vscode.TreeItemCollapsibleState.Collapsed,
      'synthesisPhaseGroup',
      synthesisStatePath
    );
    group.iconPath = makeThemeIcon('list-tree', 'charts.green');
    items.push(group);
  }

  const files = requiredReports(synthesisDir, REQUIRED_SYNTHESIS_REPORTS);
  appendReportItems(items, REQUIRED_SYNTHESIS_REPORTS, files);
  const briefPath = path.join(synthesisDir, 'synthesis_brief.json');
  if (fs.existsSync(briefPath) && fs.statSync(briefPath).isFile()) {
    const briefItem = new ProjectItem(
      localize('projectStructure.synthesisBrief'),
      vscode.TreeItemCollapsibleState.None,
      'file',
      briefPath
    );
    briefItem.iconPath = makeThemeIcon('notebook', 'charts.blue');
    items.push(briefItem);
  }

  appendOutputDirs(items, synthesisDir);

  // 旧报告按时间戳和格式分组，同组中优先展示中文、英文版本。
  const groups = new Map<string, { timestamp: string; type: 'reportHtml' | 'reportMd'; zh?: string; en?: string; generic?: string }>();
  for (const entry of fs.readdirSync(synthesisDir)) {
    const match = entry.match(/^synthesis_report_([\d_]+)(?:_(zh|en))?\.(html|md)$/);
    if (!match) { continue; }
    const fullPath = path.join(synthesisDir, entry);
    if (!safeStatSync(fullPath)?.isFile()) { continue; }
    const [, timestamp, lang, ext] = match;
    const key = timestamp + '.' + ext;
    let group = groups.get(key);
    if (!group) {
      group = { timestamp, type: ext === 'html' ? 'reportHtml' : 'reportMd' };
      groups.set(key, group);
    }
    if (lang === 'zh' || lang === 'en') { group[lang] = fullPath; }
    else { group.generic = fullPath; }
  }

  for (const { timestamp, type, zh, en, generic } of groups.values()) {
    for (const file of (zh || en ? [zh, en] : [generic])) {
      if (!file) { continue; }
      const item = new ProjectItem(timestamp, vscode.TreeItemCollapsibleState.None, type, file);
      item.tooltip = workspaceRelativeTreeTooltip(workspacePath, file);
      items.push(item);
    }
  }
  return items;
}
