import * as vscode from 'vscode';
import type { ApiClient } from './apiClient';
import { bindJsonEditor } from './jsonDocumentEditor';
import { BackendAccessError } from './services/backendService';

export class SimSettingsEditorProvider implements vscode.CustomTextEditorProvider {
  constructor(private readonly context: vscode.ExtensionContext, private readonly api: ApiClient) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    bindJsonEditor(this.context, panel, document, 'simSettings', async () => {
      const [agents, environments] = await Promise.allSettled([
        this.api.getAgentClasses(), this.api.getEnvModules(),
      ]);
      const error = [agents, environments].find(result => result.status === 'rejected');
      if (error?.status === 'rejected' && error.reason instanceof BackendAccessError) {
        void vscode.window.showErrorMessage(error.reason.message);
      }
      return {
        agentClasses: agents.status === 'fulfilled' && agents.value.success ? agents.value.agents : {},
        envModules: environments.status === 'fulfilled' && environments.value.success ? environments.value.modules : {},
      };
    });
  }
}
