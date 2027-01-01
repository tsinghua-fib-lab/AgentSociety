import { agentCommand } from './agentTerminal';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import type { ProviderUsagePlan, ProviderUsageResult } from '../shared/providerUsage';

type Window = { usedPercent?: number; windowDurationMins?: number; resetsAt?: number };
type Bucket = {
  limitId?: string;
  limitName?: string;
  primary?: Window | null;
  secondary?: Window | null;
  credits?: { balance?: string | number | null; unlimited?: boolean } | null;
};
type Snapshot = { rateLimits?: Bucket; rateLimitsByLimitId?: Record<string, Bucket> | null };

function failure(error: string): ProviderUsageResult {
  return { ok: false, template: 'codex_subscription', error };
}

/** Only project documented quota fields. Never expose raw RPC output or account data. */
export function parseCodexLimits(snapshot: Snapshot): ProviderUsageResult {
  const plans: ProviderUsagePlan[] = [];
  const buckets = snapshot?.rateLimitsByLimitId;
  const fallback = snapshot?.rateLimits;
  const entries = buckets && typeof buckets === 'object' ? Object.entries(buckets) : [];
  if (fallback && !entries.some(([id]) => id === (fallback.limitId || 'codex'))) {
    entries.unshift([fallback.limitId || 'codex', fallback]);
  }
  let credits = buckets?.codex?.credits ?? fallback?.credits;
  for (const [id, bucket] of entries.slice(0, 20)) {
    if (!bucket) {
      continue;
    }
    credits ??= bucket.credits;
    for (const key of ['primary', 'secondary'] as const) {
      const window = bucket[key];
      if (!window || !Number.isFinite(window.usedPercent)) {
        continue;
      }
      const used = Math.min(100, Math.max(0, window.usedPercent!));
      const mins = window.windowDurationMins;
      const reset = new Date((window.resetsAt ?? 0) * 1000);
      const name = id === 'codex' ? 'Codex' : String(bucket.limitName || id).slice(0, 60);
      plans.push({
        name,
        window: key,
        windowMins: mins && Number.isSafeInteger(mins) && mins > 0 ? mins : undefined,
        remaining: String(+(100 - used).toFixed(2)),
        used: String(+used.toFixed(2)),
        unit: '%',
        remainingPercent: 100 - used,
        resetsAt: reset.getTime() > 0 ? reset.toISOString() : undefined,
      });
    }
  }
  // Credits are plan units. Do not interpret them as API dollars or reset coupons.
  if (credits?.unlimited === true) {
    plans.push({ name: 'Codex', remaining: '∞', unit: 'credits' });
  } else if (
    credits?.balance !== null &&
    credits?.balance !== undefined &&
    /^-?\d+(\.\d+)?$/.test(String(credits.balance)) &&
    Number.isFinite(Number(credits.balance))
  ) {
    plans.push({ name: 'Codex', remaining: String(credits.balance), unit: 'credits' });
  }
  return plans.length
    ? { ok: true, template: 'codex_subscription', scope: 'quota', plans }
    : failure('empty_quota');
}

/** One short-lived official CLI connection. Do not read, send or refresh OAuth tokens ourselves. */
export function readCodexLimits(
  proxyEnv?: Record<string, string>,
  timeoutMs = 12000
): Promise<ProviderUsageResult> {
  return new Promise((resolve) => {
    const env = { ...process.env, ...proxyEnv };
    delete env.OPENAI_API_KEY;
    const child = spawn(agentCommand('codex'), ['app-server', '--listen', 'stdio://'], {
      cwd: homedir(),
      env,
      windowsHide: true,
      shell: process.platform === 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let done = false;
    const finish = (result: ProviderUsageResult) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      child.stdin.end();
      if (child.exitCode === null && !child.killed) {
        child.kill();
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish(failure('timeout')), timeoutMs);
    const send = (msg: unknown) => child.stdin.write(JSON.stringify(msg) + '\n');
    child.on('error', (err: NodeJS.ErrnoException) =>
      finish(failure(err.code === 'ENOENT' ? 'missing_codex' : 'query_failed'))
    );
    child.on('close', () => finish(failure('query_failed')));
    child.stdin.on('error', () => finish(failure('query_failed')));
    child.stdout.on('error', () => finish(failure('query_failed')));
    child.once('spawn', () =>
      send({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'agentsociety', title: 'AgentSociety', version: '1.0.0' },
        },
      })
    );
    let pending = '';
    let initialized = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (done) {
        return;
      }
      pending += chunk;
      if (pending.length > 1024 * 1024) {
        finish(failure('response_too_large'));
        return;
      }
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (done || !line.trim()) {
          continue;
        }
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1 && !initialized) {
            if (msg.error || !msg.result) {
              finish(failure('query_failed'));
              return;
            }
            initialized = true;
            send({ method: 'initialized' });
            send({ id: 2, method: 'account/rateLimits/read' });
          } else if (msg.id === 2 && initialized) {
            if (msg.error) {
              const login =
                /not logged in|sign in|unauthenticated|requires? .*auth|requires? .*chatgpt|authentication required|login required/i.test(
                  msg.error.message ?? ''
                );
              finish(failure(login ? 'codex_not_logged_in' : 'query_failed'));
            } else {
              finish(parseCodexLimits(msg.result));
            }
          }
        } catch {
          finish(failure('invalid_usage_response'));
        }
      }
    });
  });
}
