import { agentCommand } from './agentTerminal';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as cp from 'child_process';
import { parse as parseToml } from 'smol-toml';
import { parseTOML } from 'toml-eslint-parser';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { writeCliConfig } from './cliConfigFiles';
import {
  getOrCreateGatewayAuthToken,
  buildLocalGatewayBaseUrl,
} from './aiCliGatewayUpstream';
import { versionedProviderBaseUrl } from '../aiCli/providerBaseUrl';
import { resolveProviderBaseUrl } from '../aiCli/officialEndpoints';
import {
  CODEX_MODEL_CATALOG_FILENAME,
  CODEX_ONE_M_AUTO_COMPACT_LIMIT,
  inferCodexContextWindow,
  buildCodexModelCatalogDocument,
  resolveCodexModelCatalogPath,
} from './codexModelCatalog';
import {
  CODEX_WEB_SEARCH_DISABLED_VALUE,
  shouldDisableCodexWebSearch,
} from './codexWebSearchPolicy';

export const CODEX_GATEWAY_PROVIDER_ID = 'agentsociety-gateway';
export const CODEX_DIRECT_PROVIDER_ID = 'agentsociety-codex';

export type CodexProviderPatch = {
  baseUrl: string;
  apiKey: string;
  model?: string;
  codexEnable1m?: boolean;
  codexContextWindow?: number;
  codexAutoCompactLimit?: number;
};

export function resolveCodexHome(): string {
  const codexHome = process.env.CODEX_HOME?.trim();
  return codexHome || path.join(os.homedir(), '.codex');
}

export function resolveCodexConfigPath(): string {
  return path.join(resolveCodexHome(), 'config.toml');
}

/** Ask the installed CLI about its sign-in method. API-key login is not a subscription. */
export function detectCodexOfficialLogin(): Promise<boolean> {
  return new Promise(resolve => {
    cp.execFile(
      agentCommand('codex'), ['login', 'status'],
      { cwd: os.homedir(), timeout: 5_000, maxBuffer: 64 * 1024, windowsHide: true, shell: process.platform === 'win32' },
      (error, stdout, stderr) => {
        resolve(!error && /\blogged\s+in\s+using\s+chatgpt\b/i.test(stdout + '\n' + stderr));
      }
    );
  });
}

export function readCodexConfigText(): string {
  const configPath = resolveCodexConfigPath();
  if (!fs.existsSync(configPath)) {
    return '';
  }
  return fs.readFileSync(configPath, 'utf-8');
}

export function writeCodexConfigText(text: string): void {
  const normalized = text.endsWith('\n') ? text : `${text}\n`;
  parseCodexConfigText(normalized);
  writeCliConfig(resolveCodexConfigPath(), normalized);
}

function parseCodexConfigText(text: string): Record<string, unknown> {
  try {
    return parseToml(text) as Record<string, unknown>;
  } catch {
    // Parser diagnostics can contain credential-bearing source lines.
    throw new Error('Invalid Codex config.toml');
  }
}

type Config = Record<string, unknown>;
type Fields = Record<string, string | number | undefined>;
const gateway = CODEX_GATEWAY_PROVIDER_ID;
const direct = CODEX_DIRECT_PROVIDER_ID;
const connectionKeys = ['model_provider', 'experimental_bearer_token', 'openai_base_url', 'chatgpt_base_url'];

/** Use source ranges so comments, multiline strings, subtables and arrays of tables stay intact. */
function splitRoute(text: string, fields: string[]) {
  const header: string[] = [];
  const blocks: string[] = [];
  let rest = '';
  let offset = 0;
  for (const node of parseTOML(text).body[0].body) {
    const keys = node.key.keys.map(key => key.type === 'TOMLBare' ? key.name : key.value);
    const isField = node.type === 'TOMLKeyValue' && keys.length === 1 && fields.includes(keys[0]);
    const provider = keys[0] === 'model_providers' && (keys[1] === direct || keys[1] === gateway);
    if (!isField && !provider) { continue; }
    const start = text.lastIndexOf('\n', node.range[0] - 1) + 1;
    const lineEnd = text.indexOf('\n', node.range[1]);
    const end = lineEnd < 0 ? text.length : lineEnd + 1;
    rest += text.slice(offset, start);
    const destination = node.type === 'TOMLTable' ? blocks : header;
    destination.push(text.slice(start, end).trimEnd());
    offset = end;
  }
  return { header, blocks, rest: rest + text.slice(offset) };
}

function joinRoute(base: string, header: string[], rest: string, blocks: string[]) {
  const newline = base.includes('\r\n') ? '\r\n' : '\n';
  return [...header, rest.trimEnd(), ...blocks].filter(Boolean).join(newline) + newline;
}

function selectedProfile(config: Config) {
  if (typeof config.profile !== 'string') { return; }
  return (config.profiles as Record<string, Config> | undefined)?.[config.profile];
}

function providerBlock(config: Config, id: unknown) {
  if (typeof id !== 'string') { return; }
  return (config.model_providers as Record<string, Config> | undefined)?.[id];
}

function clearOverrides(config: Config): Fields {
  const fields: Fields = { experimental_bearer_token: undefined };
  const profile = selectedProfile(config);
  if (profile && connectionKeys.some(key => profile[key] !== undefined)) { fields.profile = undefined; }
  return fields;
}

function clearCatalogPolicy(config: Config, fields: Fields): void {
  if (String(config.model_catalog_json).split(/[\\/]/).pop() !== CODEX_MODEL_CATALOG_FILENAME) { return; }
  fields.model_catalog_json = undefined;
  fields.model_auto_compact_token_limit = undefined;
  if (config.web_search === CODEX_WEB_SEARCH_DISABLED_VALUE) { fields.web_search = undefined; }
}

/** Explicit ChatGPT selection releases custom routes without deleting third-party definitions. */
export function applyCodexOfficialSubscription(): void {
  const text = readCodexConfigText();
  const config = parseCodexConfigText(text);
  const fields = clearOverrides(config);
  for (const key of connectionKeys) { fields[key] = undefined; }
  if (config.model_provider && config.model_provider !== 'openai') { fields.model = undefined; }
  clearCatalogPolicy(config, fields);
  const { rest } = splitRoute(text, Object.keys(fields));
  if (text !== rest) { writeCodexConfigText(rest); }
}

function providerConfig(text: string, provider: CodexProviderPatch, port?: number) {
  const config = parseCodexConfigText(text);
  const id = port ? gateway : direct;
  const url = port ? buildLocalGatewayBaseUrl(port) + '/v1'
    : versionedProviderBaseUrl(resolveProviderBaseUrl(provider.baseUrl, 'openai'));
  const token = port ? getOrCreateGatewayAuthToken() : provider.apiKey.trim();
  const fields: Fields = { ...clearOverrides(config), model_provider: id };
  const model = provider.model?.trim();
  let catalog: string | undefined;
  if (model) {
    const contextWindow = provider.codexContextWindow && provider.codexContextWindow > 0
      ? provider.codexContextWindow : inferCodexContextWindow(model, provider.codexEnable1m);
    const payload = buildCodexModelCatalogDocument([{
      modelId: model, displayName: model, contextWindow, effectiveContextPercent: provider.codexEnable1m ? 100 : undefined,
    }]);
    catalog = JSON.stringify(payload, null, 2) + '\n';
    fields.model = model;
    fields.model_catalog_json = CODEX_MODEL_CATALOG_FILENAME;
    fields.model_auto_compact_token_limit = provider.codexEnable1m
      ? (provider.codexAutoCompactLimit && provider.codexAutoCompactLimit > 0 ? provider.codexAutoCompactLimit : CODEX_ONE_M_AUTO_COMPACT_LIMIT)
      : undefined;
    if (shouldDisableCodexWebSearch(provider.baseUrl, model)) { fields.web_search = CODEX_WEB_SEARCH_DISABLED_VALUE; }
    else if (config.web_search === CODEX_WEB_SEARCH_DISABLED_VALUE) { fields.web_search = undefined; }
  } else {
    if (config.model_provider === gateway || config.model_provider === direct) { fields.model = undefined; }
    clearCatalogPolicy(config, fields);
  }
  const { rest } = splitRoute(text, Object.keys(fields));
  const header = Object.entries(fields).flatMap(([key, value]) => value === undefined ? [] : [key + ' = ' + JSON.stringify(value)]);
  const projected = joinRoute(text, header, rest, [
    '[model_providers.' + id + ']',
    port ? 'name = "AgentSociety Gateway"' : 'name = "AgentSociety Codex"',
    'base_url = ' + JSON.stringify(url),
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'supports_websockets = false',
    'experimental_bearer_token = ' + JSON.stringify(token),
  ]);
  parseCodexConfigText(projected);
  return { projected, catalog, url, token, fields };
}

function writeProviderConfig(plan: ReturnType<typeof providerConfig>) {
  if (plan.catalog !== undefined) { writeCliConfig(resolveCodexModelCatalogPath(), plan.catalog); }
  writeCliConfig(resolveCodexConfigPath(), plan.projected);
}

export function applyCodexDirectProvider(provider: CodexProviderPatch): void {
  writeProviderConfig(providerConfig(readCodexConfigText(), provider));
}

type DirectFiles = { config: string | null; catalog: string | null };
type Backup = DirectFiles & {
  path?: string;
  applied?: { url: string; token: string; fields: Record<string, string | number | null>; catalogHash?: string };
};

function directConfig(snapshot: string): Backup {
  const backup: Backup = snapshot.startsWith('{') ? JSON.parse(snapshot) : { config: snapshot, catalog: null };
  if (parseCodexConfigText(backup.config ?? '').model_provider === gateway) {
    throw new Error('Invalid Codex direct configuration backup');
  }
  return backup;
}

function catalogHash(text: string | undefined | null) {
  return text === null || text === undefined ? undefined : createHash('sha256').update(text).digest('hex');
}

function readLive(): DirectFiles {
  const read = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  return { config: read(resolveCodexConfigPath()), catalog: read(resolveCodexModelCatalogPath()) };
}

function ownsGateway(config: Config, backup: Backup): boolean {
  if (config.model_provider !== gateway || (backup.path && backup.path !== resolveCodexConfigPath())) { return false; }
  const entry = providerBlock(config, gateway);
  if (!backup.applied) { return /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(String(entry?.base_url)); }
  return entry?.base_url === backup.applied.url && entry.experimental_bearer_token === backup.applied.token;
}

/** On clean shutdown trust/MCP edits are independent of the selected account. */
export function matchesCodexBackup(text: string, snapshot: string): boolean {
  const saved = directConfig(snapshot);
  if (saved.path && saved.path !== resolveCodexConfigPath()) { return false; }
  const live = parseCodexConfigText(text);
  if (live.model_provider === gateway) { return ownsGateway(live, saved); }
  const original = parseCodexConfigText(saved.config ?? '');
  return connectionKeys.every(key => original[key] === live[key])
    && original.profile === live.profile && isDeepStrictEqual(selectedProfile(original), selectedProfile(live))
    && isDeepStrictEqual(providerBlock(original, original.model_provider), providerBlock(live, live.model_provider))
    && isDeepStrictEqual(providerBlock(original, selectedProfile(original)?.model_provider),
      providerBlock(live, selectedProfile(live)?.model_provider));
}

/** Undo only fields still set to our values. Keep later edits even to model and search policy. */
function restoredFiles(live: DirectFiles, backup: Backup): DirectFiles {
  const text = live.config ?? '';
  const current = parseCodexConfigText(text);
  const original = backup.config ?? '';
  const fields = backup.applied
    ? Object.entries(backup.applied.fields).filter(([key, value]) => (current[key] ?? null) === value).map(([key]) => key)
    : ['model_provider', 'model', 'experimental_bearer_token', 'model_catalog_json', 'model_auto_compact_token_limit', 'web_search'];
  const before = splitRoute(original, fields);
  const after = splitRoute(text, fields);
  const config = before.rest.trim() === after.rest.trim() ? backup.config : joinRoute(original, before.header, after.rest, before.blocks);
  parseCodexConfigText(config ?? '');
  // Older backups contained only TOML. They never owned a copy of the catalog.
  const keepCatalog = !backup.applied || catalogHash(live.catalog) !== backup.applied.catalogHash;
  return { config, catalog: keepCatalog ? live.catalog : backup.catalog };
}

/** Persist the direct files and exact connection identity before publishing the new route. */
export function prepareCodexGateway(port: number, provider: CodexProviderPatch, previous?: string) {
  const live = readLive();
  const current = parseCodexConfigText(live.config ?? '');
  let original = live;
  if (current.model_provider === gateway) {
    const saved = previous === undefined ? undefined : directConfig(previous);
    if (!saved || !ownsGateway(current, saved)) { throw new Error('Codex connection changed externally'); }
    original = restoredFiles(live, saved);
  }
  const plan = providerConfig(original.config ?? '', provider, port);
  const fields = Object.fromEntries(Object.entries(plan.fields).map(([key, value]) => [key, value ?? null]));
  const backup = JSON.stringify({ ...original, path: resolveCodexConfigPath(),
    applied: { url: plan.url, token: plan.token, fields, catalogHash: catalogHash(plan.catalog) } });
  return {
    backup,
    apply() {
      if (!isDeepStrictEqual(live, readLive())) { throw new Error('Codex settings changed while enabling the proxy'); }
      writeProviderConfig(plan);
    },
  };
}

export function releaseCodexGatewayTakeover(snapshot: string | undefined): void {
  if (snapshot === undefined) { return; }
  const live = readLive();
  const saved = directConfig(snapshot);
  if (!ownsGateway(parseCodexConfigText(live.config ?? ''), saved)) { return; }
  const restored = restoredFiles(live, saved);
  if (live.catalog !== restored.catalog) { writeCliConfig(resolveCodexModelCatalogPath(), restored.catalog ?? undefined); }
  writeCliConfig(resolveCodexConfigPath(), restored.config ?? undefined);
}
