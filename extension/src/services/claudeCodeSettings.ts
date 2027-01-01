import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isDeepStrictEqual } from 'node:util';
import type { ClaudeCodeConfigValues } from '../webview/configPage/claudeCodeTypes';
import { writeCliConfig } from './cliConfigFiles';

export const CLAUDE_SETTINGS_DIR = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude');
export const CLAUDE_SETTINGS_PATH = path.join(CLAUDE_SETTINGS_DIR, 'settings.json');

type EnvMappedKeys = Exclude<keyof ClaudeCodeConfigValues, 'permissionMode'>;
const modelKeys = ['model', 'sonnetModel', 'opusModel', 'fableModel', 'haikuModel'] as const;
const ENV_KEY_MAP: Record<EnvMappedKeys, string> = {
  apiKey: 'ANTHROPIC_AUTH_TOKEN',
  baseUrl: 'ANTHROPIC_BASE_URL',
  model: 'ANTHROPIC_MODEL',
  sonnetModel: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  opusModel: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  fableModel: 'ANTHROPIC_DEFAULT_FABLE_MODEL',
  haikuModel: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
};

function loadSettings(): Record<string, unknown> {
  if (!fs.existsSync(CLAUDE_SETTINGS_PATH)) { return {}; }
  let settings;
  try { settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_PATH, 'utf-8')); }
  catch { throw new Error('Cannot read Claude Code settings.json'); }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      (settings.env !== undefined && (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env)))) {
    throw new Error('Invalid Claude Code settings.json');
  }
  return settings;
}

export function readClaudeSettingsFile(): Record<string, unknown> {
  try {
    return loadSettings();
  } catch {
    return {};
  }
}

function readPermissionMode(settings: Record<string, unknown>): string {
  const topLevel = typeof settings.permissionMode === 'string' ? settings.permissionMode.trim() : '';
  if (topLevel) {
    return topLevel;
  }
  const permissions = settings.permissions as { defaultMode?: unknown } | undefined;
  return typeof permissions?.defaultMode === 'string' ? permissions.defaultMode.trim() : '';
}

export function extractClaudeConfig(settings: Record<string, unknown>): ClaudeCodeConfigValues {
  const env = (settings.env as Record<string, string> | undefined) ?? {};
  return {
    apiKey: (env[ENV_KEY_MAP.apiKey] ?? '').trim(),
    baseUrl: (env[ENV_KEY_MAP.baseUrl] ?? '').trim(),
    model: env[ENV_KEY_MAP.model] || '',
    sonnetModel: env[ENV_KEY_MAP.sonnetModel] || '',
    opusModel: env[ENV_KEY_MAP.opusModel] || '',
    fableModel: env[ENV_KEY_MAP.fableModel] || '',
    haikuModel: env[ENV_KEY_MAP.haikuModel] || '',
    permissionMode: readPermissionMode(settings),
  };
}

export function readClaudeConfig(strict = false): ClaudeCodeConfigValues {
  return extractClaudeConfig(strict ? loadSettings() : readClaudeSettingsFile());
}

function configuredSettings(existing: Record<string, unknown>, config: ClaudeCodeConfigValues, gateway: boolean) {
  const env = { ...((existing.env as Record<string, string> | undefined) ?? {}) };

  const token = config.apiKey.trim();
  if (token) {
    env[ENV_KEY_MAP.apiKey] = token;
  } else {
    delete env[ENV_KEY_MAP.apiKey];
  }
  delete env.ANTHROPIC_API_KEY;
  const baseUrl = config.baseUrl.trim();
  if (baseUrl) {
    env[ENV_KEY_MAP.baseUrl] = baseUrl;
  } else {
    delete env[ENV_KEY_MAP.baseUrl];
  }

  for (const key of modelKeys) {
    const val = (config[key] || '').trim();
    if (val) {
      env[ENV_KEY_MAP[key]] = val;
    } else {
      delete env[ENV_KEY_MAP[key]];
    }
  }

  if (gateway) {
    env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY ??= '1';
    // ANTHROPIC_MODEL takes precedence over a choice saved by Claude's /model.
    if (typeof existing.model === 'string' && existing.model.trim()) {
      delete env.ANTHROPIC_MODEL;
    }
  }
  const updated: Record<string, unknown> = { ...existing, env };
  const mode = config.permissionMode?.trim();
  if (mode) {
    updated.permissionMode = mode;
    updated.permissions = { ...(existing.permissions as Record<string, unknown>), defaultMode: mode };
  }
  return updated;
}

export function writeClaudeConfig(config: ClaudeCodeConfigValues, gateway = false): void {
  const settings = configuredSettings(loadSettings(), config, gateway);
  writeCliConfig(CLAUDE_SETTINGS_PATH, JSON.stringify(settings, null, 2));
}

export function applyClaudeOfficialSubscription(permissionMode?: string): void {
  writeClaudeConfig({
    apiKey: '', baseUrl: '', model: '', sonnetModel: '', opusModel: '', fableModel: '', haikuModel: '',
    permissionMode: permissionMode ?? '',
  });
}

const routeKeys = [...Object.values(ENV_KEY_MAP), 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY'];

type Settings = Record<string, unknown>;
type DirectSettings = { path?: string; exists: boolean; hadEnv: boolean; values: Settings; applied?: Settings };

function routeValues(settings: Settings): Settings {
  const env = settings.env as Settings | undefined;
  return Object.fromEntries(routeKeys.map(key => [key, env?.[key]]));
}

function restoreSettings(settings: Settings, saved: DirectSettings) {
  const env = { ...(settings.env as Settings) };
  for (const key of routeKeys) {
    if (saved.applied && env[key] !== saved.applied[key]) { continue; }
    if (key in saved.values) { env[key] = saved.values[key]; }
    else { delete env[key]; }
  }
  const direct = { ...settings };
  if (saved.hadEnv || Object.keys(env).length) { direct.env = env; }
  else { delete direct.env; }
  return direct;
}

/** Older hosts saved only the proxy connection. Remove its overrides without inventing credentials. */
export function legacyClaudeBackup(provider?: ClaudeCodeConfigValues): string {
  const applied = routeValues(loadSettings());
  const values = { ...applied };
  delete values.ANTHROPIC_BASE_URL;
  delete values.ANTHROPIC_AUTH_TOKEN;
  if (values.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY === '1') {
    delete values.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY;
  }
  for (const key of modelKeys) {
    if (values[ENV_KEY_MAP[key]] === provider?.[key]) { delete values[ENV_KEY_MAP[key]]; }
  }
  return JSON.stringify({ path: CLAUDE_SETTINGS_PATH, exists: true, hadEnv: true, values, applied });
}

/** Keep only routing variables in SecretStorage. Permission policy and hooks stay in settings.json. */
export function prepareClaudeGateway(config: ClaudeCodeConfigValues, previous?: string) {
  const live = loadSettings();
  const saved: DirectSettings | undefined = previous ? JSON.parse(previous) : undefined;
  const original = saved ? restoreSettings(live, saved) : live;
  const next = configuredSettings(original, config, true);
  const backup = JSON.stringify({
    path: CLAUDE_SETTINGS_PATH, exists: saved?.exists ?? fs.existsSync(CLAUDE_SETTINGS_PATH),
    hadEnv: !!original.env, values: routeValues(original), applied: routeValues(next),
  });
  return {
    backup,
    apply() {
      const current = loadSettings();
      if (current.model !== live.model || !isDeepStrictEqual(routeValues(current), routeValues(live))) {
        throw new Error('Claude settings changed while enabling the proxy');
      }
      const settings = configuredSettings(current, config, true);
      writeCliConfig(CLAUDE_SETTINGS_PATH, JSON.stringify(settings, null, 2));
    },
  };
}

export function matchesClaudeBackup(snapshot: string): boolean {
  const saved: DirectSettings = JSON.parse(snapshot);
  if (saved.path && saved.path !== CLAUDE_SETTINGS_PATH) { return false; }
  const values = routeValues(loadSettings());
  return ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'].every(key => saved.values[key] === values[key]);
}

export function restoreClaudeDirect(snapshot: string): void {
  const saved: DirectSettings = JSON.parse(snapshot);
  if (saved.path && saved.path !== CLAUDE_SETTINGS_PATH) { return; }
  const direct = restoreSettings(loadSettings(), saved);
  const remove = !saved.exists && !Object.keys(direct).length;
  writeCliConfig(CLAUDE_SETTINGS_PATH, remove ? undefined : JSON.stringify(direct, null, 2));
}
