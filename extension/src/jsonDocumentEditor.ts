import * as vscode from 'vscode';
import { currentTheme, syncWebviewTheme } from './webviewTheme';
import { getCurrentLanguageCode, syncWebviewLanguage } from './i18n';

export async function saveJsonDocument(
  document: vscode.TextDocument, version: number, content: string
): Promise<boolean> {
  if (version !== document.version) { return false; }
  if (document.eol === vscode.EndOfLine.CRLF) { content = content.replace(/\r?\n/g, '\r\n'); }
  if (content !== document.getText()) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), content);
    if (!await vscode.workspace.applyEdit(edit)) { return false; }
  }
  return document.getText() === content && await document.save();
}

/** Both editors use the open document as their source of truth, including undo and redo. */
export function bindJsonEditor(
  context: vscode.ExtensionContext, panel: vscode.WebviewPanel, document: vscode.TextDocument,
  name: 'simSettings' | 'initConfig', loadMetadata?: () => Promise<object>
): void {
  const root = vscode.Uri.joinPath(context.extensionUri, 'out', 'webview');
  const view = panel.webview;
  view.options = { enableScripts: true, localResourceRoots: [root] };
  const script = view.asWebviewUri(vscode.Uri.joinPath(root, name + '.js'));
  const snapshot = () => ({ text: document.getText(), version: document.version });
  const changes = vscode.workspace.onDidChangeTextDocument(event => {
    if (event.document === document && event.contentChanges.length) {
      void view.postMessage({ command: 'update', ...snapshot() });
    }
  });
  const messages = view.onDidReceiveMessage(async message => {
    if (message.command === 'requestData') {
      const metadata = await loadMetadata?.();
      await view.postMessage({ command: 'initialData', ...metadata, ...snapshot() });
    } else if (message.command === 'save') {
      let success = false;
      try {
        success = await saveJsonDocument(document, message.version, message.content);
      } catch (error) {
        console.error('Configuration save failed', error);
      }
      await view.postMessage({ command: 'saveResult', success, ...snapshot() });
    }
  });
  panel.onDidDispose(() => { changes.dispose(); messages.dispose(); });
  syncWebviewTheme(panel);
  syncWebviewLanguage(panel);
  view.html = `<!doctype html><html lang="${getCurrentLanguageCode()}"><head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${view.cspSource} data:; style-src ${view.cspSource} 'unsafe-inline'; script-src ${view.cspSource}">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body {margin:0;padding:0;color:var(--vscode-editor-foreground);background:var(--vscode-editor-background)}</style>
    </head><body data-as-theme="${currentTheme()}"><div id="root"></div><script src="${script}"></script></body></html>`;
}
