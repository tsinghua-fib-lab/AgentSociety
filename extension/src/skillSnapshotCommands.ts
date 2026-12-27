import * as vscode from 'vscode';
import { type BundledSkillManager, isSafeSnapshotTag } from './bundledSkillManager';
import { localize } from './i18n';

/** 命令面板和技能市场共用同一套快照选择、校验与结果提示。 */
export function registerSkillSnapshotCommands(manager: BundledSkillManager): vscode.Disposable {
  async function run(action: 'create' | 'restore', preset?: string): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      void vscode.window.showErrorMessage(localize('projectStructure.noWorkspace'));
      return;
    }
    const names = manager.listManagedSkills();
    if (!names.length) {
      void vscode.window.showWarningMessage(localize('extension.snapshot.noSkills'));
      return;
    }
    const skill = preset && names.includes(preset) ? preset : await vscode.window.showQuickPick(names, {
      placeHolder: localize(action === 'create' ? 'extension.snapshot.selectSource' : 'extension.snapshot.selectTarget'),
    });
    if (!skill) { return; }

    const tag = action === 'create' ? await vscode.window.showInputBox({
      prompt: localize('extension.snapshot.tagPrompt'),
      placeHolder: `stable-${new Date().toISOString().slice(0, 10)}`,
      validateInput: value => isSafeSnapshotTag(value.trim()) ? null : localize('extension.snapshot.invalidTag'),
    }) : await pickSnapshot(skill);
    if (!tag) { return; }
    const result = action === 'create'
      ? manager.createSnapshot(folder.uri.fsPath, skill, tag)
      : manager.restoreSnapshot(folder.uri.fsPath, skill, tag);
    if (result.success) {
      void vscode.window.showInformationMessage(result.message);
    } else {
      void vscode.window.showErrorMessage(result.message);
    }
  }

  async function pickSnapshot(skill: string): Promise<string | undefined> {
    const snapshots = manager.listSnapshots(skill);
    if (!snapshots.length) {
      void vscode.window.showWarningMessage(localize('extension.snapshot.empty', skill));
      return;
    }
    const picked = await vscode.window.showQuickPick(
      snapshots.map(item => ({ label: item.id, description: item.label })),
      { placeHolder: localize('extension.snapshot.selectTag') }
    );
    return picked?.label;
  }

  return vscode.Disposable.from(
    vscode.commands.registerCommand('aiSocialScientist.snapshotCurrentSkill', (preset?: string) => run('create', preset)),
    vscode.commands.registerCommand('aiSocialScientist.restoreSkillSnapshot', (preset?: string) => run('restore', preset))
  );
}
