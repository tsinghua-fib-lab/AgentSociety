import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import lt from 'semver/functions/lt';
import writeFileAtomic from 'write-file-atomic';
import { agentTools, type AgentAction, type AgentProblem, type AgentStatus, type AgentTool } from '../aiCli/agentTools';
import { agentDirectory, releaseBinary, selectedAgent, systemAgent } from './agentTerminal';
import { binaryVersion, npmProgram, readRelease, stageRelease, supportedAgentHost, type AgentRelease } from './agentReleases';
import type { OutboundProxyConfig } from './gatewayOutboundProxy';

type Release = AgentRelease & { checkedAt: number };
const lifetime = 6 * 60 * 60 * 1000;

export class AgentMaintenance {
  private readonly cache = new Map<AgentTool, Release>();
  private readonly checks = new Map<AgentTool, Promise<Release>>();
  private readonly jobs = new Map<AgentTool, AgentAction>();

  constructor(private readonly source = { readRelease, stageRelease, binaryVersion, systemAgent, npmProgram, supportedAgentHost }) {}

  private release(tool: AgentTool, proxy: OutboundProxyConfig | null, force: boolean) {
    const pending = this.checks.get(tool);
    if (pending) { return pending; }
    const saved = this.cache.get(tool);
    if (!force && saved && Date.now() - saved.checkedAt < lifetime) { return Promise.resolve(saved); }
    const check = this.source.readRelease(tool, proxy).then(data => {
      const result = { ...data, checkedAt: Date.now() };
      this.cache.set(tool, result);
      return result;
    }).catch(error => {
      this.cache.delete(tool);
      throw error;
    }).finally(() => this.checks.delete(tool));
    this.checks.set(tool, check);
    return check;
  }

  async inspect(tool: AgentTool, proxy: OutboundProxyConfig | null, force = false): Promise<AgentStatus> {
    const { current } = selectedAgent(tool);
    const file = current ? releaseBinary(tool, current) : await this.source.systemAgent(tool);
    const supported = this.source.supportedAgentHost(tool);
    const [version, remote] = await Promise.all([
      file ? this.source.binaryVersion(file) : undefined,
      supported ? this.release(tool, proxy, force).catch(() => undefined) : undefined,
    ]);
    const status: AgentStatus = {
      path: file, version, latest: remote?.version, busy: this.jobs.get(tool),
    };
    if (!supported) { status.problem = 'unsupported'; }
    else if (!remote) { status.problem = 'offline'; }
    else if (file && !version) { status.problem = 'version'; }
    else if (!file || (version && lt(version, remote.version))) {
      if (tool !== 'antigravity' && !(await this.source.npmProgram())) { status.problem = 'npm'; }
      else { status.action = file ? 'update' : 'install'; }
    }
    return status;
  }

  async change(tool: AgentTool, action: AgentAction, expected: string | undefined, proxy: OutboundProxyConfig | null): Promise<AgentProblem | undefined> {
    if (!agentTools.includes(tool)) { return 'stale'; }
    if (this.jobs.has(tool)) { return 'busy'; }
    this.jobs.set(tool, action);
    let staging: string | undefined;
    try {
      const root = agentDirectory(tool);
      const selector = path.join(root, 'selected.json');
      const before = selectedAgent(tool);
      const status = await this.inspect(tool, proxy);
      const release = this.cache.get(tool);
      if (status.problem) { return status.problem; }
      if (action !== status.action || !release || release.version !== expected) { return 'stale'; }
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      staging = await fs.mkdtemp(path.join(root, 'release-'));
      const current = path.basename(staging);
      await this.source.stageRelease(tool, release, staging, proxy);
      if (await this.source.binaryVersion(releaseBinary(tool, current)) !== release.version) { return 'verification'; }
      if (selectedAgent(tool).current !== before.current) { return 'stale'; }
      // Only a verified new copy becomes visible. The previous one remains available to running sessions.
      await writeFileAtomic(selector, JSON.stringify({ current, previous: before.current }), { mode: 0o600 });
      staging = undefined;
      if (before.previous && before.previous !== before.current) {
        await fs.rm(path.join(root, before.previous), { recursive: true, force: true }).catch(() => {});
      }
    } catch (error) {
      return error instanceof Error && error.message === 'verification' ? 'verification' : 'installFailed';
    } finally {
      if (staging) { await fs.rm(staging, { recursive: true, force: true }).catch(() => {}); }
      this.jobs.delete(tool);
    }
  }
}

export const agentMaintenance = new AgentMaintenance();
