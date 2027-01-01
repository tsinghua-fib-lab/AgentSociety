const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AgentMaintenance } = require('../out/services/agentMaintenance');
const { parseRelease } = require('../out/services/agentReleases');
const { agentCommand, agentDirectory, agentExecutable, configureAgentDirectory, selectedAgent } = require('../out/services/agentTerminal');
const { parseCodexLimits, readCodexLimits } = require('../out/services/codexLimits');
const { agents, accountSite } = require('../out/aiCli/agentTools');
const { GEMINI_BASE_URL, inferApiKindFromBaseUrl } = require('../out/aiCli/officialEndpoints');
const { buildModelsUrl } = require('../out/services/providerModels');
const { resolveUpstreamTargetUrl } = require('../out/services/aiCliGatewayUpstream');
const { apiChoices, setupConnection, subscriptionTarget, validProviderUrl, needsTranslation } = require('../out/aiCli/providerSetup');
const { CLAUDE_PROVIDER_PRESETS, CODEX_PROVIDER_PRESETS, findPresetByUrl } = require('../out/aiCli/providerPresets');
const { parseClaudeLoginStatus } = require('../out/services/claudeOfficialLogin');
const { parseAntigravityUsage } = require('../out/services/antigravityAccount');

test('each API preset is reachable once with the intended protocol and no inherited key', () => {
  const choices = apiChoices(id => id);
  const ids = choices.flatMap((c) => c.endpoints.map((p) => p.id));
  const expected = [...CLAUDE_PROVIDER_PRESETS, ...CODEX_PROVIDER_PRESETS].map((p) => p.id);
  assert.deepEqual(ids.sort(), expected.sort());
  for (const group of choices) {
    assert.equal(new Set(group.endpoints.map((p) => new URL(p.url).origin)).size, 1);
    assert.equal(new Set(group.endpoints.map((p) => p.apiKind)).size, group.endpoints.length);
    for (const p of group.endpoints) {
      const draft = setupConnection(group, p.roles[0]);
      assert.equal(draft.baseUrl, p.url);
      assert.equal(draft.apiKind, p.apiKind);
      assert.equal(findPresetByUrl(p.url + '/', p.apiKind).id, p.id);
      if (!group.endpoints.some(other => other !== p && other.url === p.url)) {
        assert.equal(inferApiKindFromBaseUrl(p.url), p.apiKind, p.id);
      }
      if (p.apiKind === 'openai') {
        assert.equal(resolveUpstreamTargetUrl(p.url, '/v1/models'), buildModelsUrl(p.url));
        assert.doesNotMatch(resolveUpstreamTargetUrl(p.url, '/v1/responses'), /\/v\d+\/v1\//);
      }
      assert.equal(draft.authMode, 'api');
      assert.equal(draft.apiKey, undefined);
    }
  }
  for (const url of ['file:///tmp', 'https://user:pass@example.org', 'https://example.org/?key=secret']) {
    assert.equal(validProviderUrl(url), false);
  }
});

test('official subscriptions stay direct and separate from API keys on the same host', () => {
  for (const role of ['claude', 'codex']) {
    const { draft } = subscriptionTarget([], role);
    const api = { ...draft, id: 'api', authMode: 'api', apiKey: 'test' };
    assert.equal(draft.apiKey, '');
    assert.equal(needsTranslation(draft, role), false);
    assert.deepEqual(subscriptionTarget([api], role).draft, draft);
    assert.equal(subscriptionTarget([api, { ...draft, id: 'plan' }], role).existingId, 'plan');
  }
  const openai = { apiKind: 'openai', baseUrl: 'https://api.openai.com/v1', authMode: 'api' };
  assert.equal(accountSite(openai), 'openai');
  assert.equal(accountSite({ ...openai, authMode: 'subscription' }), 'codex');
  assert.equal(accountSite({ ...openai, baseUrl: 'https://api.openai.com.example.org' }), undefined);
});

test('Google model discovery and direct Chat paths never append another /v1', () => {
  assert.equal(inferApiKindFromBaseUrl(GEMINI_BASE_URL), 'openai');
  assert.equal(findPresetByUrl(GEMINI_BASE_URL).codexWire, 'openai_chat');
  assert.equal(buildModelsUrl(GEMINI_BASE_URL + '/'), GEMINI_BASE_URL + '/models');
  assert.equal(
    resolveUpstreamTargetUrl(GEMINI_BASE_URL, '/v1/chat/completions'),
    GEMINI_BASE_URL + '/chat/completions'
  );
});

test('only a confirmed and unexpired Claude subscription counts as signed in', () => {
  const status = (authMethod, add = {}, code = 0) =>
    parseClaudeLoginStatus(JSON.stringify({ loggedIn: true, authMethod, ...add }), code);
  assert.equal(status('claude.ai'), 'signedIn');
  for (const method of ['oauth_token', 'api_key', 'api_key_helper', 'third_party', undefined])
    assert.equal(status(method), 'other');
  assert.equal(status('claude.ai', {}, 1), 'unknown');
  assert.equal(status('claude.ai', { loginExpiresAt: '2020-01-01T00:00:00Z' }), 'expired');
  assert.equal(status('none', { loggedIn: false }, 1), 'signedOut');
  assert.equal(parseClaudeLoginStatus('not a json document', 0), 'unknown');
});

test('Codex buckets are unique, credits stay separate, and the CLI response does not expose profile fields', () => {
  const original = {
    limitId: 'codex',
    primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1798100000 },
    secondary: { usedPercent: 101, windowDurationMins: 10080 },
    credits: { balance: '0.00', hasCredits: false },
  };
  const result = parseCodexLimits({
    rateLimits: original,
    rateLimitsByLimitId: { codex: original, review: { limitName: 'Review', primary: { usedPercent: 50 } } },
    accountId: 'private',
    rateLimitResetCredits: { credits: [{ value: 12345 }] },
  });
  assert.deepEqual(
    result.plans.map((p) => p.remaining),
    ['75', '0', '50', '0.00']
  );
  assert.equal(result.plans[3].unit, 'credits');
  assert.equal(result.plans[0].windowMins, 300);
  assert.equal(result.plans[0].resetsAt, new Date(1798100000000).toISOString());
  assert.doesNotMatch(JSON.stringify(result), /private|12345|USD/);
  assert.equal(parseCodexLimits({ rateLimits: { credits: { unlimited: true } } }).plans[0].remaining, '∞');
});

test('Codex quota reads use a single read-only RPC and time out cleanly', { skip: process.platform === 'win32' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'as2-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'codex'), '#!' + process.execPath + `
 const rl=require('node:readline').createInterface({input:process.stdin});
 const expected=['initialize','initialized','account/rateLimits/read'];
 rl.on('line',line=>{
   const msg=JSON.parse(line);
   if (process.env.OPENAI_API_KEY || msg.method!==expected.shift()) process.exit(1);
   if (msg.id===1) console.log(JSON.stringify({id:1,result:{}}));
   if (msg.id===2 && !process.env.HANG) {
     console.log(JSON.stringify({method:'notify'}));
     console.log(JSON.stringify({id:2,result:{rateLimits:{credits:{balance:'12.4'}}}}));
   }
 });
  `, { mode: 0o755 });
  const env = { PATH: dir, OPENAI_API_KEY: 'must-not-inherit' };
  assert.equal((await readCodexLimits(env, 3000)).plans[0].remaining, '12.4');
  assert.equal((await readCodexLimits({ ...env, HANG: '1' }, 120)).error, 'timeout');
  assert.equal((await readCodexLimits({ PATH: path.join(dir, 'absent') })).error, 'missing_codex');
});

test('Antigravity quotas preserve zero remaining and exclude account data', () => {
  const response = {
    response: 'private text', command: { name: 'usage', data: { groups: [
      { name: 'Gemini', buckets: [
        { window: '5h', remaining_fraction: 0, reset_time: '2030-01-01T02:00:00Z' },
        { window: 'weekly', remaining_fraction: 0.834, reset_time: '1970-01-01T00:00:00Z' },
      ] },
      { name: 'Other models', buckets: [
        { window: '5h', remaining_fraction: 1 },
        { window: 'weekly', remaining_fraction: null },
      ] },
    ] } },
  };
  const usage = parseAntigravityUsage(JSON.stringify(response));
  assert.deepEqual(usage.plans.map(p => [p.name, p.remaining, p.windowMins]),
    [['Gemini', '0', 300], ['Gemini', '83', 10080], ['Other models', '100', 300]]);
  assert.equal(usage.plans[0].resetsAt, '2030-01-01T02:00:00.000Z');
  assert.equal(usage.plans[1].resetsAt, undefined);
  assert.doesNotMatch(JSON.stringify(usage), /private/);
  assert.equal(parseAntigravityUsage('{}').ok, false);
});

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'as2-managed-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  configureAgentDirectory(root, __dirname);
  const system = path.join(root, 'installed');
  await fs.writeFile(system, '1.0.0');
  const data = { calls: 0, stages: 0, version: '1.1.0', system };
  const source = {
    supportedAgentHost: () => true,
    systemAgent: async tool => tool === 'antigravity' ? undefined : system,
    binaryVersion: async file => fs.readFile(file, 'utf8').catch(() => undefined),
    npmProgram: async () => '/fake/npm',
    readRelease: async () => {
      data.calls++;
      if (data.offline) { throw new Error('network'); }
      return { version: data.version };
    },
    stageRelease: async (tool, release, dir) => {
      data.stages++;
      await fs.mkdir(path.join(dir, 'bin'));
      await fs.writeFile(path.join(dir, 'bin', agents[tool].command), data.bad || release.version);
      if (data.interrupt) { throw new Error('interrupted'); }
    },
  };
  return { service: new AgentMaintenance(source), data };
}

test('agent releases require stable versions, the intended npm package and the official Google binary origin', () => {
  const npm = { name: '@openai/codex', version: '0.180.0' };
  assert.deepEqual(parseRelease('codex', npm), { version: npm.version });
  assert.throws(() => parseRelease('claude', npm));
  for (const version of ['latest', '--help', '0.1.0;test', '1.2.3-beta', 'v1.2.3', '1.2.3+build', '01.2.3']) {
    assert.throws(() => parseRelease('codex', { ...npm, version }));
  }
  const google = { version: '1.6.6', url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.6/cli.tar.gz', sha512: 'a'.repeat(128) };
  assert.deepEqual(parseRelease('antigravity', google), google);
  for (const url of ['https://example.org/cli.tar.gz', google.url.replace('public','private'), google.url + '/../bin', google.url + '?redirect=1']) {
    assert.throws(() => parseRelease('antigravity', { ...google, url }));
  }
  assert.throws(() => parseRelease('antigravity', { ...google, sha512: '' }));
});

test('update checks are shared and cached, manual checks retry independently, offline results retain the local version', async t => {
  const { service, data } = await setup(t);
  const results = await Promise.all([service.inspect('codex', null), service.inspect('codex', null)]);
  assert.equal(data.calls, 1);
  assert.equal(results[0].action, 'update');
  assert.deepEqual(results[0], results[1]);
  await service.inspect('codex', null);
  assert.equal(data.calls, 1);
  data.offline = true;
  const stale = await service.inspect('codex', null, true);
  assert.equal(data.calls, 2);
  assert.equal(stale.problem, 'offline');
  assert.equal(stale.version, '1.0.0');
  assert.equal(stale.action, undefined);
  assert.equal(data.stages, 0);
});

test('only a verified update can replace the selected CLI, leaving the system binary intact', async t => {
  const { service, data } = await setup(t);
  assert.equal(await service.change('claude', 'update', '1.2.0', null), 'stale');
  const first = service.change('claude', 'update', '1.1.0', null);
  assert.equal(await service.change('claude', 'update', '1.1.0', null), 'busy');
  assert.equal(await first, undefined);
  const active = await service.inspect('claude', null);
  assert.equal(active.version, '1.1.0');
  assert.equal(active.action, undefined);
  assert.equal(active.path, agentCommand('claude'));
  assert.equal(active.path, await agentExecutable('claude'));
  data.version = '1.2.0';
  await service.inspect('claude', null, true);
  assert.equal(await service.change('claude', 'update', data.version, null), undefined);
  assert.equal(await fs.readFile(agentCommand('claude'), 'utf8'), '1.2.0');
  assert.equal(await fs.readFile(active.path, 'utf8'), '1.1.0');
  assert.equal(await fs.readFile(data.system, 'utf8'), '1.0.0');
});

test('failed checks and interrupted installs leave the working binary selected and remove staging files', async t => {
  const { service, data } = await setup(t);
  const tool = 'antigravity';
  assert.equal(await service.change(tool, 'install', '1.1.0', null), undefined);
  const original = selectedAgent(tool);
  const files = await fs.readdir(agentDirectory(tool));
  data.version = '1.2.0';
  await service.inspect(tool, null, true);
  data.bad = '1.0.9';
  assert.equal(await service.change(tool, 'update', '1.2.0', null), 'verification');
  data.interrupt = true;
  assert.equal(await service.change(tool, 'update', '1.2.0', null), 'installFailed');
  assert.deepEqual(await fs.readdir(agentDirectory(tool)), files);
  assert.deepEqual(selectedAgent(tool), original);
  assert.equal(await fs.readFile(agentCommand(tool), 'utf8'), '1.1.0');
});
