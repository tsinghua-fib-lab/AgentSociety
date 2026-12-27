/** 从分析状态文件构建假设与综合报告的阶段进度。 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import { localize } from '../i18n';
import { makeThemeIcon, ProjectItem } from './item';

const HYPOTHESIS_PHASE_ORDER = ['frame', 'explore', 'claims', 'refine', 'produce'] as const;

const ANALYSIS_PHASE_LABEL_KEYS: Record<(typeof HYPOTHESIS_PHASE_ORDER)[number], string> = {
  frame: 'projectStructure.analysisPhase.frame',
  explore: 'projectStructure.analysisPhase.explore',
  claims: 'projectStructure.analysisPhase.claims',
  refine: 'projectStructure.analysisPhase.refine',
  produce: 'projectStructure.analysisPhase.produce',
};

export function resolveHypothesisHarnessStatePath(
  workspacePath: string,
  hypothesisDir: string
): string | undefined {
  const match = path.basename(hypothesisDir).match(/^hypothesis_(\d+)$/i);
  if (!match) {
    return undefined;
  }
  const canonical = path.join(
    workspacePath,
    '.agentsociety',
    'analysis',
    `hypothesis_${match[1]}`,
    'state.yaml'
  );
  if (fs.existsSync(canonical)) {
    return canonical;
  }
  const legacy = path.join(hypothesisDir, 'analysis', 'state.yaml');
  if (fs.existsSync(legacy)) {
    return legacy;
  }
  return undefined;
}

export function resolveSynthesisHarnessStatePath(workspacePath: string): string | undefined {
  const canonical = path.join(
    workspacePath,
    '.agentsociety',
    'analysis',
    'synthesis',
    'state.yaml'
  );
  if (fs.existsSync(canonical)) {
    return canonical;
  }
  const legacy = path.join(workspacePath, 'synthesis', 'analysis', 'state.yaml');
  if (fs.existsSync(legacy)) {
    return legacy;
  }
  return undefined;
}

function readHarnessStateFile(statePath: string): Record<string, unknown> | undefined {
  try {
    const raw = yaml.load(fs.readFileSync(statePath, 'utf8'));
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

type PhaseCheckpointView = {
  structural_pass?: boolean;
  attestation_pass?: boolean;
  gate_pass?: boolean;
};

function resolvePhaseStepKind(
  phase: string,
  currentPhase: string,
  checkpoint: PhaseCheckpointView
): 'pass' | 'current' | 'attestation' | 'blocked' | 'pending' {
  if (checkpoint.gate_pass) {
    return 'pass';
  }
  const cur = HYPOTHESIS_PHASE_ORDER.indexOf(currentPhase as (typeof HYPOTHESIS_PHASE_ORDER)[number]);
  const idx = HYPOTHESIS_PHASE_ORDER.indexOf(phase as (typeof HYPOTHESIS_PHASE_ORDER)[number]);
  if (phase === currentPhase) {
    if (checkpoint.structural_pass && !checkpoint.attestation_pass) {
      return 'attestation';
    }
    return 'current';
  }
  if (idx >= 0 && cur >= 0 && idx < cur) {
    return 'blocked';
  }
  return 'pending';
}

function phaseStepStatusLabel(
  phase: string,
  currentPhase: string,
  checkpoints: Record<string, PhaseCheckpointView>
): string {
  const kind = resolvePhaseStepKind(phase, currentPhase, checkpoints[phase] || {});
  switch (kind) {
    case 'pass':
      return localize('projectStructure.phaseStatus.pass');
    case 'current':
      return localize('projectStructure.phaseStatus.current');
    case 'attestation':
      return localize('projectStructure.phaseStatus.attestationPending');
    case 'blocked':
      return localize('projectStructure.phaseStatus.blocked');
    default:
      return localize('projectStructure.phaseStatus.pending');
  }
}

function assignHarnessStatusCommand(
  item: ProjectItem,
  statePath: string,
  scope: 'hypothesis' | 'synthesis',
  focusPhase?: string
): void {
  item.command = {
    command: 'aiSocialScientist.viewAnalysisHarnessStatus',
    title: localize('extension.viewAnalysisHarness.commandTitle'),
    arguments: [{ statePath, scope, focusPhase }],
  };
}

function phaseStepIcon(kind: ReturnType<typeof resolvePhaseStepKind>): vscode.ThemeIcon {
  switch (kind) {
    case 'pass':
      return new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green'));
    case 'attestation':
      return new vscode.ThemeIcon('checklist', new vscode.ThemeColor('charts.yellow'));
    case 'current':
      return new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('charts.yellow'));
    case 'blocked':
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.red'));
    default:
      return new vscode.ThemeIcon('circle-large-outline');
  }
}

export function appendHypothesisPhaseProgress(items: ProjectItem[], statePath: string): void {
  const state = readHarnessStateFile(statePath);
  if (!state) {
    return;
  }
  const currentPhase = String(state.current_phase || 'frame');
  const checkpoints = (state.phase_checkpoints || {}) as Record<string, PhaseCheckpointView>;
  const passed = HYPOTHESIS_PHASE_ORDER.filter((p) => checkpoints[p]?.gate_pass).length;
  const group = new ProjectItem(
    localize('projectStructure.analysisProgress'),
    vscode.TreeItemCollapsibleState.Collapsed,
    'analysisPhaseGroup',
    statePath
  );
  group.iconPath = makeThemeIcon('list-tree', 'charts.green');
  const phaseKey = ANALYSIS_PHASE_LABEL_KEYS[currentPhase as keyof typeof ANALYSIS_PHASE_LABEL_KEYS];
  const currentLabel = phaseKey ? localize(phaseKey) : currentPhase;
  group.description = `${passed}/${HYPOTHESIS_PHASE_ORDER.length} · ${currentLabel}`;
  group.tooltip = localize('projectStructure.analysisProgressTooltip');
  items.push(group);
}

export function buildHypothesisPhaseStepItems(statePath: string): ProjectItem[] {
  const state = readHarnessStateFile(statePath);
  if (!state) {
    return [];
  }
  const currentPhase = String(state.current_phase || 'frame');
  const checkpoints = (state.phase_checkpoints || {}) as Record<string, PhaseCheckpointView>;
  return HYPOTHESIS_PHASE_ORDER.map((phase) => {
    const label = localize(ANALYSIS_PHASE_LABEL_KEYS[phase]);
    const kind = resolvePhaseStepKind(phase, currentPhase, checkpoints[phase] || {});
    const item = new ProjectItem(
      label,
      vscode.TreeItemCollapsibleState.None,
      'analysisPhaseStep'
    );
    item.description = phaseStepStatusLabel(phase, currentPhase, checkpoints);
    item.iconPath = phaseStepIcon(kind);
    item.tooltip = `${label} — ${item.description}`;
    assignHarnessStatusCommand(item, statePath, 'hypothesis', phase);
    return item;
  });
}

export function synthesisPhaseChildren(statePath: string): ProjectItem[] {
  const state = readHarnessStateFile(statePath);
  const release = state?.workspace_release;
  const status =
    release === 'ready'
      ? localize('projectStructure.phaseStatus.pass')
      : localize('projectStructure.phaseStatus.pending');
  const item = new ProjectItem(
    localize('projectStructure.analysisPhase.synthesis'),
    vscode.TreeItemCollapsibleState.None,
    'analysisPhaseStep'
  );
  item.description = status;
  item.iconPath =
    release === 'ready'
      ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green'))
      : new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('charts.yellow'));
  item.tooltip = `${localize('projectStructure.analysisPhase.synthesis')} — ${status}`;
  assignHarnessStatusCommand(item, statePath, 'synthesis', 'synthesis');
  return [item];
}
