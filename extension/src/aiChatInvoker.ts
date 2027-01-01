import * as vscode from 'vscode';
import { agents, enabledAgents, type AgentTool } from './aiCli/agentTools';
import { localize } from './i18n';
import { openAgentTerminal } from './services/agentLauncher';
import { agentExecutable } from './services/agentTerminal';
import { getMainOutputChannel } from './shared/outputChannels';

const editors = {
  claude: { extensionId: 'anthropic.claude-code', command: 'claude-vscode.editor.open' },
  codex: { extensionId: 'openai.chatgpt', command: 'chatgpt.openSidebar' },
};

const chatId = (tool: AgentTool) => tool === 'claude' ? 'claude-code' : tool;

type ChatProvider = { tool: AgentTool; id: string; open: () => unknown };

export class AIChatInvoker {
  constructor(private readonly state: vscode.Memento, private readonly showTools: () => void) {}

  private async availableProviders(only?: AgentTool): Promise<ChatProvider[]> {
    const tools = enabledAgents(this.state).filter(tool => !only || tool === only);
    const commands = new Set(tools.some(tool => tool !== 'antigravity') ? await vscode.commands.getCommands(true) : []);
    const result: ChatProvider[] = [];
    for (const tool of tools) {
      const id = chatId(tool);
      if (tool !== 'antigravity') {
        const { command, extensionId } = editors[tool];
        // A contributed command may still be waiting for its first activation.
        const manifest = vscode.extensions.getExtension(extensionId)?.packageJSON;
        if (commands.has(command) ||
            manifest?.contributes?.commands?.some((entry: { command: string }) => entry.command === command)) {
          result.push({ id, tool, open: () => vscode.commands.executeCommand(command) });
          continue;
        }
      }
      if (!vscode.workspace.isTrusted) { continue; }
      const executable = await agentExecutable(tool);
      if (executable) {
        result.push({ id, tool, open: () => openAgentTerminal(tool, executable) });
      }
    }
    return result;
  }

  private preferredId(): string {
    return vscode.workspace.getConfiguration('aiSocialScientist').get<string>('preferredAiChat', '');
  }

  private async choose(available: ChatProvider[], title: string): Promise<ChatProvider | undefined> {
    if (!available.length) {
      this.showTools();
      return undefined;
    }
    const preferred = this.preferredId();
    const choice = await vscode.window.showQuickPick(available.map(provider => ({
      label: agents[provider.tool].name,
      description: provider.id === preferred ? localize('extension.aiChat.currentDefault') : undefined,
      provider,
    })), { title });
    return choice?.provider;
  }

  async invokeChat(only?: AgentTool): Promise<boolean> {
    const preferred = this.preferredId();
    const target = only ?? enabledAgents(this.state).find(tool => chatId(tool) === preferred);
    const available = await this.availableProviders(target);
    const provider = available.length === 1
      ? available[0] : await this.choose(available, localize('extension.aiChat.chooseOnce'));
    if (!provider) { return false; }
    try {
      await provider.open();
      return true;
    } catch (error) {
      getMainOutputChannel().appendLine(`[Chat] ${provider.id}: ${error}`);
      void vscode.window.showErrorMessage(localize('extension.aiChat.openFailed', agents[provider.tool].name));
      return false;
    }
  }

  async pickProvider(): Promise<void> {
    const provider = await this.choose(await this.availableProviders(), localize('extension.aiChat.chooseDefault'));
    if (provider) {
      const config = vscode.workspace.getConfiguration('aiSocialScientist');
      const target = config.inspect<string>('preferredAiChat')?.workspaceValue === undefined
        ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;
      await config.update('preferredAiChat', provider.id, target);
    }
  }
}
