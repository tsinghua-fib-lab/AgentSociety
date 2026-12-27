import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as cp from 'child_process';
import type { ClaudeCodeCliStatus, ClaudeCodeConfigValues } from '../webview/configPage/claudeCodeTypes';
import writeFileAtomic from 'write-file-atomic';
export const CLAUDE_SETTINGS_DIR = path.join(os.homedir(), '.claude');
export const CLAUDE_SETTINGS_PATH = path.join(CLAUDE_SETTINGS_DIR, 'settings.json');

type EnvMappedKeys = Exclude<keyof ClaudeCodeConfigValues, 'permissionMode'>;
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
  const settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_PATH, 'utf-8'));
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      (settings.env !== undefined && (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env)))) {
    throw new Error('Invalid Claude Code settings');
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

export function readClaudeConfig(): ClaudeCodeConfigValues {
  return extractClaudeConfig(readClaudeSettingsFile());
}

export function writeClaudeConfig(config: ClaudeCodeConfigValues, gateway = false): void {
  const existing = loadSettings();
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

  (['model', 'sonnetModel', 'opusModel', 'fableModel', 'haikuModel'] as const).forEach((key) => {
    const val = (config[key] || '').trim();
    if (val) {
      env[ENV_KEY_MAP[key]] = val;
    } else {
      delete env[ENV_KEY_MAP[key]];
    }
  });

  if (gateway) { env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY ??= '1'; }
  const updated: Record<string, unknown> = { ...existing, env };
  const mode = config.permissionMode?.trim();
  if (mode && mode !== readPermissionMode(existing)) {
    updated.permissionMode = mode;
    updated.permissions = { ...(existing.permissions as Record<string, unknown>), defaultMode: mode };
  }
  fs.mkdirSync(CLAUDE_SETTINGS_DIR, { recursive: true });
  writeFileAtomic.sync(CLAUDE_SETTINGS_PATH, JSON.stringify(updated, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export function isClaudeCodeEnvCustomized(): boolean {
  try {
    const env = (readClaudeSettingsFile().env as Record<string, string> | undefined) ?? {};
    if ((env[ENV_KEY_MAP.apiKey] ?? '').trim()) {
      return true;
    }
    const base = (env.ANTHROPIC_BASE_URL ?? '').trim();
    if (base) {
      return true;
    }
    return [
      'ANTHROPIC_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_DEFAULT_FABLE_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    ].some((key) => Boolean((env[key] ?? '').trim()));
  } catch {
    return false;
  }
}

export function applyClaudeOfficialSubscription(permissionMode?: string): void {
  writeClaudeConfig({
    apiKey: '', baseUrl: '', model: '', sonnetModel: '', opusModel: '', fableModel: '', haikuModel: '',
    permissionMode: permissionMode ?? '',
  });
}

export function detectClaudeCli(): Promise<ClaudeCodeCliStatus> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      resolve({ installed: false, error: '检测超时' });
    }, 5000);

    cp.execFile('claude', ['--version'], (error, stdout) => {
      clearTimeout(timeout);
      if (error) {
        resolve({ installed: false, error: 'Claude Code CLI 未安装' });
        return;
      }
      resolve({ installed: true, version: stdout.trim() });
    });
  });
}
