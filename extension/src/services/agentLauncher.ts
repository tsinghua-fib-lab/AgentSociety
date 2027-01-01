import * as os from 'node:os';
import * as vscode from 'vscode';
import { antigravitySessionArgs } from './agentTerminal';
import { agents, type AgentTool } from '../aiCli/agentTools';

export function openAgentTerminal(
  tool: AgentTool, executable: string, args: string[] = [], env?: Record<string, string>
): vscode.Terminal {
  if (tool === 'antigravity' && !args.length) {
    args = antigravitySessionArgs(Boolean(env?.GEMINI_API_KEY));
  }
  const shim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable);
  const terminal = vscode.window.createTerminal({
    name: agents[tool].name, isTransient: true,
    cwd: vscode.workspace.workspaceFolders?.[0]?.uri ?? os.homedir(),
    shellPath: shim ? 'cmd.exe' : executable,
    shellArgs: shim ? ['/d', '/c', '"' + executable + '"', ...args] : args,
    env,
  });
  terminal.show();
  return terminal;
}
