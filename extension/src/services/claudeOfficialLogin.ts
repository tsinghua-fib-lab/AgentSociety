import { agentCommand } from './agentTerminal';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';

export type ClaudeLoginStatus = 'signedIn' | 'signedOut' | 'other' | 'expired' | 'missing' | 'unknown';

// Proxy settings can make "auth status" report a successful oauth_token
// login even without a Claude account. Inspect only the CLI's stored login.
export const CLAUDE_ACCOUNT_ARGS = ['--setting-sources=', 'auth'];
export const CLAUDE_LOGIN_ENV = {
  ANTHROPIC_AUTH_TOKEN: null,
  ANTHROPIC_API_KEY: null,
  ANTHROPIC_BASE_URL: null,
  CLAUDE_CODE_OAUTH_TOKEN: null,
  CLAUDE_CODE_USE_BEDROCK: null,
  CLAUDE_CODE_USE_VERTEX: null,
  CLAUDE_CODE_USE_FOUNDRY: null,
};

export function parseClaudeLoginStatus(stdout: string, exitCode: number): ClaudeLoginStatus {
  try {
    const data = JSON.parse(stdout);
    if (data?.loggedIn === false && [0, 1].includes(exitCode)) {
      return 'signedOut';
    }
    if (exitCode !== 0 || data?.loggedIn !== true) {
      return 'unknown';
    }
    if (data.authMethod !== 'claude.ai') {
      return 'other';
    }
    if (typeof data.loginExpiresAt === 'string' && Date.parse(data.loginExpiresAt) <= Date.now()) {
      return 'expired';
    }
    return 'signedIn';
  } catch {
    return 'unknown';
  }
}

/** Only return the state. Never forward profile data, CLI output or credentials. */
export function detectClaudeOfficialLogin(): Promise<ClaudeLoginStatus> {
  const env = { ...process.env };
  for (const key of Object.keys(CLAUDE_LOGIN_ENV)) {
    delete env[key];
  }
  return new Promise((resolve) => {
    execFile(
      agentCommand('claude'),
      [...CLAUDE_ACCOUNT_ARGS, 'status', '--json'],
      {
        env: { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
        cwd: homedir(),
        timeout: 6500,
        windowsHide: true,
        maxBuffer: 64 * 1024,
        shell: process.platform === 'win32',
      },
      (error, stdout) => {
        if (error?.code === 'ENOENT') {
          resolve('missing');
          return;
        }
        resolve(parseClaudeLoginStatus(stdout, error ? Number(error.code) || -1 : 0));
      }
    );
  });
}
