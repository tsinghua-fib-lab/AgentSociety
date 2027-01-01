import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { ProviderUsagePlan, ProviderUsageResult } from '../shared/providerUsage';

export type AntigravityAccount = {
  status: 'signedIn' | 'signedOut' | 'unknown' | 'missing' | 'untrusted';
  usage?: ProviderUsageResult;
};

type Bucket = { name: string; window: string; remaining_fraction: number; reset_time?: string };

// Only forward quota fields. The CLI envelope can contain conversation and account metadata.
export function parseAntigravityUsage(output: string): ProviderUsageResult {
  const { command } = JSON.parse(output);
  const plans: ProviderUsagePlan[] = [];
  if (command?.name === 'usage' && Array.isArray(command.data?.groups)) {
    for (const group of command.data.groups) {
      if (typeof group.name !== 'string' || !Array.isArray(group.buckets)) { continue; }
      for (const bucket of group.buckets as Bucket[]) {
        const fraction = bucket.remaining_fraction;
        if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) { continue; }
        const percent = Math.round(fraction * 100);
        const reset = Date.parse(bucket.reset_time ?? '');
        const windowMins = bucket.window === '5h' ? 300 : bucket.window === 'weekly' ? 10080 : undefined;
        plans.push({
          name: windowMins ? group.name : [group.name, bucket.name].filter(Boolean).join(' · '),
          windowMins, remaining: String(percent), unit: '%', remainingPercent: percent,
          resetsAt: reset > 0 ? new Date(reset).toISOString() : undefined,
        });
      }
    }
  }
  return { ok: plans.length > 0, scope: 'quota', plans, fetchedAt: new Date().toISOString() };
}

const run = promisify(execFile);
const options = { cwd: homedir(), timeout: 10_000, maxBuffer: 256 * 1024, windowsHide: true };
export async function readAntigravityReport(executable: string, action: 'models' | 'usage'): Promise<string> {
  const { stdout } = await run(executable, [action], { ...options, env: { ...process.env, NO_COLOR: '1', TERM: 'dumb' } });
  return stdout.trim();
}

export async function readAntigravityAccount(executable: string): Promise<AntigravityAccount> {
  try {
    await run(executable, ['login', '--status'], options);
  } catch (err) {
    const code = (err as { code?: number | string }).code;
    return { status: code === 1 ? 'signedOut' : code === 'ENOENT' ? 'missing' : 'unknown' };
  }
  try {
    const { stdout } = await run(executable, ['usage', '--json'], options);
    return { status: 'signedIn', usage: parseAntigravityUsage(stdout) };
  } catch {
    return { status: 'signedIn', usage: { ok: false } };
  }
}
