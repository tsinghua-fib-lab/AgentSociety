import * as vscode from 'vscode';

export function registerQuickStart(extensionId: string): vscode.Disposable {
  const walkthrough = `${extensionId}#aiSocialScientist.gettingStarted`;
  const open = () => vscode.commands.executeCommand('workbench.action.openWalkthrough', walkthrough, false);
  let firstWebOpen = vscode.env.uiKind === vscode.UIKind.Web;

  return vscode.commands.registerCommand('aiSocialScientist.openWalkthrough', async () => {
    await open();
    // On a fresh code-server session the native editor can select its built-in
    // tutorial before extension walkthroughs register. Retarget that same tab once.
    if (firstWebOpen) {
      firstWebOpen = false;
      await open();
    }
  });
}
