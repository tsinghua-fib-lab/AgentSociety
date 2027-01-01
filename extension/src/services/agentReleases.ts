import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as https from 'node:https';
import type { IncomingMessage } from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import parseVersion from 'semver/functions/parse';
import type { AgentTool } from '../aiCli/agentTools';
import { buildOutboundProxyUrl, createOutboundProxyAgent, type OutboundProxyConfig } from './gatewayOutboundProxy';
import { findProgram } from './agentTerminal';

const packages = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' };
const googleUpdates = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/';
const run = promisify(execFile);
export type AgentRelease = { version: string; url?: string; sha512?: string };

export function supportedAgentHost(tool: AgentTool) {
  return ['linux', 'darwin'].includes(process.platform) && ['x64', 'arm64'].includes(process.arch) &&
    !(tool === 'antigravity' && process.platform === 'linux' && !(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header.glibcVersionRuntime);
}

// Release names become install targets. Only accept an exact stable version.
function stableVersion(value: unknown): string | undefined {
  if (typeof value !== 'string') { return; }
  const parsed = parseVersion(value);
  return parsed && !parsed.prerelease.length && parsed.version === value ? value : undefined;
}

export function parseRelease(tool: AgentTool, data: unknown): AgentRelease {
  const { name, version: rawVersion, url, sha512 } = data as Record<string, unknown>;
  const version = stableVersion(rawVersion);
  if (!version) { throw new Error('version'); }
  if (tool !== 'antigravity') {
    if (name !== packages[tool]) { throw new Error('package'); }
    return { version };
  }
  if (typeof url !== 'string' || !/^https:\/\/storage\.googleapis\.com\/antigravity-public\/antigravity-cli\/[a-zA-Z0-9._/-]+$/.test(url) ||
      url.includes('..') || typeof sha512 !== 'string' || !/^[a-f0-9]{128}$/.test(sha512)) { throw new Error('manifest'); }
  return { version, url, sha512 };
}

function get(url: string, proxy: OutboundProxyConfig | null, timeout: number): Promise<IncomingMessage> {
  const env = process.env.HTTPS_PROXY || process.env.https_proxy;
  const agent = createOutboundProxyAgent(proxy ?? (env ? { url: env } : null));
  return new Promise((resolve, reject) => {
    const req = https.get(url, { agent, signal: AbortSignal.timeout(timeout) }, res => {
      if (res.statusCode === 200) { resolve(res); }
      else { res.destroy(); reject(new Error('http')); }
    });
    req.once('error', reject);
    req.once('close', () => agent?.destroy());
  });
}

// Google publishes the platform manifest used by its installer. Never execute a fetched shell script.
export async function readRelease(tool: AgentTool, proxy: OutboundProxyConfig | null): Promise<AgentRelease> {
  const url = tool === 'antigravity'
    ? googleUpdates + process.platform + '_' + (process.arch === 'arm64' ? 'arm64' : 'amd64') + '.json'
    : 'https://registry.npmjs.org/' + encodeURIComponent(packages[tool]) + '/latest';
  const response = await get(url, proxy, 9000);
  let json = '';
  for await (const part of response.setEncoding('utf8')) {
    json += part;
    if (json.length > 256 * 1024) { throw new Error('oversize'); }
  }
  return parseRelease(tool, JSON.parse(json));
}

function toolEnv(home: string) {
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH, LANG: 'C', DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  for (const key of ['SystemRoot', 'TEMP', 'TMPDIR', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE']) {
    if (process.env[key]) { env[key] = process.env[key]; }
  }
  return env;
}

export async function binaryVersion(executable: string): Promise<string | undefined> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'as-agent-version-'));
  try {
    const { stdout } = await run(executable, ['--version'], {
      timeout: 6500, cwd: home, env: toolEnv(home), windowsHide: true, maxBuffer: 32768,
    });
    for (const token of stdout.split(/\s+/)) {
      const version = stableVersion(token.replace(/^v/, ''));
      if (version) { return version; }
    }
  } catch { return; }
  finally { await fs.rm(home, { recursive: true, force: true }); }
}

export function npmProgram() {
  return findProgram('npm', (process.env.PATH ?? '').split(path.delimiter));
}

export async function stageRelease(tool: AgentTool, release: AgentRelease, dir: string, proxy: OutboundProxyConfig | null) {
  const tmp = path.join(dir, 'tmp');
  await fs.mkdir(tmp);
  const env = toolEnv(tmp);
  if (tool === 'antigravity') {
    const archive = path.join(tmp, 'download');
    const response = await get(release.url!, proxy, 180000);
    const hash = createHash('sha512');
    let bytes = 0;
    response.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 512 * 1024 * 1024) { response.destroy(new Error('oversize')); }
      hash.update(chunk);
    });
    await pipeline(response, createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
    if (hash.digest('hex') !== release.sha512) { throw new Error('verification'); }
    const bin = path.join(dir, 'bin');
    await fs.mkdir(bin);
    let binary = archive;
    if (release.url!.endsWith('.tar.gz')) {
      await run('/usr/bin/tar', ['-xzf', archive, '-C', tmp, 'antigravity'], { cwd: tmp, env, timeout: 30000 });
      binary = path.join(tmp, 'antigravity');
    }
    if (!(await fs.lstat(binary)).isFile()) { throw new Error('verification'); }
    await fs.chmod(binary, 0o755);
    await fs.rename(binary, path.join(bin, 'agy'));
  } else {
    const npm = await npmProgram();
    if (!npm) { throw new Error('npm'); }
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy']) {
      if (process.env[key]) { env[key] = process.env[key]; }
    }
    if (proxy?.url) {
      const endpoint = buildOutboundProxyUrl(proxy);
      if (endpoint) { env.HTTPS_PROXY = env.https_proxy = endpoint; }
    }
    await run(npm, ['install', '--global', '--prefix', dir, '--registry=https://registry.npmjs.org/',
      '--no-fund', '--no-audit', '--no-update-notifier', '--fetch-retries=1', '--fetch-timeout=90000',
      packages[tool] + '@' + release.version], { cwd: tmp, env, timeout: 210000, maxBuffer: 256 * 1024 });
  }
  await fs.rm(tmp, { recursive: true, force: true });
}
