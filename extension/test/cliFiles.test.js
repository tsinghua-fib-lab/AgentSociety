const test = require('node:test');
const assert = require('node:assert/strict');
const { compileFunction } = require('node:vm');
const { createRequire } = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execSync } = require('node:child_process');
const { configureAgentDirectory, antigravitySessionArgs } = require('../out/services/agentTerminal');
const { scanSessionUsage } = require('../out/services/sessionUsage');
const { aggregateUsage } = require('../out/services/gatewayUsageTracker');
const { CODEX_GATEWAY_PROVIDER_ID, CODEX_DIRECT_PROVIDER_ID } = require('../out/services/codexSettings');

function load(name, dir, mocks = {}) {
  const file = require.resolve('../out/services/' + name);
  const local = createRequire(file);
  const exports = {};
  const dependencies = { os: { homedir: () => dir }, ...mocks };
  compileFunction(fs.readFileSync(file, 'utf8'), ['exports', 'require', 'process'])(
    exports, key => dependencies[key] ?? local(key), { env: { CODEX_HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'custom-claude') } });
  return exports;
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "as2 agent's "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t) {
  const dir = tempDir(t);
  const claude = load('claudeCodeSettings', dir);
  const catalog = load('codexModelCatalog', dir);
  const codex = load('codexSettings', dir, { './agentTerminal': {}, './codexModelCatalog': catalog });
  const { AiCliGatewayManager } = load('aiCliGatewayManager', dir, {
    vscode: {}, '../i18n': {}, '../shared/outputChannels': {}, './gatewayProviderUsage': {},
    './claudeCodeSettings': claude, './codexSettings': codex,
  });
  const state = new Map(), secrets = new Map();
  const api = { name: 'test', authMode: 'api', apiKind: 'openai', model: 'lab', apiKey: 'test-only', baseUrl: 'https://example.invalid' };
  const manager = Object.create(AiCliGatewayManager.prototype);
  manager.providersChanged = { fire() {} };
  manager.context = {
    globalState: { get: (k, d) => state.get(k) ?? d, update: async (k, v) => state.set(k, v) },
    secrets: { get: async k => secrets.get(k), store: async (k, v) => secrets.set(k, v), delete: async k => secrets.delete(k) },
  };
  manager.providersCache = [
    { id: 'chatgpt', activeCodex: true, apiKey: '', authMode: 'subscription', apiKind: 'openai', baseUrl: 'https://api.openai.com' },
    { id: 'claude', activeClaude: true, apiKey: '', authMode: 'subscription', apiKind: 'anthropic', baseUrl: 'https://api.anthropic.com' },
    { ...api, id: 'api' }, { ...api, id: 'other', model: 'other' },
  ];
  for (const provider of manager.providersCache) {
    if (provider.apiKey) secrets.set(manager.providerSecretKey(provider.id), provider.apiKey);
  }
  manager.initialize = async () => {};
  manager.log = () => {};
  manager.getPublicStatus = () => manager.gateway.getStatus();
  let running = false;
  manager.gateway = {
    getStatus: () => ({ running, port: running ? 15721 : undefined }),
    start: async () => { running = true; return manager.gateway.getStatus(); },
    configureRoutes() {},
    stop: async () => { running = false; },
  };
  assert.equal(codex.resolveCodexConfigPath(), path.join(dir, 'config.toml'));
  assert.equal(catalog.resolveCodexModelCatalogPath(), path.join(dir, catalog.CODEX_MODEL_CATALOG_FILENAME));
  assert.equal(claude.CLAUDE_SETTINGS_PATH, path.join(dir, 'custom-claude', 'settings.json'));
  fs.mkdirSync(path.join(dir, 'custom-claude'));
  return { manager, state, dir, secrets, claude: claude.CLAUDE_SETTINGS_PATH, codex: codex.resolveCodexConfigPath(),
    catalog: catalog.resolveCodexModelCatalogPath() };
}

test('Claude connection changes preserve local policy and reject unreadable settings', (t) => {
  const claude = load('claudeCodeSettings', tempDir(t));
  const file = claude.CLAUDE_SETTINGS_PATH;
  fs.mkdirSync(path.dirname(file));
  const settings = { permissions: { defaultMode: 'plan', deny: ['Read(private)'] }, effortLevel: 'low',
    skipWebFetchPreflight: false, alwaysThinkingEnabled: false, env: { MY_TOOL: 'keep' } };
  fs.writeFileSync(file, JSON.stringify(settings));
  claude.writeClaudeConfig({ apiKey: 'fixture', baseUrl: 'https://example.invalid', model: 'test' });
  const saved = JSON.parse(fs.readFileSync(file));
  assert.equal(saved.env.ANTHROPIC_MODEL, 'test');
  assert.equal(saved.env.MY_TOOL, 'keep');
  claude.applyClaudeOfficialSubscription();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), settings);
  const gatewayConfig = { apiKey: 'fixture', baseUrl: 'http://localhost', model: 'glm-5.2', haikuModel: 'deepseek-v4-flash' };
  claude.writeClaudeConfig(gatewayConfig, true);
  assert.equal(JSON.parse(fs.readFileSync(file)).env.ANTHROPIC_MODEL, gatewayConfig.model);
  for (const model of ['haiku', 'claude-haiku-4-5', 'deepseek-v4-flash']) {
    fs.writeFileSync(file, JSON.stringify({ ...settings, model, env: { ANTHROPIC_MODEL: gatewayConfig.model } }));
    claude.writeClaudeConfig(gatewayConfig, true);
    const routed = JSON.parse(fs.readFileSync(file));
    assert.equal(routed.model, model);
    assert.equal(routed.env.ANTHROPIC_MODEL, undefined);
    assert.equal(routed.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, gatewayConfig.haikuModel);
    claude.writeClaudeConfig(gatewayConfig);
    assert.equal(JSON.parse(fs.readFileSync(file)).env.ANTHROPIC_MODEL, gatewayConfig.model);
  }
  fs.writeFileSync(file, JSON.stringify({ permissionMode: 'default', permissions: { defaultMode: 'bypassPermissions', deny: ['Read(private)'] } }));
  claude.writeClaudeConfig({ apiKey: 'example', baseUrl: '', permissionMode: 'default' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).permissions, { defaultMode: 'default', deny: ['Read(private)'] });
  for (const invalid of ['{', '[]', '{"env":false}']) {
    fs.writeFileSync(file, invalid);
    assert.throws(() => claude.applyClaudeOfficialSubscription());
    assert.equal(fs.readFileSync(file, 'utf8'), invalid);
  }
});

test('temporary APIs restore both subscriptions independently after switching providers and reloading', async t => {
  const { manager, state, dir, claude, codex, catalog } = setup(t);
  const auth = path.join(dir, 'auth.json');
  fs.writeFileSync(auth, 'unchanged');
  const original = 'model = "original"\r\nweb_search = "live"\r\n[projects.example]\r\ntrust_level = "trusted"';
  fs.writeFileSync(codex, original);
  fs.writeFileSync(catalog, '{"models":[]}');
  const settings = { permissions: { defaultMode: 'plan', deny: ['Read(private)'] }, env: { ANTHROPIC_MODEL: 'preferred', OTHER: 'x' } };
  fs.writeFileSync(claude, JSON.stringify(settings));
  const store = t.mock.method(manager.context.secrets, 'store');
  const remove = t.mock.method(manager.context.secrets, 'delete');
  manager.providersCache.find(p => p.id === 'api').codexWire = 'openai_chat';
  await manager.activateProvider('api', 'codex');
  assert.equal(manager.isRouteCodexViaGateway(), true);
  assert.equal(manager.isRouteClaudeViaGateway(), false);
  await manager.activateProvider('api', 'claude');
  assert.equal(manager.isRouteClaudeViaGateway(), true);
  await manager.activateProvider('other', 'codex');
  await manager.activateProvider('other', 'claude');
  assert.match(fs.readFileSync(codex, 'utf8'), /agentsociety-gateway/);
  assert.match(fs.readFileSync(claude, 'utf8'), /127.0.0.1/);
  manager.restoreLiveConfigsBeforeShutdown();
  assert.equal(fs.readFileSync(codex, 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')), settings);
  await manager.gateway.stop();
  delete manager.initialize;
  const get = manager.context.secrets.get;
  const locked = t.mock.method(manager.context.secrets, 'get', async key => {
    if (key === 'aiCliGateway.outboundProxy.secret') throw Error('locked');
    return get(key);
  });
  await assert.rejects(manager.restoreIfEnabled(), /locked/);
  assert.equal(manager.isRouteCodexViaGateway(), true);
  assert.equal(manager.isRouteClaudeViaGateway(), true);
  assert.equal(fs.readFileSync(codex, 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')), settings);
  locked.mock.restore();
  await manager.restoreIfEnabled();
  assert.equal(manager.isRouteCodexViaGateway(), true);
  assert.equal(manager.isRouteClaudeViaGateway(), true);
  assert.equal((await manager.setGatewayRoute('codex', false)).restoredDirect, true);
  assert.equal(manager.getActiveCodexProvider().id, 'chatgpt');
  assert.equal(fs.readFileSync(codex, 'utf8'), original);
  assert.equal(fs.readFileSync(catalog, 'utf8'), '{"models":[]}');
  assert.equal(manager.getActiveClaudeProvider().id, 'other');
  assert.equal(manager.gateway.getStatus().running, true);
  await manager.setGatewayRoute('claude', false);
  assert.equal(manager.getActiveClaudeProvider().id, 'claude');
  assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')), settings);
  assert.equal(fs.readFileSync(auth, 'utf8'), 'unchanged');
  assert.equal(manager.gateway.getStatus().running, false);
  assert.doesNotMatch(JSON.stringify([...state.values()]), /test-only|ANTHROPIC_AUTH_TOKEN/);
  for (const { arguments: [key] } of [...store.mock.calls, ...remove.mock.calls]) {
    assert.ok(!key.startsWith('aiCliGateway.provider.apiKey.'));
  }
});

test('closing restores third-party credentials, keeps unrelated live edits and ignores external route changes', async t => {
  const { manager, claude, codex } = setup(t);
  const original = { ANTHROPIC_API_KEY: 'personal', ANTHROPIC_BASE_URL: 'https://user.invalid' };
  fs.writeFileSync(claude, JSON.stringify({ env: original }));
  fs.writeFileSync(codex, '"model_provider" = "custom"\nmodel = "mine"\n"openai_base_url" = "https://user.invalid"\nprofile = "lab"\n[profiles.lab]\nmodel_provider = "custom"\n[model_providers.custom]\nname = "user"\n');
  await manager.setGatewayRoute('claude', true, 'api');
  await manager.setGatewayRoute('codex', true, 'api');
  fs.appendFileSync(codex, '\n[projects.new]\ntrust_level = "trusted"\n');
  await manager.setGatewayRoute('codex', false);
  const restored = require('smol-toml').parse(fs.readFileSync(codex, 'utf8'));
  assert.equal(restored.model, 'mine');
  assert.equal(restored.model_provider, 'custom');
  assert.equal(restored.projects.new.trust_level, 'trusted');
  assert.equal(restored.openai_base_url, 'https://user.invalid');
  await manager.activateProvider('chatgpt', 'codex');
  const official = require('smol-toml').parse(fs.readFileSync(codex, 'utf8'));
  assert.deepEqual(Object.keys(official).sort(), ['model_providers', 'profiles', 'projects']);
  assert.equal(official.model_providers.custom.name, 'user');
  assert.equal(official.profiles.lab.model_provider, 'custom');
  assert.deepEqual(official.projects, restored.projects);
  fs.writeFileSync(codex, 'model_provider = "custom"');
  await manager.activateProvider('chatgpt', 'codex');
  assert.equal(fs.readFileSync(codex, 'utf8').trim(), '');
  const live = JSON.parse(fs.readFileSync(claude, 'utf8'));
  live.env.NEW_SETTING = 'keep';
  fs.writeFileSync(claude, JSON.stringify(live));
  await manager.setGatewayRoute('claude', false);
  assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')).env, { ...original, NEW_SETTING: 'keep' });
  await manager.setGatewayRoute('claude', true, 'api');
  fs.writeFileSync(claude, '{"env":{"ANTHROPIC_BASE_URL":"https://new.invalid"}}');
  await manager.setGatewayRoute('claude', false);
  assert.equal(JSON.parse(fs.readFileSync(claude, 'utf8')).env.ANTHROPIC_BASE_URL, 'https://new.invalid');
});

test('a new installation returns to having no CLI files, including after a failed write', async t => {
  const { manager, claude, codex, catalog, secrets } = setup(t);
  await assert.rejects(manager.setGatewayRoute('codex', true, 'chatgpt'), /route_requires_api/);
  for (const role of ['claude', 'codex']) {
    await manager.setGatewayRoute(role, true, 'api');
    await manager.setGatewayRoute(role, false);
  }
  for (const file of [claude, codex, catalog]) assert.equal(fs.existsSync(file), false);
  assert.equal([...secrets.keys()].some(key => key.endsWith('.secret')), false);
  const project = manager.projectCodexProviderLive.bind(manager);
  t.mock.method(manager, 'projectCodexProviderLive', async (...args) => {
    await project(...args);
    throw Error('interrupted');
  }, { times: 1 });
  await assert.rejects(manager.setGatewayRoute('codex', true, 'api'), /interrupted/);
  assert.equal(fs.existsSync(codex), false);
  assert.equal(manager.gateway.getStatus().running, false);
  fs.writeFileSync(codex, 'bad = [');
  await assert.rejects(manager.setGatewayRoute('codex', true, 'api'), /Invalid Codex/);
  assert.equal(fs.readFileSync(codex, 'utf8'), 'bad = [');
  assert.equal(manager.gateway.getStatus().running, false);
  assert.equal(manager.isRouteCodexViaGateway(), false);
  assert.equal(manager.getActiveCodexProvider().id, 'chatgpt');
});

test('a failed disable rolls back removal of newly created files and can be retried', async t => {
  const { manager, codex, catalog } = setup(t);
  await manager.setGatewayRoute('codex', true, 'api');
  const projected = fs.readFileSync(codex, 'utf8');
  const remove = manager.context.secrets.delete;
  manager.context.secrets.delete = async key => {
    if (key === 'aiCliGateway.codexLiveBackup.secret') throw Error('storage unavailable');
    return remove(key);
  };
  await assert.rejects(manager.setGatewayRoute('codex', false), /storage unavailable/);
  assert.equal(fs.readFileSync(codex, 'utf8'), projected);
  assert.ok(fs.existsSync(catalog));
  assert.equal(manager.isRouteCodexViaGateway(), true);
  assert.equal(manager.gateway.getStatus().running, true);
  assert.equal(manager.getActiveCodexProvider().id, 'api');
  manager.context.secrets.delete = remove;
  assert.equal((await manager.setGatewayRoute('codex', false)).restoredDirect, true);
  assert.equal(manager.getActiveCodexProvider().id, 'chatgpt');
  assert.equal(fs.existsSync(codex), false);
  assert.equal(fs.existsSync(catalog), false);
});

test('turning one proxy off never rewrites an external connection selected for the other tool', async t => {
  const { manager, claude, codex } = setup(t);
  await manager.setGatewayRoute('claude', true, 'api');
  await manager.setGatewayRoute('codex', true, 'api');
  const custom = fs.readFileSync(codex, 'utf8').replace('127.0.0.1:15721', 'localhost:17890')
    .replace(/experimental_bearer_token = .*/, 'experimental_bearer_token = "another-client"');
  fs.writeFileSync(codex, custom);
  await manager.setGatewayRoute('claude', false);
  assert.equal(fs.existsSync(claude), false);
  assert.equal(fs.readFileSync(codex, 'utf8'), custom);
  await manager.removeProvider('other');
  manager.restoreLiveConfigsBeforeShutdown();
  assert.equal((await manager.setGatewayRoute('codex', false)).restoredDirect, false);
  assert.equal(manager.getActiveCodexProvider(), undefined);
  assert.equal(fs.readFileSync(codex, 'utf8'), custom);
});

test('a proxy startup failure keeps the prior direct selection and settings', async t => {
  const { manager, claude } = setup(t);
  const settings = { env: { PRESERVED: 'yes' } };
  fs.writeFileSync(claude, JSON.stringify(settings));
  manager.gateway.start = async () => { throw new Error('port unavailable'); };
  await assert.rejects(manager.activateProvider('api', 'claude'), /port unavailable/);
  assert.equal(manager.isRouteClaudeViaGateway(), false);
  assert.equal(manager.getActiveClaudeProvider().id, 'claude');
  assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')), settings);
});

test('closing Codex keeps TOML tables, edited policy and the original direct provider subtree', async t => {
  const { manager, codex, catalog } = setup(t);
  const direct = 'model_provider = "agentsociety-codex"\nweb_search = "live"\n' +
    '[model_providers.agentsociety-codex]\nname = "direct"\n[model_providers.agentsociety-codex.http_headers]\nX = "keep"\n';
  fs.writeFileSync(codex, direct);
  await manager.setGatewayRoute('codex', true, 'api');
  const live = fs.readFileSync(codex, 'utf8').replace(/^web_search\s*=.*\n/m, '');
  fs.writeFileSync(codex, 'web_search = "cached"\n' + live + '\n[[skills.config]]\npath = "custom"\n');
  fs.writeFileSync(catalog, '{"edited":true}');
  await manager.setGatewayRoute('codex', false);
  const restored = require('smol-toml').parse(fs.readFileSync(codex, 'utf8'));
  assert.equal(restored.skills.config[0].path, 'custom');
  assert.equal(restored.model_providers[CODEX_DIRECT_PROVIDER_ID].http_headers.X, 'keep');
  assert.equal(restored.web_search, 'cached');
  assert.equal(fs.readFileSync(catalog, 'utf8'), '{"edited":true}');
});

test('unreadable Claude settings keep the proxy and backup until a successful retry', async t => {
  const { manager, claude, secrets } = setup(t);
  fs.writeFileSync(claude, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'direct' } }));
  await manager.setGatewayRoute('claude', true, 'api');
  const live = JSON.parse(fs.readFileSync(claude));
  const saved = new Map(secrets);
  fs.writeFileSync(claude, '{');
  await assert.rejects(manager.setGatewayRoute('claude', false));
  assert.equal(manager.isRouteClaudeViaGateway(), true);
  assert.deepEqual(secrets, saved);
  live.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'picked';
  fs.writeFileSync(claude, JSON.stringify(live));
  await manager.setGatewayRoute('claude', false);
  assert.deepEqual(JSON.parse(fs.readFileSync(claude)).env, { ANTHROPIC_API_KEY: 'direct', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'picked' });
});

test('upgrade recovers only the Claude connection owned by the previous host', async t => {
  for (const mode of ['interrupted', 'clean', 'external']) {
    const { manager, claude, state, secrets } = setup(t);
    await manager.setGatewayRoute('claude', true, 'api');
    await manager.gateway.stop();
    secrets.delete('aiCliGateway.claudeDirect.secret');
    state.delete('aiCliGateway.directClaude');
    const live = JSON.parse(fs.readFileSync(claude));
    live.permissions = { defaultMode: 'plan' };
    live.env.OTHER = 'keep';
    if (mode === 'clean') {
      const direct = manager.providerToClaudeConfig(manager.getActiveClaudeProvider());
      live.env.ANTHROPIC_BASE_URL = direct.baseUrl;
      live.env.ANTHROPIC_AUTH_TOKEN = direct.apiKey;
    } else if (mode === 'external') {
      live.env.ANTHROPIC_AUTH_TOKEN = 'another-application';
    }
    fs.writeFileSync(claude, JSON.stringify(live));
    delete manager.initialize;
    await manager.restoreIfEnabled();
    assert.equal(manager.gateway.getStatus().running, mode !== 'external');
    await manager.setGatewayRoute('claude', false);
    assert.equal(manager.getActiveClaudeProvider()?.id, mode === 'clean' ? 'api' : undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(claude)),
      mode === 'interrupted' ? { permissions: live.permissions, env: { OTHER: 'keep' } } : live);
  }
});

test('legacy Codex TOML preserves the live catalog on automatic release and manual disable', async t => {
  for (const auto of [true, false]) {
    const { manager, state, secrets, codex, catalog } = setup(t);
    const original = 'model_catalog_json = "agentsociety-model-catalog.json"\nmodel_provider = "agentsociety-codex"\n';
    fs.writeFileSync(codex, original);
    await manager.setGatewayRoute('codex', true, 'api');
    await manager.gateway.stop();
    fs.writeFileSync(catalog, '{"models":[{"slug":"keep"}]}');
    secrets.set('aiCliGateway.codexLiveBackup.secret', original);
    state.set('aiCliGateway.routeCodex.auto', auto);
    delete manager.initialize;
    await manager.restoreIfEnabled();
    assert.equal(manager.isRouteCodexViaGateway(), !auto);
    await manager.setGatewayRoute('codex', false);
    assert.equal(fs.readFileSync(codex, 'utf8'), original);
    assert.equal(fs.readFileSync(catalog, 'utf8'), '{"models":[{"slug":"keep"}]}');
  }
});

const fiblab = { name: 'Fiblab', baseUrl: 'https://llmapi.fiblab.net/v1', apiKind: 'openai',
  apiKey: 'test-only', model: 'test-chat', codexModel: 'test-chat' };

test('Web import translates only selected clients and preserves direct subscriptions across retries', async t => {
  const { manager, claude, codex } = setup(t);
  const policy = { permissions: { defaultMode: 'plan' }, env: { OTHER: 'keep' } };
  fs.writeFileSync(claude, JSON.stringify(policy));
  await manager.upsertImportedGatewayProvider(fiblab, { targets: { claude: false, codex: false } });
  const checkDirect = () => {
    assert.equal(manager.gateway.getStatus().running, false);
    assert.equal(manager.getActiveClaudeProvider().id, 'claude');
    assert.equal(manager.getActiveCodexProvider().id, 'chatgpt');
    assert.deepEqual(JSON.parse(fs.readFileSync(claude)), policy);
    assert.equal(fs.existsSync(codex), false);
  };
  checkDirect();
  const both = { targets: { claude: true, codex: true } };
  const error = t.mock.method(manager, 'storeCodexLiveBackup', async () => { throw Error('locked'); });
  await assert.rejects(manager.upsertImportedGatewayProvider(fiblab, both), /locked/);
  error.mock.restore();
  checkDirect();
  await manager.upsertImportedGatewayProvider(fiblab, both);
  await manager.upsertImportedGatewayProvider(fiblab, both);
  assert.equal(manager.getProviders().filter(p => p.name === 'Fiblab').length, 1);
  assert.match(JSON.parse(fs.readFileSync(claude)).env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:/);
  assert.match(fs.readFileSync(codex, 'utf8'), /agentsociety-gateway/);
  for (const role of ['claude', 'codex']) await manager.setGatewayRoute(role, false);
  checkDirect();
});

test('Web import keeps native Codex Responses direct and does not change Claude', async t => {
  const { manager, claude, codex } = setup(t);
  const provider = await manager.upsertImportedGatewayProvider(
    { ...fiblab, name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
    { targets: { claude: false, codex: true } });
  assert.equal(manager.gateway.getStatus().running, false);
  assert.equal(manager.getActiveCodexProvider().id, provider.id);
  assert.equal(require('smol-toml').parse(fs.readFileSync(codex, 'utf8')).model_provider, CODEX_DIRECT_PROVIDER_ID);
  assert.equal(fs.existsSync(claude), false);
  assert.equal(manager.getActiveClaudeProvider().id, 'claude');
});

test('legacy Fiblab duplicates need confirmation and cannot remove reserved or customized entries', async t => {
  const { manager } = setup(t);
  const entries = ['first', 'unused', 'backup', 'custom', 'other-key'].map(id => ({ ...fiblab, id }));
  manager.providersCache.find(p => p.activeClaude).activeClaude = false;
  entries[0].activeClaude = true;
  entries[2].failoverClaude = 1;
  entries[3].model = 'custom';
  entries[4].apiKey = 'another';
  manager.providersCache.push(...entries);
  const targets = { claude: false, codex: false };
  await manager.upsertImportedGatewayProvider(fiblab, { targets });
  const { duplicates } = manager.previewGatewayImport(fiblab);
  assert.deepEqual(duplicates, ['unused']);
  await manager.upsertImportedGatewayProvider(fiblab, { targets, mergeIds: duplicates });
  assert.deepEqual(manager.getProviders().filter(p => p.name === 'Fiblab').map(p => p.id),
    ['first', 'backup', 'custom', 'other-key']);
});

test('import while routed and simultaneous toggles retain independent original connections', async t => {
  const { manager, claude, codex } = setup(t);
  await Promise.all(['claude', 'codex'].map(role => manager.setGatewayRoute(role, true, 'api')));
  await manager.upsertImportedGatewayProvider({ name: 'web', baseUrl: 'https://web.invalid', model: 'new', apiKey: 'web-key', apiKind: 'openai' },
    { targets: { claude: true, codex: true } });
  assert.match(fs.readFileSync(claude, 'utf8'), /127.0.0.1/);
  assert.match(fs.readFileSync(codex, 'utf8'), /agentsociety-gateway/);
  const active = manager.getActiveCodexProvider();
  await assert.rejects(manager.updateProvider(active.id, { model: '', codexModel: '' }));
  await Promise.all(['claude', 'codex'].map(role => manager.setGatewayRoute(role, false)));
  assert.equal(manager.getActiveClaudeProvider().id, 'claude');
  assert.equal(manager.getActiveCodexProvider().id, 'chatgpt');
  assert.equal(manager.gateway.getStatus().running, false);
  for (const file of [claude, codex]) assert.equal(fs.existsSync(file), false);
});

test('restart preserves unrelated edits and a failed rebind restores only that client', async t => {
  const { manager, claude, codex, catalog } = setup(t);
  fs.writeFileSync(catalog, 'original');
  for (const role of ['claude', 'codex']) await manager.setGatewayRoute(role, true, 'api');
  manager.restoreLiveConfigsBeforeShutdown();
  await manager.gateway.stop();
  const settings = '{"permissions":{"defaultMode":"plan"}}';
  const config = '[projects.new]\ntrust_level="trusted"\n';
  fs.writeFileSync(claude, settings);
  fs.writeFileSync(codex, config);
  await manager.restoreIfEnabled();
  assert.equal(manager.isRouteClaudeViaGateway(), true);
  assert.equal(manager.isRouteCodexViaGateway(), true);
  await manager.gateway.stop();
  const project = manager.projectCodexProviderLive.bind(manager);
  t.mock.method(manager, 'projectCodexProviderLive', async (...args) => {
    await project(...args);
    throw Error('write interrupted');
  });
  await assert.rejects(manager.restoreIfEnabled(), /write interrupted/);
  assert.equal(manager.getActiveCodexProvider().id, 'chatgpt');
  assert.equal(manager.gateway.getStatus().running, true);
  assert.equal(manager.isRouteClaudeViaGateway(), true);
  await manager.setGatewayRoute('claude', false);
  assert.equal(manager.getActiveClaudeProvider().id, 'claude');
  assert.equal(fs.readFileSync(codex, 'utf8'), config);
  assert.equal(fs.readFileSync(catalog, 'utf8'), 'original');
  assert.deepEqual(JSON.parse(fs.readFileSync(claude)), JSON.parse(settings));
  assert.equal(manager.gateway.getStatus().running, false);
});

test('a stale window cannot release a newer gateway or erase its backup', async t => {
  const { manager, codex, claude, secrets } = setup(t);
  for (const role of ['codex', 'claude']) await manager.setGatewayRoute(role, true, 'api');
  const second = Object.assign(Object.create(Object.getPrototypeOf(manager)), manager, {
    gateway: { ...manager.gateway, getStatus: () => ({ running: true, port: 15722 }) },
  });
  await second.restoreIfEnabled();
  const backups = new Map(secrets);
  for (const role of ['claude', 'codex']) await assert.rejects(manager.setGatewayRoute(role, false), /owner_changed/);
  manager.restoreLiveConfigsBeforeShutdown();
  for (const file of [claude, codex]) assert.match(fs.readFileSync(file, 'utf8'), /15722/);
  assert.deepEqual(secrets, backups);
  for (const role of ['claude', 'codex']) await second.setGatewayRoute(role, false);
  for (const file of [claude, codex]) assert.equal(fs.existsSync(file), false);
});

test('a broken client file does not block the other client on restart', async t => {
  for (const role of ['codex', 'claude']) {
    const files = setup(t);
    const { manager } = files;
    const other = role === 'claude' ? 'codex' : 'claude';
    for (const r of [role, other]) await manager.setGatewayRoute(r, true, 'api');
    await manager.gateway.stop();
    const original = fs.readFileSync(files[role]);
    fs.writeFileSync(files[role], '{');
    manager.gateway.getStatus = () => ({ running: true, port: 15722 });
    await assert.rejects(manager.restoreIfEnabled());
    assert.match(fs.readFileSync(files[other], 'utf8'), /15722/);
    fs.writeFileSync(files[role], original);
    for (const r of [role, other]) await manager.setGatewayRoute(r, false);
    for (const r of [role, other]) assert.equal(fs.existsSync(files[r]), false);
  }
});

test('restart respects a changed provider referenced by a Codex profile', async t => {
  const { manager, codex } = setup(t);
  const profile = 'profile = "work"\n[profiles.work]\nmodel_provider="lab"\n[model_providers.lab]\nbase_url="https://one.invalid"\n';
  fs.writeFileSync(codex, profile);
  await manager.setGatewayRoute('codex', true, 'api');
  assert.equal(require('smol-toml').parse(fs.readFileSync(codex, 'utf8')).profile, undefined);
  manager.restoreLiveConfigsBeforeShutdown();
  await manager.gateway.stop();
  const changed = profile.replace('one.invalid', 'two.invalid');
  fs.writeFileSync(codex, changed);
  await manager.restoreIfEnabled();
  assert.equal(manager.isRouteCodexViaGateway(), false);
  assert.equal(manager.getActiveCodexProvider(), undefined);
  assert.equal(fs.readFileSync(codex, 'utf8'), changed);
});

function fixture(t) {
  const dir = tempDir(t);
  const sessions = path.join(dir, 'sessions', '2026', '11', '30');
  fs.mkdirSync(sessions, { recursive: true });
  const file = path.join(sessions, 'rollout-sensitive.jsonl');
  const scan = (previous = {}, agents = ['codex']) => scanSessionUsage(previous, agents, dir, dir);
  return { dir, file, scan };
}

const line = (type, payload) => JSON.stringify({ type, payload, timestamp: new Date().toISOString() }) + '\n';
const meta = model_provider => line('session_meta', { model_provider, id: 'sensitive', cwd: '/private' });
const model = name => line('turn_context', { model: name });
function count(input_tokens, output_tokens, cached_input_tokens) {
  return line('event_msg', { type: 'token_count', info: {
    total_token_usage: { input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens: 7 },
  } });
}

test('Codex imports actual usage once, counts cached and reasoning tokens once and follows archived files', async t => {
  const { dir, file, scan } = fixture(t);
  const partial = count(125, 14, 67);
  fs.writeFileSync(file, meta('openai') + model('model-1') + line('response_item', { text: 'sensitive' }) +
    count(100, 10, 60) + count(100, 10, 60) + '{invalid}\n' + model('model-2') + partial.slice(0, -1));
  const first = await scan();
  assert.doesNotMatch(JSON.stringify(first), /sensitive|private/);
  assert.equal(first.records.length, 1);
  const r = first.records[0];
  assert.deepEqual([r.provider, r.source, r.model, r.inputTokens, r.outputTokens, r.cacheReadTokens],
    ['OpenAI', 'session', 'model-1', 40, 10, 60]);
  assert.deepEqual((await scan(first.cursor)).records, []);
  fs.appendFileSync(file, '\n');
  const after = await scan(first.cursor);
  assert.equal(after.records.length, 1);
  const added = after.records[0];
  assert.deepEqual([added.model, added.inputTokens, added.outputTokens, added.cacheReadTokens], ['model-2', 18, 4, 7]);
  const archive = path.join(dir, 'archived_sessions');
  fs.mkdirSync(archive);
  const archived = path.join(archive, path.basename(file));
  fs.copyFileSync(file, archived);
  assert.deepEqual((await scan(after.cursor)).records, []);
  fs.unlinkSync(file);
  assert.deepEqual((await scan(after.cursor)).records, []);
});

test('Codex ignores disabled clients, gateway duplicates, large attachments and unfinished events', async t => {
  const { file, scan } = fixture(t);
  fs.writeFileSync(file, meta(CODEX_GATEWAY_PROVIDER_ID) + model('proxy') + count(30, 20, 0));
  assert.deepEqual((await scan()).records, []);
  fs.writeFileSync(file, meta(CODEX_DIRECT_PROVIDER_ID) + line('response_item', { text: '长'.repeat(1600000) }) +
    model('direct') + count(12, 7, 0) + line('event_msg', { type: 'token_count', info: null }));
  assert.deepEqual(await scan({}, []), { records: [], cursor: {} });
  assert.equal((await scan()).records[0].model, 'direct');
});

test('Antigravity session overrides preserve custom settings, retain only token metadata and account for deltas', async t => {
  const { dir, scan } = fixture(t);
  configureAgentDirectory(dir, path.resolve(__dirname, '..'));
  const [flag, settings] = antigravitySessionArgs(true, dir);
  assert.equal(flag, '--settings');
  const { statusLine, modelProvider } = JSON.parse(settings);
  assert.equal(statusLine.stack_with_default, true);
  assert.equal(modelProvider, 'gemini');
  const config = path.join(dir, '.gemini', 'antigravity-cli');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'settings.json'), '{"statusLine":{"command":"user-defined"}}');
  assert.deepEqual(antigravitySessionArgs(false, dir), []);
  assert.deepEqual(antigravitySessionArgs(true, dir), ['--settings', '{"modelProvider":"gemini"}']);
  const capture = (input, output) => {
    const payload = { conversation_id: 'sensitive', email: 'sensitive@example.org', cwd: '/private',
      model: { id: 'gemini-test' }, context_window: { total_input_tokens: input, total_output_tokens: output } };
    assert.equal(execSync(statusLine.command, { input: JSON.stringify(payload), cwd: dir }).length, 0);
  };
  capture(0, 0);
  capture(100, 32);
  capture(100, 32);
  const first = await scan({}, ['antigravity']);
  assert.equal(first.records.length, 1);
  assert.equal(first.records[0].app, 'antigravity');
  capture(160, 54);
  const next = await scan(first.cursor, ['antigravity']);
  assert.deepEqual(next.records.map(r => [r.model, r.inputTokens, r.outputTokens]), [['gemini-test', 60, 22]]);
  assert.equal(aggregateUsage([...first.records, ...next.records], () => 'today').byApp.antigravity.input, 160);
  const folder = path.join(dir, 'antigravity-usage');
  const data = fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8');
  assert.doesNotMatch(data, /sensitive|private/);
  assert.equal(data.trim().split('\n').length, 2);
});

test('Claude sessions retain complete UTF-8 lines across chunks, partial writes and a concurrent move', async t => {
  const { dir, file } = fixture(t);
  const { scanClaudeSessionUsage } = require('../out/services/claudeSessionUsage');
  const { readSessionLines } = require('../out/services/sessionFiles');
  const entry = id => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: {
    id, role: 'assistant', model: 'test', usage: { input_tokens: 42, output_tokens: 8 }, content: '私有'.repeat(23000),
  } });
  fs.writeFileSync(file, entry('one') + '\n' + entry('two'));
  const first = await scanClaudeSessionUsage({}, dir);
  assert.deepEqual(first.records.map(r => r.requestId), ['one']);
  assert.doesNotMatch(JSON.stringify(first.records), /私有/);
  fs.appendFileSync(file, '\n');
  const next = await scanClaudeSessionUsage(first.cursor, dir);
  assert.deepEqual(next.records.map(r => r.requestId), ['two']);
  fs.unlinkSync(file);
  assert.equal(await readSessionLines(file, 32, () => assert.fail()), 32);
});
