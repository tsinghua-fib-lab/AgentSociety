/** 论文工作区的稿件、审稿轮次、编译记录和分析产物。 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { localize, isExtensionZh } from '../i18n';
import {
  listReviewRoundDirs,
  loadReviewRoundSummary,
  recommendationLabel,
  roundTreeDescription,
  reviewerTreeDescription,
  scoreTone,
} from '../paperReviewUtils';
import { listDirEntriesSafe, safeStatSync, shouldHideFsEntry, shouldShowUserFacingArtifact } from './fileRules';
import { makeThemeIcon, ProjectItem } from './item';

export function paperChildren(element: ProjectItem): ProjectItem[] {
  const dir = element.filePath;
  if (!dir) { return []; }
  switch (element.type) {
    case 'paperWorkspace': return buildPaperWorkspaceChildren(dir);
    case 'paperCompileRuns': return buildPaperCompileRunsChildren(dir);
    case 'paperReviews': return buildPaperReviewsChildren(dir);
    case 'paperReviewRound': return buildPaperReviewRoundChildren(dir);
    case 'analysisWorkspace': return buildAnalysisWorkspaceChildren(dir);
    case 'analysisHypothesis': return buildAnalysisHypothesisChildren(dir);
    case 'analysisExperiment': return buildAnalysisExperimentChildren(dir);
    case 'paperSections':
    case 'paperFigures':
    case 'paperFigureSpecs':
    case 'paperTables':
    case 'paperTableSpecs':
    case 'paperCompileRun':
    case 'paperLit':
    case 'analysisEda':
      return buildPaperSubdirFileItems(dir);
    default:
      return [];
  }
}

function buildPaperWorkspaceChildren(paperDir: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  const shownPaths = new Set<string>();

  const pushPaperFile = (
    relName: string,
    labelKey: string,
    icon: string,
    iconColor?: string,
    description?: string
  ): boolean => {
    const fullPath = path.join(paperDir, relName);
    if (!fs.existsSync(fullPath) || !safeStatSync(fullPath)?.isFile()) {
      return false;
    }
    if (shownPaths.has(fullPath)) {
      return false;
    }
    shownPaths.add(fullPath);
    const item = new ProjectItem(
      localize(labelKey),
      vscode.TreeItemCollapsibleState.None,
      'paperArtifact',
      fullPath
    );
    item.iconPath = makeThemeIcon(icon, iconColor);
    if (description) {
      item.description = description;
    }
    items.push(item);
    return true;
  };

  // 1) Deliverables users open most
  pushPaperFile('main.pdf', 'projectStructure.paperMainPdf', 'file-pdf', 'charts.red');
  pushPaperFile('main.tex', 'projectStructure.paperMainTex', 'file-code', 'charts.green');
  const refsPath = path.join(paperDir, 'refs.bib');
  if (fs.existsSync(refsPath)) {
    let bibDesc: string | undefined;
    try {
      const raw = fs.readFileSync(refsPath, 'utf-8');
      const bibItemCount = (raw.match(/^@\w+\{/gm) || []).length;
      if (bibItemCount > 0) {
        bibDesc = localize('projectStructure.paperBib.count', bibItemCount);
      }
    } catch { /* ignore */ }
    pushPaperFile('refs.bib', 'projectStructure.paperBib', 'list-tree', 'charts.yellow', bibDesc);
  }
  if (!pushPaperFile('venue.yaml', 'projectStructure.paperVenue', 'globe', 'charts.blue')) {
    pushPaperFile('paper_meta.yaml', 'projectStructure.paperVenue', 'globe', 'charts.blue');
  }

  // 2) Artifacts with dedicated PaperArtifactViewer / Yaml viewers
  type ViewerSpec = { name: string; labelKey: string; icon: string; iconColor?: string };
  const viewerArtifacts: ViewerSpec[] = [
    { name: 'state/paper_state.yaml', labelKey: 'projectStructure.paperState', icon: 'book', iconColor: 'charts.purple' },
    { name: 'paper_meta.yaml', labelKey: 'projectStructure.paperState', icon: 'book', iconColor: 'charts.purple' },
    { name: 'storyline_map.json', labelKey: 'projectStructure.analysisStoryline', icon: 'symbol-file', iconColor: 'charts.purple' },
    { name: 'claim_ledger.json', labelKey: 'projectStructure.analysisClaims', icon: 'checklist', iconColor: 'charts.green' },
    { name: 'evidence_backlog.json', labelKey: 'projectStructure.evidenceGraph', icon: 'graph', iconColor: 'charts.blue' },
    { name: 'figure_argument_map.json', labelKey: 'projectStructure.paperFigureArgMap', icon: 'graph', iconColor: 'charts.orange' },
    { name: 'research_pack.json', labelKey: 'projectStructure.researchPack', icon: 'archive', iconColor: 'charts.orange' },
    { name: 'human_gates.yaml', labelKey: 'projectStructure.paperHumanGates', icon: 'feedback', iconColor: 'charts.red' },
  ];
  const viewerLabels = new Set<string>();
  for (const spec of viewerArtifacts) {
    if (viewerLabels.has(spec.labelKey)) {
      continue;
    }
    if (pushPaperFile(spec.name, spec.labelKey, spec.icon, spec.iconColor)) {
      viewerLabels.add(spec.labelKey);
    }
  }

  // 3) Primary content directories (no specs/lit/state — those are pipeline internals)
  const primarySubDirs: { name: string; type: ProjectItem['type']; labelKey: string }[] = [
    { name: 'sections', type: 'paperSections', labelKey: 'projectStructure.paperSections' },
    { name: 'figures', type: 'paperFigures', labelKey: 'projectStructure.paperFigures' },
    { name: 'tables', type: 'paperTables', labelKey: 'projectStructure.paperTables' },
    { name: 'compile_runs', type: 'paperCompileRuns', labelKey: 'projectStructure.paperCompileRuns' },
    { name: 'reviews', type: 'paperReviews', labelKey: 'projectStructure.paperReviews' },
  ];
  const paperSubIconMap: Record<string, string> = {
    paperSections: 'symbol-file',
    paperFigures: 'file-media',
    paperTables: 'table',
    paperCompileRuns: 'output',
    paperReviews: 'feedback',
  };
  for (const sub of primarySubDirs) {
    const fullPath = path.join(paperDir, sub.name);
    if (!fs.existsSync(fullPath) || !safeStatSync(fullPath)?.isDirectory()) {
      continue;
    }
    let entryCount = 0;
    let description: string | undefined;
    if (sub.type === 'paperReviews') {
      const rounds = listReviewRoundDirs(fullPath);
      entryCount = rounds.length;
      if (rounds.length > 0) {
        const isZh = isExtensionZh();
        description = roundTreeDescription(rounds[0], isZh);
      }
    } else {
      try {
        entryCount = listDirEntriesSafe(fullPath).filter(
          (e) => !shouldHideFsEntry(e) && (safeStatSync(path.join(fullPath, e))?.isDirectory() || shouldShowUserFacingArtifact(e))
        ).length;
      } catch {
        continue;
      }
    }
    if (entryCount === 0) {
      continue;
    }
    const childItem = new ProjectItem(
      localize(sub.labelKey),
      vscode.TreeItemCollapsibleState.Collapsed,
      sub.type,
      fullPath
    );
    childItem.iconPath = makeThemeIcon(paperSubIconMap[sub.type] || 'folder', 'charts.purple');
    childItem.description = description || `${entryCount}`;
    items.push(childItem);
  }

  return items;
}

function recommendationIconColor(recommendation?: string, meanScore?: number): string {
  const key = (recommendation || '').toLowerCase().replace(/[\s-]+/g, '_');
  if (['accept', 'strong_accept', 'weak_accept', 'findings', 'minor_revision'].includes(key)) {
    return 'charts.green';
  }
  if (['borderline', 'borderline_accept', 'revise_and_resubmit', 'major_revision'].includes(key)) {
    return 'charts.yellow';
  }
  if (['reject', 'strong_reject', 'weak_reject'].includes(key)) {
    return 'charts.red';
  }
  const tone = scoreTone(meanScore);
  if (tone === 'good') {
    return 'charts.green';
  }
  if (tone === 'mid') {
    return 'charts.yellow';
  }
  if (tone === 'bad') {
    return 'charts.red';
  }
  return 'charts.purple';
}

function buildPaperReviewsChildren(reviewsDir: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  const rounds = listReviewRoundDirs(reviewsDir);
  const isZh = isExtensionZh();
  for (const round of rounds) {
    // Prefer round_id; avoid "iclr-r1 · ICLR" duplication when venue already in id
    const label =
      round.venue && !round.roundId.toLowerCase().includes(round.venue.toLowerCase())
        ? `${round.roundId} · ${round.venue.toUpperCase()}`
        : round.roundId;
    const item = new ProjectItem(
      label,
      vscode.TreeItemCollapsibleState.Collapsed,
      'paperReviewRound',
      round.dirPath
    );
    item.description = roundTreeDescription(round, isZh);
    item.tooltip = [
      round.dirPath,
      isZh
        ? `展示分：${typeof round.displayScore === 'number' ? round.displayScore.toFixed(1) : '—'}（${round.scoreSource}）`
        : `Display: ${typeof round.displayScore === 'number' ? round.displayScore.toFixed(1) : '—'} (${round.scoreSource})`,
      isZh
        ? `建议：${recommendationLabel(round.displayRecommendation, true)}`
        : `Recommendation: ${recommendationLabel(round.displayRecommendation, false)}`,
      round.hasMetaReview
        ? isZh
          ? '已有 MetaReview'
          : 'MetaReview present'
        : isZh
          ? '尚无 MetaReview'
          : 'No MetaReview yet',
    ].join('\n');
    item.iconPath = makeThemeIcon(
      'comment-discussion',
      recommendationIconColor(round.displayRecommendation, round.displayScore)
    );
    items.push(item);
  }
  return items;
}

function buildPaperReviewRoundChildren(roundDir: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  const round = loadReviewRoundSummary(roundDir);
  if (!round) {
    return items;
  }
  const isZh = isExtensionZh();

  if (round.metaReviewPath && fs.existsSync(round.metaReviewPath)) {
    const metaItem = new ProjectItem(
      isZh ? 'MetaReview（裁决）' : 'MetaReview',
      vscode.TreeItemCollapsibleState.None,
      'paperReviewRound',
      round.metaReviewPath
    );
    // Reuse round path so click opens round summary (meta-first)
    metaItem.command = {
      command: 'aiSocialScientist.viewPaperReview',
      title: localize('extension.viewPaperReview.commandTitle'),
      arguments: [round.dirPath],
    };
    metaItem.contextValue = 'paperReviewRound';
    metaItem.description = round.hasMetaReview
      ? roundTreeDescription(round, isZh)
      : isZh
        ? '未完成'
        : 'incomplete';
    metaItem.iconPath = makeThemeIcon(
      'verified',
      recommendationIconColor(round.displayRecommendation, round.displayScore)
    );
    metaItem.tooltip = round.metaReviewPath;
    items.push(metaItem);
  }

  for (const reviewer of round.reviewers) {
    const item = new ProjectItem(
      reviewer.reviewerId,
      vscode.TreeItemCollapsibleState.None,
      'paperReviewer',
      reviewer.filePath
    );
    item.description = reviewerTreeDescription(reviewer, isZh);
    item.tooltip = [
      reviewer.filePath,
      isZh
        ? `分数：${reviewer.overall?.value ?? '—'} ${reviewer.overall?.label ? `（${reviewer.overall.label}）` : ''}`
        : `Score: ${reviewer.overall?.value ?? '—'} ${reviewer.overall?.label ? `(${reviewer.overall.label})` : ''}`,
      isZh
        ? `建议：${recommendationLabel(reviewer.recommendation, true)}`
        : `Recommendation: ${recommendationLabel(reviewer.recommendation, false)}`,
    ].join('\n');
    const n =
      typeof reviewer.overall?.value === 'number'
        ? reviewer.overall.value
        : Number(reviewer.overall?.value);
    item.iconPath = makeThemeIcon(
      'person',
      recommendationIconColor(
        reviewer.recommendation,
        Number.isFinite(n) ? n : undefined
      )
    );
    items.push(item);
  }

  return items;
}

function buildPaperSubdirFileItems(dirPath: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  if (!fs.existsSync(dirPath)) { return items; }

  const entries = listDirEntriesSafe(dirPath).filter(e => !shouldHideFsEntry(e));
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry);
    const stat = safeStatSync(fullPath);
    if (!stat) { continue; }
    if (stat.isDirectory()) {
      const subItems = listDirEntriesSafe(fullPath).filter(
        (e) => !shouldHideFsEntry(e) && shouldShowUserFacingArtifact(e)
      );
      if (subItems.length > 0) {
        const dirItem = new ProjectItem(entry, vscode.TreeItemCollapsibleState.Collapsed, 'analysisEda', fullPath);
        dirItem.iconPath = makeThemeIcon('folder', 'charts.blue');
        items.push(dirItem);
      }
    } else if (shouldShowUserFacingArtifact(entry)) {
      items.push(new ProjectItem(entry, vscode.TreeItemCollapsibleState.None, 'paperArtifact', fullPath));
    }
  }
  return items;
}

function buildPaperCompileRunsChildren(compileRunsDir: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  if (!fs.existsSync(compileRunsDir)) { return items; }

  const entries = listDirEntriesSafe(compileRunsDir).filter(e => !shouldHideFsEntry(e));
  // Sort run directories (r1, r2, ...) in reverse order (latest first)
  const runDirs = entries
    .filter(e => /^r\d+$/.test(e))
    .sort((a, b) => {
      const na = parseInt(a.slice(1), 10);
      const nb = parseInt(b.slice(1), 10);
      return nb - na;
    });

  for (const runName of runDirs) {
    const runPath = path.join(compileRunsDir, runName);
    if (!fs.statSync(runPath).isDirectory()) { continue; }

    const item = new ProjectItem(runName, vscode.TreeItemCollapsibleState.Collapsed, 'paperCompileRun', runPath);
    item.iconPath = makeThemeIcon('file-pdf', 'charts.orange');

    // Check for compiled PDF and show status
    const pdfPath = path.join(runPath, 'main.pdf');
    if (fs.existsSync(pdfPath)) {
      item.description = 'PDF';
    }

    // Read run.json for status
    const runJsonPath = path.join(runPath, 'run.json');
    if (fs.existsSync(runJsonPath)) {
      try {
        const runData = JSON.parse(fs.readFileSync(runJsonPath, 'utf-8'));
        if (runData.success === true) {
          item.iconPath = makeThemeIcon('pass-filled', 'charts.green');
        } else if (runData.success === false) {
          item.iconPath = makeThemeIcon('error', 'charts.red');
        }
      } catch { /* ignore */ }
    }

    items.push(item);
  }
  return items;
}

function buildAnalysisWorkspaceChildren(analysisDir: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  if (!fs.existsSync(analysisDir)) { return items; }

  const entries = listDirEntriesSafe(analysisDir).filter(e => !shouldHideFsEntry(e));
  for (const entry of entries) {
    const fullPath = path.join(analysisDir, entry);
    const stat = safeStatSync(fullPath);
    if (!stat || !stat.isDirectory()) { continue; }

    if (/^hypothesis_\d+$/.test(entry)) {
      const match = entry.match(/^hypothesis_(\d+)$/);
      const displayName = match
        ? `${localize('projectStructure.hypothesis')} ${match[1]}`
        : entry;
      const hypItem = new ProjectItem(
        displayName,
        vscode.TreeItemCollapsibleState.Collapsed,
        'analysisHypothesis',
        fullPath
      );
      hypItem.iconPath = makeThemeIcon('lightbulb', 'charts.purple');
      // Count experiments inside
      try {
        const expEntries = listDirEntriesSafe(fullPath).filter(e => !shouldHideFsEntry(e) && /^experiment_\d+$/.test(e));
        if (expEntries.length > 0) {
          hypItem.description = `${expEntries.length} experiments`;
        }
      } catch { /* ignore */ }
      items.push(hypItem);
    } else if (entry === 'synthesis') {
      // Show synthesis_brief.json files directly
      const synEntries = listDirEntriesSafe(fullPath).filter(e => !shouldHideFsEntry(e));
      for (const synEntry of synEntries) {
        const synHypPath = path.join(fullPath, synEntry);
        if (!fs.statSync(synHypPath).isDirectory()) { continue; }
        const briefPath = path.join(synHypPath, 'synthesis_brief.json');
        if (fs.existsSync(briefPath)) {
          const synItem = new ProjectItem(
            `${localize('projectStructure.analysisSynthesis')} — ${synEntry}`,
            vscode.TreeItemCollapsibleState.None,
            'paperArtifact',
            briefPath
          );
          synItem.iconPath = makeThemeIcon('notebook', 'charts.purple');
          items.push(synItem);
        }
      }
    }
  }
  return items;
}

function buildAnalysisHypothesisChildren(hypothesisDir: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  if (!fs.existsSync(hypothesisDir)) { return items; }

  const entries = listDirEntriesSafe(hypothesisDir).filter(e => !shouldHideFsEntry(e));
  for (const entry of entries) {
    const fullPath = path.join(hypothesisDir, entry);
    const stat = safeStatSync(fullPath);
    if (!stat || !stat.isDirectory()) { continue; }

    if (/^experiment_\d+$/.test(entry)) {
      const match = entry.match(/^experiment_(\d+)$/);
      const displayName = match
        ? `${localize('projectStructure.analysisExperiment')} ${match[1]}`
        : entry;
      const expItem = new ProjectItem(
        displayName,
        vscode.TreeItemCollapsibleState.Collapsed,
        'analysisExperiment',
        fullPath
      );
      expItem.iconPath = makeThemeIcon('flame', 'charts.orange');
      // Check for claims.json
      if (fs.existsSync(path.join(fullPath, 'claims.json'))) {
        try {
          const claimsData = JSON.parse(fs.readFileSync(path.join(fullPath, 'claims.json'), 'utf-8'));
          const claimCount = Array.isArray(claimsData) ? claimsData.length : 0;
          if (claimCount > 0) {
            expItem.description = `${claimCount} claims`;
          }
        } catch { /* ignore */ }
      }
      items.push(expItem);
    }
  }
  return items;
}

function buildAnalysisExperimentChildren(experimentDir: string): ProjectItem[] {
  const items: ProjectItem[] = [];
  if (!fs.existsSync(experimentDir)) { return items; }

  // Special files with labels and icons
  const specialFiles: { name: string; labelKey: string; icon: string; iconColor?: string }[] = [
    { name: 'claims.json', labelKey: 'projectStructure.analysisClaims', icon: 'checklist', iconColor: 'charts.green' },
    { name: 'report_context.md', labelKey: 'projectStructure.analysisContext', icon: 'note', iconColor: 'charts.blue' },
    { name: 'evidence_index.json', labelKey: 'projectStructure.evidenceGraph', icon: 'graph', iconColor: 'charts.blue' },
  ];

  for (const spec of specialFiles) {
    const fullPath = path.join(experimentDir, spec.name);
    if (!fs.existsSync(fullPath)) { continue; }
    const item = new ProjectItem(
      localize(spec.labelKey),
      vscode.TreeItemCollapsibleState.None,
      'paperArtifact',
      fullPath
    );
    item.iconPath = makeThemeIcon(spec.icon, spec.iconColor);
    items.push(item);
  }

  // Generic config/state files
  const genericFiles = ['analysis_plan.yaml', 'state.yaml', 'config.yaml'];
  for (const name of genericFiles) {
    const fullPath = path.join(experimentDir, name);
    if (!fs.existsSync(fullPath)) { continue; }
    items.push(new ProjectItem(name, vscode.TreeItemCollapsibleState.None, 'paperArtifact', fullPath));
  }

  // EDA directory
  const edaDir = path.join(experimentDir, 'eda');
  if (fs.existsSync(edaDir) && fs.statSync(edaDir).isDirectory()) {
    try {
      const edaEntries = listDirEntriesSafe(edaDir).filter(e => !shouldHideFsEntry(e));
      if (edaEntries.length > 0) {
        const edaItem = new ProjectItem(
          localize('projectStructure.analysisEda'),
          vscode.TreeItemCollapsibleState.Collapsed,
          'analysisEda',
          edaDir
        );
        edaItem.iconPath = makeThemeIcon('graph', 'charts.blue');
        items.push(edaItem);
      }
    } catch { /* ignore */ }
  }

  return items;
}
