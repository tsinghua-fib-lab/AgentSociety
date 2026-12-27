import * as vscode from 'vscode';
import { bindJsonEditor } from './jsonDocumentEditor';

export class InitConfigEditorProvider implements vscode.CustomTextEditorProvider {
  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    bindJsonEditor(this.context, panel, document, 'initConfig');
  }
}
