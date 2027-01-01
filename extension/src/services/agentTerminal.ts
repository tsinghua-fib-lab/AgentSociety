import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { agents, agentTools, type AgentTool } from '../aiCli/agentTools';

let directory: string | undefined;
let usageCommand: string | undefined;

// Use a private directory on the extension host. Never change the user's shell PATH.
export function configureAgentDirectory(storage: string, extensionPath: string): void {
  directory = path.join(storage, 'agent-tools');
  const args = [process.execPath, path.join(extensionPath, 'resources', 'antigravity-usage.cjs'),
    path.join(storage, 'antigravity-usage')];
  // agy runs this command with sh -c or cmd /c. Only extension-owned absolute paths are used.
  if (process.platform === 'win32') {
    usageCommand = args.some(arg => /[%!"]/.test(arg)) ? undefined :
      'set "ELECTRON_RUN_AS_NODE=1" && ' + args.map(arg => '"' + arg + '"').join(' ');
  } else {
    usageCommand = 'ELECTRON_RUN_AS_NODE=1 ' + args.map(arg => "'" + arg.replace(/'/g, "'\\''") + "'").join(' ');
  }
}

export function antigravitySessionArgs(gemini: boolean, home = os.homedir()): string[] {
  let command = usageCommand;
  try {
    const config = readFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8');
    if ('statusLine' in JSON.parse(config)) { command = undefined; }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { command = undefined; }
  }
  if (!command && !gemini) { return []; }
  return ['--settings', JSON.stringify({
    modelProvider: gemini ? 'gemini' : undefined,
    statusLine: command ? { type: 'command', command, stack_with_default: true } : undefined,
  })];
}

export function agentDirectory(tool: AgentTool): string {
  if (!directory || !agentTools.includes(tool)) { throw new Error('invalid_tool'); }
  return path.join(directory, tool);
}

interface AgentSelection { current?: string; previous?: string }

export function selectedAgent(tool: AgentTool): AgentSelection {
  if (!directory) { return {}; }
  try {
    const data = JSON.parse(readFileSync(path.join(agentDirectory(tool), 'selected.json'), 'utf8'));
    const valid = (s: unknown) => typeof s === 'string' && /^release-[a-zA-Z0-9]{6}$/.test(s) ? s : undefined;
    return { current: valid(data.current), previous: valid(data.previous) };
  } catch { return {}; }
}

export function releaseBinary(tool: AgentTool, release: string): string {
  return path.join(agentDirectory(tool), release, 'bin', agents[tool].command);
}

function fallbackBin(tool: AgentTool, home: string): string {
  if (process.platform === 'win32' && tool === 'antigravity') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agy', 'bin');
  }
  return path.join(home, '.local', 'bin');
}

export async function findProgram(name: string, dirs: string[]): Promise<string | undefined> {
  for (const dir of new Set(dirs)) {
    if (!path.isAbsolute(dir)) { continue; }
    for (const suffix of process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']) {
      const file = path.join(dir, name + suffix);
      try {
        await fs.access(file, constants.X_OK);
        if ((await fs.stat(file)).isFile()) { return file; }
      } catch { /* Continue down PATH. */ }
    }
  }
}

export function systemAgent(tool: AgentTool, searchPath = process.env.PATH, home = os.homedir()) {
  return findProgram(agents[tool].command, [...(searchPath ?? '').split(path.delimiter), fallbackBin(tool, home)]);
}

export async function agentExecutable(tool: AgentTool, searchPath = process.env.PATH, home = os.homedir()) {
  if (!agentTools.includes(tool)) { return; }
  const { current } = selectedAgent(tool);
  if (current) { return releaseBinary(tool, current); }
  return systemAgent(tool, searchPath, home);
}

// Used by the login, usage and restart paths. Preserve shell resolution for system installs.
export function agentCommand(tool: AgentTool): string {
  const { current } = selectedAgent(tool);
  if (current) { return releaseBinary(tool, current); }
  const name = agents[tool].command;
  if (directory && process.platform !== 'win32') {
    const fallback = path.join(fallbackBin(tool, os.homedir()), name);
    try {
      accessSync(fallback, constants.X_OK);
      if (statSync(fallback).isFile()) {
        for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
          if (!path.isAbsolute(dir)) { continue; }
          try { accessSync(path.join(dir, name), constants.X_OK); return name; } catch { /* Continue. */ }
        }
        return fallback;
      }
    } catch { /* No per-user installation. */ }
  }
  return name;
}
