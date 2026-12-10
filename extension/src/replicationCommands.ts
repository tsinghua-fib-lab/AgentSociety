import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';
import { EnvManager } from './envManager';
import { localize } from './i18n';
import type { ProjectItem } from './projectStructureProvider';
import { isLocalResultPath } from './replicationTree';
import { resolveAgentsocietyPython } from './services/agentsocietyPythonResolver';

const executeFile = promisify(execFile);
const maximumSeed = 0xffffffff;

function validBatchName(name: string): boolean {
  if (!name.trim() || name !== name.trim() || name === '.' || name === '..' ||
      /[/\\]/.test(name) || Array.from(name).some(c => c.charCodeAt(0) < 32)) { return false; }
  return process.platform !== 'win32' ||
    (!/[<>:"|?*]|\.$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name));
}

function entryExists(target: string): boolean {
  return fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined;
}

function localFile(workspace: string, filename: string): boolean {
  return isLocalResultPath(workspace, filename) && fs.statSync(filename).isFile();
}

function validateBatchName(workspace: string, parent: string, name: string): string | undefined {
  if (!validBatchName(name)) { return localize('replication.invalidName'); }
  if (entryExists(parent) && (!isLocalResultPath(workspace, parent) || !fs.statSync(parent).isDirectory())) {
    return localize('replication.invalidDirectory');
  }
  return entryExists(path.join(parent, name)) ? localize('replication.exists') : undefined;
}

async function chooseNumber(prompt: string, initial: string, minimum: number, maximum: number): Promise<number | undefined> {
  const validateInput = (input: string) =>
    /^\d+$/.test(input) && Number(input) >= minimum && Number(input) <= maximum
      ? undefined : localize('replication.numberRange', minimum, maximum);
  const value = await vscode.window.showInputBox({ prompt: localize(prompt), value: initial, validateInput });
  if (value === undefined) { return undefined; }
  const error = validateInput(value);
  if (error) { throw new Error(error); }
  return Number(value);
}

function workspaceExperiment(item: ProjectItem | undefined, creating: boolean) {
  if (!vscode.workspace.isTrusted) { throw new Error(localize('replication.untrusted')); }
  const folder = vscode.workspace.workspaceFolders?.[0];
  const directory = item?.directoryPath;
  if (!folder || !directory || item.type !== (creating ? 'experiment' : 'replicationBatch')) {
    throw new Error(localize('replication.selectNode'));
  }
  const workspace = folder.uri.fsPath;
  const parts = path.relative(workspace, directory).split(path.sep);
  if (parts.length !== (creating ? 2 : 4) || !/^hypothesis_\d+$/.test(parts[0]) ||
      !/^experiment_\d+$/.test(parts[1]) || (!creating && parts[2] !== 'batches') ||
      !isLocalResultPath(workspace, directory) || !fs.statSync(directory).isDirectory()) {
    throw new Error(localize('replication.invalidDirectory'));
  }
  const launcher = path.join(workspace, '.agentsociety', 'bin', 'ags.py');
  const skill = path.join(workspace, '.claude', 'skills', 'agentsociety-run-experiment', 'scripts', 'run.py');
  if (!localFile(workspace, launcher) || !localFile(workspace, skill)) {
    throw new Error(localize('replication.syncSkill'));
  }
  return { folder, workspace, directory, launcher };
}

function runBatch(folder: vscode.WorkspaceFolder, python: string, launcher: string, batch: string) {
  const execution = new vscode.ProcessExecution(python,
    [launcher, 'run-experiment', 'run-batch', '--batch', batch], { cwd: folder.uri.fsPath });
  const task = new vscode.Task({ type: 'agentsociety-replications', batch }, folder,
    localize('replication.runTask', path.basename(batch)), 'AgentSociety', execution);
  return vscode.tasks.executeTask(task);
}

function pythonFor(context: vscode.ExtensionContext, workspace: string): string {
  const python = resolveAgentsocietyPython({
    configuredPath: new EnvManager().readEnv().pythonPath, workspacePath: workspace, extensionPath: context.extensionPath,
  });
  if (!python) { throw new Error(localize('replication.pythonMissing')); }
  return python;
}

async function createBatch(context: vscode.ExtensionContext, item?: ProjectItem): Promise<void> {
  const { folder, workspace, directory, launcher } = workspaceExperiment(item, true);
  const config = path.join(directory, 'init', 'init_config.json');
  const steps = path.join(directory, 'init', 'steps.yaml');
  if (!localFile(workspace, config) || !localFile(workspace, steps)) {
    throw new Error(localize('replication.missingInputs'));
  }
  const parent = path.join(directory, 'batches');
  if (entryExists(parent) && (!isLocalResultPath(workspace, parent) || !fs.statSync(parent).isDirectory())) {
    throw new Error(localize('replication.invalidDirectory'));
  }
  let index = 1;
  while (entryExists(path.join(parent, 'repeat-' + index))) { index++; }
  const validateInput = (value: string) => validateBatchName(workspace, parent, value);
  const name = await vscode.window.showInputBox({
    prompt: localize('replication.batchName'), value: 'repeat-' + index, validateInput,
  });
  if (name === undefined) { return; }
  const seed = await chooseNumber('replication.firstSeed', '1', 0, maximumSeed);
  if (seed === undefined) { return; }
  const count = await chooseNumber('replication.count', String(Math.min(3, maximumSeed - seed + 1)), 1, maximumSeed - seed + 1);
  if (count === undefined) { return; }
  const action = await vscode.window.showQuickPick([
    { label: localize('replication.planOnly'), run: false },
    { label: localize('replication.planAndRun'), run: true },
  ], { placeHolder: localize('replication.chooseAction') });
  if (!action) { return; }

  workspaceExperiment(item, true);
  const error = validateInput(name);
  if (error) { throw new Error(error); }
  const batch = path.join(parent, name);
  const python = pythonFor(context, workspace);
  await executeFile(python, [launcher, 'run-experiment', 'plan-batch', '--batch', batch,
    '--init-config', config, '--steps', steps, '--seed', String(seed), '--repetitions', String(count)],
  { cwd: workspace });
  if (action.run) {
    await runBatch(folder, python, launcher, batch);
  } else {
    void vscode.window.showInformationMessage(localize('replication.registered', name));
  }
}

async function continueBatch(context: vscode.ExtensionContext, item?: ProjectItem): Promise<void> {
  const { folder, workspace, directory, launcher } = workspaceExperiment(item, false);
  const planPath = path.join(directory, 'plan.json');
  if (!localFile(workspace, planPath) || !localFile(workspace, path.join(directory, 'plan.sha256'))) {
    throw new Error(localize('replication.invalidPlan'));
  }
  const plan = JSON.parse(await fs.promises.readFile(planPath, 'utf8'));
  // The SDK starts child processes in the workspace recorded at registration.
  if (typeof plan.workspace !== 'string' || !path.isAbsolute(plan.workspace) || !fs.existsSync(plan.workspace)
      || fs.realpathSync.native(plan.workspace) !== fs.realpathSync.native(workspace)) {
    throw new Error(localize('replication.movedPlan'));
  }
  await runBatch(folder, pythonFor(context, workspace), launcher, directory);
}

export function registerReplicationCommands(context: vscode.ExtensionContext): void {
  const handle = (command: (context: vscode.ExtensionContext, item?: ProjectItem) => Promise<void>) =>
    async (item?: ProjectItem) => {
      try { await command(context, item); }
      catch (error) {
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      }
    };
  context.subscriptions.push(
    vscode.commands.registerCommand('aiSocialScientist.experimentRepeat', handle(createBatch)),
    vscode.commands.registerCommand('aiSocialScientist.runReplicationBatch', handle(continueBatch)),
    vscode.commands.registerCommand('aiSocialScientist.viewReplicationPlan', async (item?: ProjectItem) => {
      const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!workspace || item?.type !== 'replicationBatch' || !item.directoryPath) { return; }
      const plan = path.join(item.directoryPath, 'plan.json');
      if (localFile(workspace, plan)) {
        await vscode.commands.executeCommand('aiSocialScientist.viewJsonFile', plan);
      } else {
        void vscode.window.showErrorMessage(localize('replication.invalidPlan'));
      }
    }),
  );
}
