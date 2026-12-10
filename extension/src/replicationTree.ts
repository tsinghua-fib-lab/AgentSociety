/** Read registered repetitions when the experiment tree expands, without starting the backend. */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export type ReplicationState = 'pending' | 'running' | 'completed' | 'failed' | 'awaiting_receipt' | 'not_run' | 'unknown';

interface Temperatures {
  default?: number;
  coder?: number;
}

export interface BatchSummary {
  seeds: SeedResult[];
  temperatures?: Temperatures;
}

function validTemperatures(value: unknown): value is Temperatures {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.entries(value).every(([role, t]) => (role === 'default' || role === 'coder')
      && typeof t === 'number' && t >= 0 && t <= 2);
}

export interface AttemptSummary {
  state: ReplicationState;
  statusPath?: string;
  steps?: number;
  seconds?: number;
}

export interface SeedResult extends AttemptSummary {
  seed: number;
  slot: string;
  attempts: number[];
  selected?: number;
  receipt?: string;
}

/** Only expose physical entries in this workspace, including when an ancestor is a link. */
export function isLocalResultPath(workspace: string, candidate: string): boolean {
  const relative = path.relative(workspace, candidate);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    return false;
  }
  try {
    return fs.realpathSync.native(candidate) === path.join(fs.realpathSync.native(workspace), relative);
  } catch {
    return false;
  }
}

async function directories(directory: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch {
    return [];
  }
}

export function findReplicationBatches(workspace: string, experiment: string): string[] {
  const root = path.join(experiment, 'batches');
  if (!isLocalResultPath(workspace, root)) { return []; }
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(root, entry.name))
      .filter(batch => isLocalResultPath(workspace, path.join(batch, 'plan.json')))
      .sort();
  } catch {
    return [];
  }
}

/** Metadata is optional while a runner is starting or after an interrupted write. */
async function readText(filename: string): Promise<string | undefined> {
  try {
    if (!(await fs.promises.lstat(filename)).isFile()) { return ''; }
    return await fs.promises.readFile(filename, 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : '';
  }
}

function metadata(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) { return undefined; }
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

interface InputDigest {
  sha256: string;
  file?: unknown;
}

interface RegisteredInputs {
  config: InputDigest;
  steps: InputDigest;
}

function hasInputDigests(value: unknown): value is RegisteredInputs {
  if (!value || typeof value !== 'object') { return false; }
  return ['config', 'steps'].every(key => {
    const input = (value as Record<string, { sha256?: unknown }>)[key];
    return typeof input?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(input.sha256);
  });
}

// Frozen configurations can contain large populations. Reuse a digest across
// status refreshes while the file identity and change timestamp are unchanged.
const frozenDigests = new Map<string, { stamp: string; digest: string }>();

async function matchesFrozenInput(workspace: string, batch: string, input: InputDigest): Promise<boolean> {
  if (typeof input.file !== 'string' || path.basename(input.file) !== input.file) { return false; }
  const filename = path.join(batch, input.file);
  if (!isLocalResultPath(workspace, filename) || path.dirname(filename) !== batch) { return false; }
  try {
    const stat = await fs.promises.lstat(filename, { bigint: true });
    if (!stat.isFile()) { return false; }
    const stamp = [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('/');
    const cached = frozenDigests.get(filename);
    if (cached?.stamp === stamp) { return cached.digest === input.sha256; }
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(filename)) { hash.update(chunk); }
    const actual = hash.digest('hex');
    frozenDigests.set(filename, { stamp, digest: actual });
    if (frozenDigests.size > 256) { frozenDigests.delete(frozenDigests.keys().next().value!); }
    return actual === input.sha256;
  } catch {
    return false;
  }
}

export async function readAttempt(workspace: string, root: string,
  accepted?: { seed: number; manifestHash: unknown; inputs: RegisteredInputs; temperatures?: Temperatures; configurationHash?: unknown }): Promise<AttemptSummary> {
  const summary: AttemptSummary = { state: 'unknown' };
  if (!isLocalResultPath(workspace, root)) { return summary; }
  const [exit, pid] = await Promise.all(['exit.json', 'pid.json'].map(name => readText(path.join(root, name))));
  const code = metadata(exit)?.returncode;
  const record = metadata(pid);
  if (record) { summary.statusPath = path.join(root, 'pid.json'); }
  if (typeof code === 'number') { summary.state = code === 0 ? 'awaiting_receipt' : 'failed'; }
  else if (record?.status === 'completed') { summary.state = 'awaiting_receipt'; }
  else if (record?.status === 'running') { summary.state = 'running'; }
  else if (record?.status === 'failed' || record?.status === 'completed_with_errors') { summary.state = 'failed'; }
  if (accepted) {
    // A changed-settings resume keeps the primary manifest and its receipt intact.
    const [manifest, resumed] = await Promise.all([
      readText(path.join(root, 'run_manifest.json')),
      fs.promises.lstat(path.join(root, 'run_manifest.resume.json')).then(
        () => true,
        (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
      ),
    ]);
    const run = metadata(manifest);
    const recorded = (run?.llm as Record<string, unknown> | undefined)?.temperatures ?? {};
    const expected = accepted.temperatures;
    const matchesTemperature = !expected || (validTemperatures(recorded)
      && expected.default === recorded.default && expected.coder === recorded.coder);
    summary.state = !resumed && record?.status === 'completed' && (exit === undefined || code === 0) && manifest
      && digest(manifest) === accepted.manifestHash && run?.schema_version === 1
      && run.seed === accepted.seed && run.seed_applied === true
      && (run.runtime as Record<string, unknown> | undefined)?.PYTHONHASHSEED === String(accepted.seed)
      && hasInputDigests(run) && run.config.sha256 === accepted.inputs.config.sha256
      && run.steps.sha256 === accepted.inputs.steps.sha256
      && (!accepted.configurationHash || run.configuration_sha256 === accepted.configurationHash) && matchesTemperature
      ? 'completed' : 'unknown';
  }
  if (typeof record?.step_count === 'number' && Number.isSafeInteger(record.step_count) && record.step_count >= 0) {
    summary.steps = record.step_count;
  }
  if (typeof record?.start_time === 'string' && typeof record.end_time === 'string') {
    const duration = Date.parse(record.end_time) - Date.parse(record.start_time);
    if (duration >= 0) { summary.seconds = Math.round(duration / 100) / 10; }
  }
  return summary;
}

async function readSeed(workspace: string, slot: string, seed: number, planHash: string,
  configurationHash: unknown, inputs: RegisteredInputs, temperatures?: Temperatures): Promise<SeedResult> {
  const result: SeedResult = { seed, slot, attempts: [], state: 'unknown' };
  if (!isLocalResultPath(workspace, slot)) { return result; }
  const attempts = (await directories(slot)).filter(name => /^attempt-[1-9]\d*$/.test(name))
    .map(name => Number(name.slice(8))).filter(Number.isSafeInteger).sort((a, b) => b - a);
  result.attempts = attempts;
  const completedPath = path.join(slot, 'completed.json');
  const closedPath = path.join(slot, 'not_run.json');
  const [completed, closed] = await Promise.all([readText(completedPath), readText(closedPath)]);
  const receipt = metadata(completed);
  const accepted = attempts.find(number => receipt?.attempt === 'attempt-' + number);
  result.selected = accepted ?? attempts[0];
  const root = result.selected === undefined ? undefined : path.join(slot, 'attempt-' + result.selected);
  const acceptance = accepted !== undefined && receipt && closed === undefined
    ? { seed, manifestHash: receipt.manifest_sha256, configurationHash, inputs, temperatures } : undefined;
  if (root) { Object.assign(result, await readAttempt(workspace, root, acceptance)); }
  else { result.state = 'pending'; }
  if (completed !== undefined) {
    result.receipt = completedPath;
    if (!acceptance) { result.state = 'unknown'; }
  } else if (closed !== undefined) {
    result.receipt = closedPath;
    const record = metadata(closed);
    result.state = !attempts.length && record?.seed === seed && record.plan_sha256 === planHash ? 'not_run' : 'unknown';
  }
  return result;
}

/** Read metadata for registered seeds only. Step data and replay shards can be much larger. */
export async function readReplicationBatch(workspace: string, batch: string): Promise<BatchSummary | undefined> {
  if (!isLocalResultPath(workspace, batch)) { return undefined; }
  const [source, checksum] = await Promise.all(['plan.json', 'plan.sha256'].map(name => readText(path.join(batch, name))));
  const plan = metadata(source);
  if (!source || !checksum || digest(source) !== checksum.trim() || plan?.schema_version !== 1
      || (plan.temperatures !== undefined && !validTemperatures(plan.temperatures))
      || !hasInputDigests(plan.inputs) || !Array.isArray(plan.seeds) || !plan.seeds.length
      || !plan.seeds.every(seed => Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff)
      || new Set(plan.seeds).size !== plan.seeds.length) {
    return undefined;
  }
  const temperatures = plan.temperatures;
  const inputs = plan.inputs;
  const verified = await Promise.all([inputs.config, inputs.steps].map(input => matchesFrozenInput(workspace, batch, input)));
  if (!verified.every(Boolean)) { return undefined; }
  const runs = path.join(batch, 'runs');
  const present = new Set(isLocalResultPath(workspace, runs) ? await directories(runs) : []);
  const rows: SeedResult[] = [];
  // Limit outstanding filesystem requests when an experiment registers many repetitions.
  for (let i = 0; i < plan.seeds.length; i += 24) {
    const chunk = plan.seeds.slice(i, i + 24);
    rows.push(...await Promise.all(chunk.map((seed: number): SeedResult | Promise<SeedResult> => {
      const slot = path.join(runs, String(seed));
      return present.has(String(seed)) ? readSeed(workspace, slot, seed, checksum.trim(), plan.configuration_sha256, inputs, temperatures)
        : { seed, slot, attempts: [], state: 'pending' };
    })));
  }
  return { seeds: rows, temperatures };
}
