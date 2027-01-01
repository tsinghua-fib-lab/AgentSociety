const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { parse } = require('smol-toml');

function load(relative, dependencies = {}, extra = '') {
  const code = fs.readFileSync(require.resolve('../out/' + relative), 'utf8') + extra;
  const exported = {};
  vm.runInNewContext(code, { exports: exported, Buffer, process, console, URL, setTimeout, clearTimeout,
    require: (name) => dependencies[name] ?? (name.startsWith('.') || name === 'vscode' ? {} : require(name)),
  });
  return exported;
}

function request(base, token) {
  return new Promise((resolve, reject) => {
    http.get(`${base}/v1/models`, { headers: token ? { authorization: `Bearer ${token}` } : {}, agent: false }, (response) => {
      response.resume(); response.on('end', () => resolve(response.statusCode));
    }).on('error', reject);
  });
}

test('gateway usage delivers changes once, retries undelivered details and keeps live updates during a scan', async () => {
  const { ConfigPageViewProvider } = load('configPageViewProvider');
  const messages = [];
  let delivered = true;
  const panel = Object.create(ConfigPageViewProvider.prototype);
  panel._panel = { visible: true, webview: { postMessage: async msg => { messages.push(msg); return delivered; } } };
  panel._usageRevision = 0;
  panel._webviewReady = true;
  panel._gatewayPrices = () => ({ remote: {}, custom: {} });
  let records = [{ requestId: 'a' }];
  const manager = {
    getPersistedUsage: async () => records, getSessionUsage: () => [],
    getBudgetStatus: () => null, getPublicStatus: () => ({}),
    getFiblabPricing: () => undefined, getRemotePricing: () => ({}), getPricingSources: () => undefined, refreshObservedRemotePricing: async () => ({}),
  };
  ConfigPageViewProvider.gatewayManager = manager;
  await panel._postStoredGatewayUsage(manager, 1);
  assert.equal(messages.at(-1).records, records);
  await panel._postStoredGatewayUsage(manager, 2);
  assert.equal(messages.at(-1).scannedAt, 2);
  assert.ok(!('records' in messages.at(-1)) && !('prices' in messages.at(-1)));
  await panel._refreshUsagePricing(manager);
  assert.equal(messages.length, 2);
  records = [{ requestId: 'b' }];
  delivered = false;
  await panel._postStoredGatewayUsage(manager);
  assert.equal(messages.at(-1).records, records);
  delivered = true;
  await panel._postStoredGatewayUsage(manager);
  assert.equal(messages.at(-1).records, records);
  let release;
  panel._usageRead = new Promise(resolve => { release = resolve; });
  const pending = panel._pushGatewayUsageData();
  records = [];
  release();
  await pending;
  assert.equal(messages.at(-1).records, records);
  panel._panel.visible = false;
  await panel._pushGatewayUsageData();
  assert.equal(messages.length, 5);
});

test('an interrupted wizard validation can retry and an older response cannot overwrite the latest health', async () => {
  const { ConfigPageViewProvider } = load('configPageViewProvider');
  const panel = Object.create(ConfigPageViewProvider.prototype);
  const messages = [];
  const updates = [];
  ConfigPageViewProvider.configHealthStatus = { updateFromValidation: (...args) => updates.push(args) };
  panel._panel = { webview: { postMessage: msg => messages.push(msg) } };
  panel.validationRevision = 0;
  panel._validateModel = async () => { throw new Error('sensitive workspace content'); };
  await panel._handleValidateConfig({ llmModel: 'one' }, 'default', 1);
  assert.equal(messages[0].requestId, 1);
  assert.equal(messages[0].success, false);
  assert.doesNotMatch(JSON.stringify(messages), /sensitive/);
  let release;
  panel._validateModel = () => new Promise(resolve => { release = resolve; });
  const first = panel._handleValidateConfig({ llmModel: 'two' }, 'default', 2);
  panel._validateModel = async () => ({ success: true });
  await panel._handleValidateConfig({ llmModel: 'three' }, 'default', 3);
  release({ success: false });
  await first;
  assert.deepEqual(updates.map(([, model]) => model), ['one', 'three']);
  assert.deepEqual(messages.map(msg => msg.requestId), [1, 3, 2]);
});

test('half-open circuit admits one probe and recovers after success', () => {
  const cb = require('../out/services/gatewayFailover');
  const states = new Map(); const base = 'https://example.invalid';
  for (let i = 0; i < cb.FAILOVER_FAILURE_THRESHOLD; i++) cb.recordUpstreamFailure(states, base, 0);
  const state = states.get(base); const now = cb.FAILOVER_COOLDOWN_MS + 1;
  assert.equal(cb.isCircuitOpen(state, now), false);
  assert.equal(cb.isHalfOpen(state, now), true);
  state.halfOpen = true;
  assert.equal(cb.isCircuitOpen(state, now), true);
  cb.recordUpstreamSuccess(states, base);
  assert.equal(cb.upstreamHealth(states.get(base)), 'healthy');
});

test('gateway rejects missing, placeholder and incorrect credentials before upstream access', async (t) => {
  let calls = 0;
  const upstream = http.createServer((_req, res) => { calls++; res.end('{}'); });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const { AiCliGateway } = require('../out/services/aiCliGateway');
  const { getOrCreateGatewayAuthToken } = require('../out/services/aiCliGatewayUpstream');
  const gateway = new AiCliGateway(); t.after(() => gateway.stop());
  const status = await gateway.start({ claude: [{ baseUrl: `http://127.0.0.1:${upstream.address().port}`, apiKey: 'upstream-key', apiKind: 'openai' }], codex: [] });
  for (const token of [undefined, 'agentsociety-gateway', 'wrong']) assert.equal(await request(status.baseUrl, token), 401);
  assert.equal(calls, 0);
  assert.equal(await request(status.baseUrl, getOrCreateGatewayAuthToken()), 200);
});

test('MCP serialization quotes ids, headers and env keys without dropping data', () => {
  const helpers = load('services/mcpServerManager', {}, '\nexports.serialize = codexMcpBlockLines; exports.upsert = upsertCodexMcpBlocks; exports.claude = toClaudeMcpEntry;');
  const id = 'agentsociety-x]\n[mcp_servers.evil'; const header = 'X-Token\n[mcp_servers.other]';
  const server = { id, name: 'sample', transport: 'http', url: 'https://example.invalid', enabledCodex: true, httpHeaders: { [header]: 'value' }, env: { 'key.with.dot': 'value' } };
  const doc = parse(helpers.serialize(server).join('\n'));
  assert.deepEqual(Object.keys(doc.mcp_servers), [id]);
  assert.equal(doc.mcp_servers[id].http_headers[header], 'value');
  const stdio = parse(helpers.serialize({ ...server, transport: 'stdio', command: 'python' }).join('\n'));
  assert.equal(stdio.mcp_servers[id].env['key.with.dot'], 'value');
  const once = helpers.upsert('', [server]);
  assert.equal(helpers.upsert(once, [server]), once);
  assert.equal(helpers.claude({ ...server, transport: 'sse' }).type, 'sse');
  assert.throws(() => helpers.serialize({ ...server, transport: 'sse' }), /SSE/);
});

test('MCP editor preserves argument boundaries and validates environment/header maps', () => {
  const { parseMcpArgs, parseMcpStringMap } = require('../out/shared/mcpServerDraft');
  assert.deepEqual(parseMcpArgs('["--name=a,b", "a path with spaces", "line\\nnext"]'), ['--name=a,b', 'a path with spaces', 'line\nnext']);
  assert.deepEqual(parseMcpStringMap('{"API_KEY":"private","X-Custom":"a,b"}'), { API_KEY: 'private', 'X-Custom': 'a,b' });
  for (const value of ['{"name":"wrong"}', '[1]', 'not JSON']) assert.throws(() => parseMcpArgs(value));
  for (const value of ['[]', 'null', '{"key":12}']) assert.throws(() => parseMcpStringMap(value));
});

test('MCP probe preserves endpoints and sessions, reads open SSE streams and all tool pages', async (t) => {
  const { probeHttpMcpServer, normalizeMcpHttpEndpoint } = require('../out/services/mcpClient');
  const calls = [];
  let released = false, streamClosed = false;
  const server = http.createServer(async (req, res) => {
    assert.equal(req.url, '/rpc/research?tenant=fixture');
    assert.equal(req.headers.authorization, 'Bearer fixture');
    if (req.method === 'DELETE') { released = true; res.writeHead(204); res.end(); return; }
    let text = ''; for await (const chunk of req) text += chunk;
    const body = JSON.parse(text); calls.push(body.method);
    if (body.method === 'initialize') {
      res.setHeader('Mcp-Session-Id', 'test-session'); res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } })); return;
    }
    assert.equal(req.headers['mcp-session-id'], 'test-session');
    assert.equal(req.headers['mcp-protocol-version'], '2025-11-25');
    if (body.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
    assert.equal(body.method, 'tools/list');
    if (body.params.cursor) {
      assert.equal(body.params.cursor, 'page-two'); res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'paper_get' }, { name: 'paper_search' }] } })); return;
    }
    res.setHeader('content-type', 'text/event-stream');
    res.write('data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n');
    res.write('data: ' + JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'paper_search' }], nextCursor: 'page-two' } }) + '\r\n\r\n');
    res.once('close', () => { streamClosed = true; });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const endpoint = `http://127.0.0.1:${server.address().port}/rpc/research?tenant=fixture`;
  assert.equal(normalizeMcpHttpEndpoint(endpoint), endpoint);
  for (const url of ['file:///mcp', 'https://user:secret@example.invalid/mcp', 'https://example.invalid/mcp#bad']) assert.equal(normalizeMcpHttpEndpoint(url), null);
  const result = await probeHttpMcpServer(endpoint, { Authorization: 'Bearer fixture' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.tools, ['paper_search', 'paper_get']);
  assert.deepEqual(calls, ['initialize', 'notifications/initialized', 'tools/list', 'tools/list']);
  assert.equal(released, true);
  assert.equal(streamClosed, true);
});

test('MCP probe handles resources-only servers and rejects JSON-RPC errors and redirects', async (t) => {
  const { probeHttpMcpServer } = require('../out/services/mcpClient');
  const server = http.createServer(async (req, res) => {
    if (req.url === '/redirect') { res.writeHead(307, { location: '/unexpected' }); res.end(); return; }
    assert.notEqual(req.url, '/unexpected');
    let text = ''; for await (const chunk of req) text += chunk;
    const body = JSON.parse(text); res.setHeader('content-type', 'application/json');
    if (req.url === '/resources') {
      if (body.method === 'initialize') { res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-11-25', capabilities: { resources: {} } } })); return; }
      assert.equal(body.method, 'notifications/initialized'); res.writeHead(202); res.end(); return;
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32603, message: 'private server detail' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const result = await probeHttpMcpServer(`http://127.0.0.1:${server.address().port}/rpc`);
  assert.equal(result.ok, false); assert.equal(result.status, 200);
  assert.ok(!result.error.includes('private server detail'));
  const resources = await probeHttpMcpServer(`http://127.0.0.1:${server.address().port}/resources`);
  assert.equal(resources.ok, true); assert.deepEqual(resources.tools, []);
  const redirect = await probeHttpMcpServer(`http://127.0.0.1:${server.address().port}/redirect`);
  assert.equal(redirect.ok, false); assert.equal(redirect.status, 307);
});

test('literature library embeds valid JavaScript and safely encodes index metadata', () => {
  const { LiteratureIndexViewer } = load('literatureIndexViewer', {
    vscode: { workspace: { workspaceFolders: [{ uri: { fsPath: '/fixture' } }] } },
    './i18n': { isExtensionZh: () => true },
    './atReference': { filePathToAtReference: () => '@paper.md' },
  });
  const panel = { webview: { html: '' } };
  const payload = '</script><img src=x onerror="PWN()">';
  LiteratureIndexViewer.updateWebview(panel, { entries: [{ title: payload, keywords: [payload] }] }, '/fixture/index.json');
  assert.ok(!panel.webview.html.includes(payload));
  const scripts = [...panel.webview.html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new vm.Script(scripts[0][1]));
});

test('paper and PID data are escaped in rendered HTML', () => {
  const payload = '<img src=x onerror="PWN()">';
  const { PaperArtifactViewer } = load('paperArtifactViewer', { './viewerUi': require('../out/viewerUi') });
  for (const data of [{ score: payload, dimensions: { [payload]: payload } }, { blocking_issues: [payload], summary: payload }]) {
    const html = PaperArtifactViewer.renderReview(data, 'review.json', false);
    assert.ok(!html.includes(payload)); assert.ok(html.includes('&lt;img'));
  }
  assert.ok(!PaperArtifactViewer.renderFigureArgMap({ [payload]: { figure_id: payload, roles: [payload], claim_ids: [payload] } }, 'map.json', false).includes(payload));
  const { PidStatusViewer } = load('pidStatusViewer');
  assert.ok(!PidStatusViewer.prototype.getWebviewContent({ pid: payload, status: payload, experiment_id: payload, start_time: payload, end_time: payload, step_count: payload, simulation_time: payload }, false).includes(payload));
});

test('both shipped env templates require replacing API key placeholders', () => {
  const { hasConfiguredLlmApiKey } = load('runtimeConfig');
  for (const llmApiKey of ['', '   ', 'your_api_key', 'your-api-key-here', 'sk-your-litellm-virtual-key', 'your-litellm-api-key']) {
    assert.equal(hasConfiguredLlmApiKey({ llmApiKey }), false, llmApiKey);
  }
  assert.equal(hasConfiguredLlmApiKey({ llmApiKey: 'a-real-provider-key' }), true);
});

test('model discovery returns only provider data and reports unsupported endpoints', async (t) => {
  const { fetchProviderModels } = require('../out/services/providerModels');
  const seen = [];
  let missing = false;
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url, key: req.headers.authorization });
    if (missing || req.url !== '/api/v7/models') { res.writeHead(404); res.end(); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'account-model-new' }, { id: 'account-model-new' }, null, { id: 42 }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v7`;
  const available = await fetchProviderModels(base, 'owned-test-key', 'openai');
  assert.equal(available.ok, true);
  assert.deepEqual(available.models, [{ id: 'account-model-new' }]);
  assert.deepEqual(seen, [{ path: '/api/v7/models', key: 'Bearer owned-test-key' }]);
  missing = true;
  const unavailable = await fetchProviderModels(base, 'owned-test-key', 'openai');
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.error, 'models_not_supported');
  const urls = [];
  const official = load('services/providerModels', {
    '../aiCli/providerBaseUrl': require('../out/aiCli/providerBaseUrl'),
    '../aiCli/officialEndpoints': require('../out/aiCli/officialEndpoints'),
    './httpClient': { requestJson: async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ data: [{ id: 'official-account-only' }] }) };
    } },
  });
  const listed = await official.fetchProviderModels('https://api.openai.com/v1', 'owned-key', 'openai');
  assert.deepEqual(urls, ['https://api.openai.com/v1/models']);
  assert.equal(JSON.stringify(listed.models), '[{"id":"official-account-only"}]');
});

test('EasyPaper save preserves advanced settings and persists VLM disablement', (t) => {
  const os = require('node:os');
  const yaml = require('js-yaml');
  const { readEasyPaperConfig, writeEasyPaperConfig } = require('../out/services/easyPaperWorkspaceConfig');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-paper-config-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'paper.yaml');
  const template = path.join(__dirname, '../plugins/easypaper/skills/easypaper-setup-environment/config.example.yaml');
  fs.writeFileSync(filename, yaml.dump({
    tools: { paper_search: { timeout: 37 } },
    skills: { venue_profile: 'custom-venue' },
    agents: [
      { name: 'writer', model: { model_name: 'before', temperature: 0.2 }, writer_config: { max_review_iterations: 7 } },
      { name: 'custom', model: { model_name: 'untouched' } },
      { name: 'vlm_review', vlm_review_config: { render_dpi: 200 } },
    ],
  }));
  const config = { llmModelName: 'account-model-new', llmApiKey: 'test-key', llmBaseUrl: 'https://example.invalid/v1', vlmEnabled: false, vlmProvider: 'openai', vlmModel: 'vision-custom', vlmApiKey: 'vision-key', vlmBaseUrl: 'https://example.invalid/v1' };
  writeEasyPaperConfig(filename, config, template);
  const saved = yaml.load(fs.readFileSync(filename, 'utf8'));
  assert.equal(saved.tools.paper_search.timeout, 37);
  assert.equal(saved.skills.venue_profile, 'custom-venue');
  assert.equal(saved.agents.find((a) => a.name === 'writer').writer_config.max_review_iterations, 7);
  assert.equal(saved.agents.find((a) => a.name === 'writer').model.temperature, 0.2);
  assert.equal(saved.agents.find((a) => a.name === 'custom').model.model_name, 'untouched');
  assert.equal(saved.agents.find((a) => a.name === 'vlm_review').vlm_review_config.render_dpi, 200);
  assert.equal(readEasyPaperConfig(filename).vlmEnabled, false);
  assert.equal(saved.agents.find((a) => a.name === 'vlm_review').vlm_review_config.enabled, false);
  assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
  const before = fs.readFileSync(filename, 'utf8');
  assert.throws(() => writeEasyPaperConfig(filename, { ...config, llmModelName: '' }, template));
  assert.equal(fs.readFileSync(filename, 'utf8'), before);
});

function deviceLoginHarness(t) {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const children = []; const states = [];
  const { CodexDeviceLogin } = load('services/codexDeviceLogin', {
    './agentTerminal': require('../out/services/agentTerminal'),
    child_process: { spawn(command, args, options) {
      assert.equal(command, 'codex');
      assert.deepEqual(Array.from(args), ['app-server', '--listen', 'stdio://']);
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), options, sent: [],
        kill() { this.killed = true; this.exitCode = 0; this.emit('close'); },
        reply(message) { this.stdout.write(`${JSON.stringify(message)}\n`); },
      });
      child.stdin.on('data', (line) => child.sent.push(JSON.parse(String(line))));
      children.push(child); return child;
    } },
  });
  const login = new CodexDeviceLogin((state) => states.push(state), 'test');
  t.after(() => login.dispose());
  const begin = () => {
    login.start({ HTTPS_PROXY: 'http://localhost:1234' });
    const child = children.at(-1); child.emit('spawn'); child.reply({ id: 1, result: { userAgent: 'test' } });
    return child;
  };
  const issued = { type: 'chatgptDeviceCode', loginId: 'private-login-id', userCode: 'TEST-CODE', verificationUrl: 'https://auth.openai.com/codex/device' };
  return { login, children, states, begin, issued };
}

test('device sign-in uses official RPC, cancels cleanly and ignores an earlier login completion', (t) => {
  const { login, children, begin, issued } = deviceLoginHarness(t);
  const first = begin(); login.start(); assert.equal(children.length, 1);
  assert.deepEqual(first.sent.map((m) => m.method), ['initialize', 'initialized', 'account/login/start']);
  assert.equal(first.sent[2].params.type, 'chatgptDeviceCode');
  assert.equal(first.options.env.HTTPS_PROXY, 'http://localhost:1234');
  assert.equal(first.options.env.PATH, process.env.PATH);
  first.reply({ id: 2, result: issued });
  assert.equal(login.snapshot().userCode, 'TEST-CODE');
  assert.equal(login.snapshot().loginId, undefined);
  login.cancel();
  assert.equal(first.sent.at(-1).method, 'account/login/cancel');
  assert.equal(login.snapshot().status, 'cancelled');
  assert.equal(login.snapshot().userCode, undefined);
  const second = begin(); assert.ok(first.killed);
  first.reply({ method: 'account/login/completed', params: { loginId: issued.loginId, success: true } });
  assert.equal(login.snapshot().status, 'starting');
  second.reply({ id: 2, result: issued });
  second.reply({ method: 'account/login/completed', params: { loginId: 'different', success: true } });
  assert.equal(login.snapshot().status, 'waiting');
  second.reply({ method: 'account/login/completed', params: { loginId: issued.loginId, success: true } });
  assert.equal(login.snapshot().status, 'success');
  assert.equal(login.snapshot().userCode, undefined); assert.ok(second.killed);
});

test('device sign-in rejects unofficial URLs and clears codes on failure, cancellation and disposal', (t) => {
  const { login, begin, issued, states } = deviceLoginHarness(t);
  for (const [message, code, expected, httpStatus] of [
    ['failed to request device code: device code request failed with status 403 Forbidden', -32603, 'requestRejected', 403],
    ['status 429 Too Many Requests', -32603, 'rateLimited', 429],
    ['HTTP 503 Service Unavailable', -32603, 'serviceUnavailable', 503],
    ['error sending request for url (https://auth.openai.com/api/accounts/deviceauth/usercode)', -32603, 'networkError'],
    ['certificate verify failed', -32603, 'tlsError'],
    ['unknown variant chatgptDeviceCode', -32602, 'unsupportedCli'],
    ['forced_login_method is api', -32603, 'policyBlocked'],
  ]) {
    begin().reply({ id: 2, error: { code, message } });
    assert.equal(login.snapshot().error, expected);
    assert.equal(login.snapshot().httpStatus, httpStatus);
    assert.equal(login.snapshot().rpcCode, code);
    assert.equal(login.snapshot().phase, 'requestingCode');
    assert.equal(login.snapshot().userCode, undefined);
  }
  for (const url of ['http://auth.openai.com/codex/device', 'https://auth.openai.com.example/codex/device', 'https://user@auth.openai.com/codex/device', 'https://auth.openai.com/other']) {
    begin().reply({ id: 2, result: { ...issued, verificationUrl: url } });
    assert.equal(login.snapshot().error, 'invalidResponse');
  }
  const failed = begin(); failed.reply({ id: 2, result: issued });
  failed.reply({ method: 'account/login/completed', params: { loginId: issued.loginId, success: false, error: 'private-server-details' } });
  assert.equal(login.snapshot().error, 'loginFailed');
  assert.equal(JSON.stringify(states).includes('private-server-details'), false);
  const missing = begin(); missing.emit('error', Object.assign(new Error('private-path'), { code: 'ENOENT' }));
  assert.equal(login.snapshot().error, 'missingCli');
  const expired = begin(); expired.reply({ id: 2, result: issued });
  expired.reply({ method: 'account/login/completed', params: { loginId: issued.loginId, success: false, error: 'device code expired' } });
  assert.equal(login.snapshot().error, 'expired');
  assert.equal(login.snapshot().phase, 'authorizing');
  const cancelled = begin(); login.cancel(); assert.ok(cancelled.killed);
  assert.equal(login.snapshot().status, 'cancelled');
  const closed = begin(); closed.emit('close'); assert.equal(login.snapshot().error, 'processExited');
  const disposed = begin(); disposed.reply({ id: 2, result: issued });
  login.dispose(); assert.ok(disposed.killed); assert.equal(login.snapshot().userCode, undefined);
});

test('device sign-in opens the browser when clipboard access fails and reports each action separately', async () => {
  const messages = []; const opened = [];
  const { ConfigPageViewProvider } = load('configPageViewProvider', {
    vscode: { env: {
      clipboard: { writeText: async () => { throw new Error('clipboard unavailable'); } },
      openExternal: async (url) => { opened.push(url); return true; },
    }, Uri: { parse: (url) => url } },
  });
  const panel = Object.create(ConfigPageViewProvider.prototype);
  let state = { status: 'waiting', userCode: 'TEST-CODE', verificationUrl: 'https://auth.openai.com/codex/device' };
  panel._codexDeviceLogin = { snapshot: () => state };
  panel._panel = { webview: { postMessage: async (message) => { messages.push(message); } } };
  await panel._handleCodexDeviceLoginAction('copyAndOpen');
  assert.deepEqual(opened, [state.verificationUrl]);
  assert.equal(messages[0].command, 'codexDeviceLoginActionError');
  assert.equal(messages[0].action, 'copy');
  state = { status: 'error' };
  await panel._handleCodexDeviceLoginAction('open'); assert.equal(opened.length, 1);
  await panel._handleCodexDeviceLoginAction('help');
  assert.equal(opened.at(-1), 'https://developers.openai.com/codex/auth');
  assert.equal(JSON.stringify(messages).includes('TEST-CODE'), false);
});

test('CLI primary selection enforces subscription and API protocol compatibility', async () => {
  const auth = require('../out/aiCli/providerAuth');
  const { providerSupportsRole, clampProviderRoleFlags } = auth;
  for (const [baseUrl, apiKind, authMode, claude, codex] of [
    ['https://api.openai.com/v1', 'openai', 'subscription', false, true],
    ['https://api.anthropic.com', 'anthropic', 'subscription', true, false],
    ['https://custom.example/v1', 'openai', 'subscription', false, false],
    ['https://custom.example/v1', 'openai', 'api', true, true],
    ['https://custom.example', 'anthropic', 'api', true, false],
  ]) {
    const provider = { baseUrl, apiKind, authMode, apiKey: 'test', activeClaude: true, activeCodex: true };
    assert.equal(providerSupportsRole(provider, 'claude'), claude);
    assert.equal(providerSupportsRole(provider, 'codex'), codex);
    const normalized = clampProviderRoleFlags(provider);
    assert.equal(normalized.activeClaude, claude); assert.equal(normalized.activeCodex, codex);
  }
  const { AiCliGatewayManager } = load('services/aiCliGatewayManager', {
    './cliConfigFiles': require('../out/services/cliConfigFiles'),
    '../aiCli/providerAuth': auth,
    '../aiCli/providerSetup': require('../out/aiCli/providerSetup'),
    './codexSettings': { detectCodexOfficialLogin: async () => true },
  });
  const manager = Object.create(AiCliGatewayManager.prototype);
  let providers = [
    { id: 'subscription', baseUrl: 'https://api.openai.com/v1', apiKind: 'openai', authMode: 'subscription', apiKey: '', activeClaude: false, activeCodex: false },
    { id: 'api', baseUrl: 'https://owned.example/v1', apiKind: 'openai', authMode: 'api', apiKey: 'test', activeClaude: true, activeCodex: true },
  ];
  manager.context = { globalState: { get() {} }, secrets: { get: async () => undefined } };
  manager.initialize = async () => {}; manager.getProviders = () => providers.map((p) => ({ ...p }));
  manager.gateway = { getStatus: () => ({ running: false }) };
  manager.normalizeProvider = clampProviderRoleFlags; manager.saveProviders = async (next) => { providers = next; };
  manager.applyActiveCodexProvider = async () => ({}); manager.getPublicStatus = () => ({});
  await manager.refreshCodexOfficialLogin();
  await assert.rejects(() => manager.activateProvider('subscription', 'claude'), /not_eligible_for_claude/);
  await manager.activateProvider('subscription', 'codex');
  assert.equal(providers[0].activeCodex, true); assert.equal(providers[1].activeCodex, false);
  assert.equal(providers[1].activeClaude, true);
});

test('MCP registry queries latest versions and follows opaque cursors without running servers', async (t) => {
  const { registryRequestUrl, parseRegistryPage, fetchRegistryPage } = require('../out/services/mcpRegistry');
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url.startsWith('/redirect/')) { res.writeHead(302, { Location: '/registry/servers' }); res.end(); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ servers: [null, { server: { name: 'old', version: '1' }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'deleted' } } },
      { server: { name: 'org.example/search', version: '2', remotes: [null, { type: 'streamable-http', url: 'https://example.invalid/mcp' }] } }], metadata: { nextCursor: 'name:a/b=2+3' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const source = `http://127.0.0.1:${server.address().port}/registry`;
  const url = new URL(registryRequestUrl(source, ' search ', 'name:a/b=2+3'));
  assert.equal(url.searchParams.get('version'), 'latest'); assert.equal(url.searchParams.get('search'), 'search');
  assert.equal(url.searchParams.get('cursor'), 'name:a/b=2+3');
  const page = await fetchRegistryPage({ source, search: 'search', cursor: 'name:a/b=2+3' });
  assert.deepEqual(page.servers.map((row) => row.name), ['org.example/search']);
  assert.equal(page.servers[0].remotes.length, 1); assert.equal(page.nextCursor, 'name:a/b=2+3');
  await assert.rejects(fetchRegistryPage({ source: source.replace('/registry', '/redirect') }), /registry_http_302/);
  assert.equal(seen.length, 2); assert.throws(() => parseRegistryPage({}), /invalid_registry_response/);
  assert.throws(() => registryRequestUrl('https://user:secret@example.invalid'), /invalid_registry_source/);
});

test('MCP registry templates preserve argv boundaries, variables and client opt-in', () => {
  const { registryVariants, resolveRegistryServer } = require('../out/shared/mcpRegistry');
  const server = { name: 'org.example/search', version: '2', remotes: [{ type: 'streamable-http', url: '{baseUrl}/mcp', variables: { baseUrl: { isRequired: true } }, headers: [{ name: 'Authorization', value: 'Bearer {token}', variables: { token: { isRequired: true, isSecret: true } } }] }], packages: [
    { registryType: 'npm', identifier: '@example/mcp', version: '2.1.0', transport: { type: 'stdio' }, packageArguments: [{ type: 'named', name: '--path', isRequired: true }, { type: 'positional', value: '{literal}' }], environmentVariables: [{ name: 'TOKEN', isRequired: true }] },
    { registryType: 'pypi', identifier: 'example-mcp', version: '2.1.0', registryBaseUrl: 'https://pypi.org', transport: { type: 'stdio' } },
    { registryType: 'oci', identifier: 'ghcr.io/example/mcp', version: '2.1.0', transport: { type: 'stdio' }, environmentVariables: [{ name: 'TOKEN', value: 'public-default' }] },
  ] };
  const variants = registryVariants(server);
  assert.throws(() => resolveRegistryServer(server, variants[0], {}), /required/);
  const remote = resolveRegistryServer(server, variants[0], { baseUrl: 'https://example.invalid', 'header:Authorization:variable:token': 'owned-token' });
  assert.equal(remote.url, 'https://example.invalid/mcp'); assert.equal(remote.httpHeaders.Authorization, 'Bearer owned-token');
  assert.equal(remote.enabledClaude, false); assert.equal(remote.enabledCodex, false);
  const scoped = { remote: { type: 'streamable-http', url: 'https://example.invalid/mcp', headers: ['One', 'Two'].map((name) => ({ name, value: '{token}', variables: { token: { isSecret: true } } })) } };
  assert.deepEqual(resolveRegistryServer(server, scoped, { 'header:One:variable:token': 'first', 'header:Two:variable:token': 'second' }).httpHeaders, { One: 'first', Two: 'second' });
  const npm = resolveRegistryServer(server, variants[1], { '--path': 'a folder;$(literal)', TOKEN: 'owned-token' });
  assert.deepEqual(npm.args, ['-y', '@example/mcp@2.1.0', '--path', 'a folder;$(literal)', '{literal}']);
  assert.equal(npm.env.TOKEN, 'owned-token');
  assert.deepEqual(resolveRegistryServer(server, variants[2], {}).args, ['--index-url', 'https://pypi.org/simple', '--from', 'example-mcp==2.1.0', 'example-mcp']);
  assert.deepEqual(resolveRegistryServer(server, variants[3], {}).args, ['run', '--rm', '-i', '-e', 'TOKEN', 'ghcr.io/example/mcp:2.1.0']);
  assert.throws(() => resolveRegistryServer(server, { package: { ...server.packages[0], fileSha256: 'a'.repeat(64) } }, { '--path': 'a', TOKEN: 'x' }), /registry_integrity_required/);
  const repeated = { package: { ...server.packages[0], environmentVariables: [], packageArguments: [{ type: 'named', name: '--scope', isRepeated: true }] } };
  assert.deepEqual(resolveRegistryServer(server, repeated, { '--scope': '["a b", "c"]' }).args.slice(-4), ['--scope', 'a b', '--scope', 'c']);
});

function mcpImportHarness() {
  const client = require('../out/services/mcpClient');
  return load('services/mcpImport', { './mcpClient': client });
}

test('MCP import previews conflicts, isolates invalid rows and retains tool restrictions', () => {
  const { parseMcpImport, applyMcpImport, managedMcpId } = mcpImportHarness();
  const source = '[mcp_servers.research]\nurl="https://example.invalid/mcp"\nbearer_token_env_var="TOKEN"\nenabled_tools=["search"]\ndisabled_tools=["delete"]\ntool_timeout_sec=25\n[mcp_servers.research.http_headers]\nX-Scope="read"';
  const items = parseMcpImport(source, 'codex', []);
  assert.equal(items[0].state, 'new'); assert.equal(items[0].server.id, 'research');
  assert.equal(items[0].server.codexOptions.tool_timeout_sec, 25);
  assert.equal(items[0].server.codexOptions.enabled_tools[0], 'search');
  const imported = applyMcpImport([], items, ['research'], { claude: false, codex: false });
  assert.equal(imported.added, 1); assert.equal(imported.servers[0].enabledCodex, true);
  assert.equal(parseMcpImport(source, 'codex', imported.servers)[0].state, 'same');
  const conflict = parseMcpImport(source.replace('25', '26'), 'codex', imported.servers);
  assert.equal(conflict[0].state, 'conflict');
  assert.equal(applyMcpImport(imported.servers, conflict, [], { claude: false, codex: false }).servers[0].codexOptions.tool_timeout_sec, 25);
  const mixed = parseMcpImport(JSON.stringify({ mcpServers: { good: { command: 'python', args: ['two words'], env: { TOKEN: 'owned' } }, bad: { command: 1 }, legacy: { type: 'sse', url: 'https://example.invalid/sse' } } }), 'paste', []);
  assert.equal(mixed[0].state, 'new'); assert.equal(mixed[1].state, 'invalid');
  assert.throws(() => applyMcpImport([], mixed, ['legacy'], { codex: true, claude: false }), /sse_claude_only/);
  assert.notEqual(managedMcpId('文献'), managedMcpId('检索')); assert.notEqual(managedMcpId('a_b'), managedMcpId('a-b'));
});

function mcpManagerHarness(t, env = {}) {
  const os = require('node:os');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-mcp-import-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const codex = path.join(directory, 'config.toml'), claude = path.join(directory, '.claude.json');
  const state = new Map();
  const { McpServerManager } = load('services/mcpServerManager', {
    os: { homedir: () => directory }, '../envManager': { EnvManager: class { readEnv() { return env; } } },
    './mcpClient': require('../out/services/mcpClient'),
    './mcpImport': mcpImportHarness(), './codexSettings': {
      readCodexConfigText: () => fs.existsSync(codex) ? fs.readFileSync(codex, 'utf8') : '',
      writeCodexConfigText: (text) => fs.writeFileSync(codex, text),
    },
  });
  const manager = new McpServerManager({ globalState: { get: (key) => state.get(key), update: async (key, value) => state.set(key, value) } });
  return { manager, codex, claude, state };
}

test('saving just the reader replaces a template credential and keeps model settings intact', t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'as2-reader-env-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { EnvManager } = load('envManager', {
    './services/cliConfigFiles': require('../out/services/cliConfigFiles'),
    './shared/configDefaults': require('../out/shared/configDefaults'),
    vscode: { workspace: { workspaceFolders: [{ uri: { fsPath: root } }] } },
    './shared/outputChannels': { getMainOutputChannel: () => ({ appendLine() {} }) },
  });
  const file = path.join(root, '.env');
  const env = new EnvManager();
  fs.writeFileSync(file, 'AGENTSOCIETY_LLM_MODEL=existing\nLITERATURE_SEARCH_API_KEY=sk-your-litellm-virtual-key\n');
  assert.equal(env.readEnv().literatureSearchApiKey, '');
  env.writeEnv({ literatureSearchMcpUrl: 'https://example.org/mcp/', literatureSearchApiKey: 'sample' });
  const config = env.readEnv();
  assert.equal(config.llmModel, 'existing');
  assert.equal(config.literatureSearchApiKey, 'sample');
  assert.equal(config.literatureSearchMcpUrl, 'https://example.org/mcp/');
});

test('the marketplace hides unconfigured readers and never receives the literature credential', t => {
  const env = { literatureSearchMcpUrl: 'https://llmapi.fiblab.net/mcp/' };
  const { manager } = mcpManagerHarness(t, env);
  assert.equal(manager.listForView().length, 0);
  env.literatureSearchApiKey = 'example-secret';
  assert.equal(manager.listServers()[0].httpHeaders.Authorization, 'Bearer example-secret');
  const cards = manager.listForView();
  assert.equal(cards[0].builtin, 'literature');
  assert.ok(!JSON.stringify(cards).includes('example-secret'));
});

test('missing catalogue credentials offer settings before running a remote operation', async () => {
  const calls = [];
  const config = { literatureSearchMcpUrl: 'https://example.invalid/mcp/', literatureSearchApiKey: '' };
  const { requireLiteratureService } = load('services/literatureIngest', {
    vscode: {
      window: { showInformationMessage: (_, setup) => setup },
      commands: { executeCommand: (...args) => calls.push(args) },
    },
    '../envManager': { EnvManager: class { readEnv() { return config; } }, DEFAULT_ENV_CONFIG: {} },
    '../i18n': { isExtensionZh: () => false },
  });
  assert.equal(await requireLiteratureService('/example'), false);
  config.literatureSearchApiKey = 'workspace-key';
  assert.equal(await requireLiteratureService('/example'), true);
  assert.deepEqual(calls, [['aiSocialScientist.openConfigPage', 'literature']]);
});

test('MCP import sync preserves unrelated settings and removes adopted IDs from both clients', async (t) => {
  const { manager, codex, claude } = mcpManagerHarness(t);
  fs.writeFileSync(codex, '# retain this comment\nmodel="owned-model"\n[mcp_servers.research]\nurl="https://example.invalid/mcp"\nenabled_tools=["search"]\ntool_timeout_sec=25\n[mcp_servers.research.http_headers]\nX-Scope="read"\n[mcp_servers.unselected]\ncommand="owned-command"\n');
  fs.writeFileSync(claude, JSON.stringify({ theme: 'owned-theme', mcpServers: { unrelated: { command: 'owned' } } }));
  const preview = manager.previewImport('codex');
  await manager.applyImport(preview.token, ['research'], { claude: true, codex: false });
  let saved = parse(fs.readFileSync(codex, 'utf8'));
  assert.equal(saved.model, 'owned-model'); assert.equal(saved.mcp_servers.unselected.command, 'owned-command');
  assert.equal(saved.mcp_servers.research.enabled_tools[0], 'search'); assert.equal(saved.mcp_servers.research.tool_timeout_sec, 25);
  assert.equal(saved.mcp_servers.research.http_headers['X-Scope'], 'read');
  assert.ok(fs.readFileSync(codex, 'utf8').includes('# retain this comment'));
  assert.equal(JSON.parse(fs.readFileSync(claude)).mcpServers.research.headers['X-Scope'], 'read');
  await manager.toggleServerApp('research', 'codex', false);
  assert.equal(parse(fs.readFileSync(codex, 'utf8')).mcp_servers.research, undefined);
  await manager.removeServer('research');
  assert.equal(JSON.parse(fs.readFileSync(claude)).mcpServers.research, undefined);
  assert.equal(JSON.parse(fs.readFileSync(claude)).theme, 'owned-theme');
  assert.equal(parse(fs.readFileSync(codex, 'utf8')).mcp_servers.unselected.command, 'owned-command');
});

test('MCP import refuses stale previews and protects malformed or unsupported client files', async (t) => {
  const { manager, codex, claude, state } = mcpManagerHarness(t);
  const text = JSON.stringify({ mcpServers: { new: { command: 'owned-command' } } });
  fs.writeFileSync(claude, '{"theme":"owned"}\n'); fs.writeFileSync(codex, 'model="owned"\n');
  const inventory = manager.previewImport('paste', text);
  await manager.applyImport(inventory.token, ['new'], { claude: false, codex: false });
  assert.equal(fs.readFileSync(claude, 'utf8'), '{"theme":"owned"}\n'); assert.equal(fs.readFileSync(codex, 'utf8'), 'model="owned"\n');
  const preview = manager.previewImport('paste', text);
  state.set('agentsociety.mcpServers.v1', [{ id: 'other', name: 'Other', command: 'owned', transport: 'stdio', enabledClaude: false, enabledCodex: false }]);
  await assert.rejects(manager.applyImport(preview.token, ['new'], { claude: true, codex: false }), /mcp_import_changed/);
  assert.equal(fs.readFileSync(claude, 'utf8'), '{"theme":"owned"}\n');
  fs.writeFileSync(claude, '{"broken":'); fs.writeFileSync(codex, 'model="owned"\n');
  await assert.rejects(manager.syncLiveConfigs(), /invalid_claude_config/);
  assert.equal(fs.readFileSync(claude, 'utf8'), '{"broken":'); assert.equal(fs.readFileSync(codex, 'utf8'), 'model="owned"\n');
  fs.writeFileSync(claude, '{}'); fs.writeFileSync(codex, 'mcp_servers={other={command="owned"}}\n');
  await assert.rejects(manager.toggleServerApp('other', 'codex', true));
  assert.equal(fs.readFileSync(codex, 'utf8'), 'mcp_servers={other={command="owned"}}\n');
});

test('Web provider import updates only selected clients and preserves permission policy', async () => {
  const writes = [];
  const { AiCliGatewayManager } = load('services/aiCliGatewayManager', {
    '../aiCli/providerSetup': { needsTranslation: () => false }, // Exercise the direct-write path.
    '../aiCli/agentTools': require('../out/aiCli/agentTools'),
    './webConfigGatewayImport': require('../out/services/webConfigGatewayImport'),
    './cliConfigFiles': require('../out/services/cliConfigFiles'),
    '../aiCli/officialEndpoints': require('../out/aiCli/officialEndpoints'),
    '../aiCli/providerAuth': require('../out/aiCli/providerAuth'),
    './claudeCodeSettings': { readClaudeConfig: () => ({ permissionMode: 'default' }), writeClaudeConfig: (config) => writes.push(['claude', config]) },
  });
  const manager = Object.create(AiCliGatewayManager.prototype);
  let providers = [{ id: 'owned', name: 'Owned', baseUrl: 'https://owned.example/v1', apiKind: 'openai', authMode: 'api', apiKey: 'old-key', model: 'old-model', codexModel: 'old-model', activeClaude: true, activeCodex: true }];
  manager.context = { globalState: { get() {} }, secrets: { get: async () => undefined } };
  manager.initialize = async () => {}; manager.getProviders = () => providers.map((p) => ({ ...p }));
  manager.gateway = { getStatus: () => ({ running: false }) };
  manager.getPublicStatus = manager.gateway.getStatus;
  manager.normalizeProvider = (provider) => ({ ...provider }); manager.saveProviders = async (next) => { providers = next; };
  manager.projectCodexProviderLive = async (provider) => writes.push(['codex', provider]);
  manager.providerToClaudeConfig = (provider) => ({ model: provider.model, permissionMode: provider.permissionMode });
  manager.providerToGatewayUpstream = () => ({});
  const draft = { name: 'Imported', baseUrl: 'https://owned.example/v1', apiKind: 'openai', apiKey: 'new-key', model: 'new-model', codexModel: 'new-model', permissionMode: 'bypassPermissions' };
  await manager.upsertImportedGatewayProvider(draft, { targets: { claude: false, codex: true } });
  assert.deepEqual(writes.map(([role]) => role), ['codex']);
  const original = providers.find((p) => p.id === 'owned'); assert.equal(original.apiKey, 'old-key'); assert.equal(original.activeClaude, true); assert.equal(original.activeCodex, false);
  assert.equal(providers.find((p) => p.activeCodex).permissionMode, 'default');
  writes.length = 0;
  await manager.upsertImportedGatewayProvider({ ...draft, apiKey: 'inventory-key' }, { targets: { claude: false, codex: false } });
  assert.equal(writes.length, 0); assert.equal(providers.find((p) => p.activeClaude).id, 'owned');
  await manager.upsertImportedGatewayProvider(draft, { targets: { claude: true, codex: false } });
  assert.deepEqual(writes.map(([role]) => role), ['claude']); assert.equal(writes[0][1].permissionMode, '', 'Web import must not request a permission change');
  providers = [{ ...original, activeClaude: false, activeCodex: false, failoverClaude: true }];
  writes.length = 0;
  await manager.upsertImportedGatewayProvider(draft, { targets: { claude: false, codex: false } });
  assert.equal(providers.find((p) => p.id === 'owned').apiKey, 'old-key'); assert.equal(writes.length, 0);

  // A renamed profile is still the same connection, even when recommendations changed.
  const inventory = { targets: { claude: false, codex: false } };
  const saved = { ...original, baseUrl: 'https://OWNED.example:443/', failoverClaude: 2,
    codexModel: '', codexContextWindow: 64000, codexAutoCompactLimit: 52000, usageQuery: { mode: 'off' } };
  providers = [saved];
  const update = { ...draft, apiKey: 'old-key' };
  assert.equal(manager.previewGatewayImport(update).provider.id, saved.id);
  assert.equal(manager.previewGatewayImport({ ...update, baseUrl: 'https://owned.example/other/v1' }).provider, undefined);
  let saves = 0;
  manager.saveProviders = async next => { saves++; providers = next; };
  await manager.upsertImportedGatewayProvider(update, inventory);
  assert.equal(saves, 0);
  assert.equal(writes.length, 0);
  await manager.upsertImportedGatewayProvider(update, { targets: { claude: true, codex: false } });
  assert.equal(providers.length, 1);
  assert.equal(providers[0].name, 'Owned');
  assert.equal(providers[0].model, 'new-model');
  assert.equal(providers[0].codexModel, 'old-model');
  assert.equal(providers[0].codexAutoCompactLimit, 52000);
  assert.equal(providers[0].usageQuery.mode, 'off');
  assert.equal(providers[0].failoverClaude, 2);
  await manager.upsertImportedGatewayProvider({ ...update, model: 'other' }, { targets: { claude: false, codex: true } });
  assert.equal(providers[0].model, 'new-model');
  assert.equal(providers[0].codexModel, 'new-model');
  assert.equal(providers[0].codexContextWindow, undefined);
  assert.deepEqual(writes.map(([role]) => role), ['claude', 'codex']);
  await Promise.all([manager.upsertImportedGatewayProvider(draft, inventory), manager.upsertImportedGatewayProvider(draft, inventory)]);
  assert.equal(providers.length, 2);
  assert.equal(providers[0].apiKey, 'old-key');
  assert.equal(providers[1].apiKey, 'new-key');
  assert.equal(saves, 3);

  const web = { ...draft, source: 'web', webAccountRef: 'account', apiKey: 'new-key' };
  const stale = { ...web, id: 'stale', apiKey: '', usageQuery: { mode: 'auto' } };
  providers = [stale];
  assert.equal(manager.previewGatewayImport(web).repair, true);
  providers = [{ ...stale, usageQuery: { mode: 'custom' } }];
  assert.equal(manager.previewGatewayImport(web).repair, false);
  providers = [stale];
  assert.equal(manager.previewGatewayImport({ ...web, webAccountRef: 'other' }).provider, undefined);
  await assert.rejects(manager.upsertImportedGatewayProvider(web, inventory), /gateway_import_changed/);
  await manager.upsertImportedGatewayProvider(web, { ...inventory, repairId: stale.id });
  assert.equal(providers.length, 1);
  assert.equal(providers[0].apiKey, web.apiKey);

  providers = [
    { ...web, id: 'copy1' }, { ...web, id: 'copy2', baseUrl: 'https://OWNED.example:443/' },
    { ...web, id: 'selected', activeClaude: true }, { ...web, id: 'backup', failoverCodex: 1 },
    { ...web, id: 'custom', codexModel: 'different' }, { ...web, id: 'direct' },
    { ...web, id: 'another-key', apiKey: 'other' }, { ...web, id: 'manual', source: undefined },
  ];
  manager.context.globalState.get = key => key === 'aiCliGateway.directCodex' ? 'direct' : undefined;
  const plan = manager.previewGatewayImport(web);
  assert.equal(plan.provider.id, 'selected');
  assert.deepEqual([...plan.duplicates], ['copy1', 'copy2']);
  await manager.upsertImportedGatewayProvider(web, inventory);
  assert.equal(providers.length, 8);
  providers[0].failoverClaude = 1;
  const merge = { ...inventory, mergeIds: plan.duplicates };
  await assert.rejects(manager.upsertImportedGatewayProvider(web, merge), /gateway_import_changed/);
  providers[0].failoverClaude = 0;
  await manager.upsertImportedGatewayProvider(web, merge);
  assert.deepEqual([...providers.map(p => p.id)], ['selected', 'backup', 'custom', 'direct', 'another-key', 'manual']);
});

test('LLM validation sends thinking controls on the selected protocol and detects ignored disable requests', async () => {
  const sent = []; let reply = { choices: [{ message: { content: 'OK', reasoning_content: 'fixture reasoning' } }] };
  const { LLMValidator } = load('services/llmValidator', {
    './httpClient': { requestJson: async (url, request) => { sent.push({ url, request }); return { ok: true, status: 200, data: reply }; } },
    './validateTimeouts': { CONFIG_PAGE_API_VALIDATE_TIMEOUT_MS: 15000 },
    '../shared/outputChannels': { getMainOutputChannel: () => ({ appendLine() {} }) },
  });
  const validator = new LLMValidator();
  const config = { apiBase: 'https://owned.example/custom/v1', apiKey: 'owned-fixture', model: 'new-model-alias', thinking: 'off' };
  let result = await validator.validate(config);
  assert.equal(result.success, false); assert.match(result.error, /仍返回推理内容/);
  assert.equal(sent[0].request.body.reasoning_effort, 'none');
  reply = { content: [{ type: 'text', text: 'OK' }] };
  result = await validator.validate({ ...config, apiType: 'anthropic' });
  assert.equal(result.success, true); assert.equal(sent[1].url, 'https://owned.example/custom/v1/messages');
  assert.equal(sent[1].request.body.thinking.type, 'disabled'); assert.equal(sent[1].request.headers['x-api-key'], 'owned-fixture');
  await validator.validate({ ...config, apiType: 'anthropic', thinking: 'on' });
  assert.equal(sent[2].request.body.thinking.type, 'enabled'); assert.equal(sent[2].request.body.thinking.budget_tokens, 1024);
  await validator.validate({ ...config, thinking: 'off', extraBody: '{"chat_template_kwargs":{"enable_thinking":true,"custom":7}}' });
  assert.equal(sent[3].request.body.reasoning_effort, undefined); assert.equal(sent[3].request.body.chat_template_kwargs.enable_thinking, false);
  assert.equal(sent[3].request.body.chat_template_kwargs.custom, 7);
  await validator.validate({ ...config, thinking: '' });
  assert.equal(sent[4].request.body.reasoning_effort, undefined); assert.equal(sent[4].request.body.thinking, undefined);
});

test('Bedrock thinking optimization preserves explicit disable instructions', () => {
  const { optimizeBedrockThinking } = require('../out/services/bedrockRequestOptimizer');
  for (const model of ['claude-sonnet-4-6', 'claude-sonnet-4-5']) {
    const request = { model, thinking: { type: 'disabled' }, max_tokens: 2048 };
    assert.equal(optimizeBedrockThinking(request, { enabled: true, thinkingOptimizer: true, cacheInjection: false }), request);
  }
});

test('LLM validation translates explicit control formats while default mode leaves the request unchanged', async () => {
  let body;
  const { LLMValidator } = load('services/llmValidator', {
    './httpClient': { requestJson: async (_url, request) => { body = request.body; return { ok: true, status: 200, data: { choices: [{ message: { content: 'OK', thinking_blocks: [{ type: 'thinking', thinking: '' }] } }] } }; } },
    './validateTimeouts': { CONFIG_PAGE_API_VALIDATE_TIMEOUT_MS: 15000 },
    '../shared/outputChannels': { getMainOutputChannel: () => ({ appendLine() {} }) },
  });
  const validator = new LLMValidator();
  const config = { apiBase: 'https://owned.example/v1', apiKey: 'fixture', model: 'arbitrary-alias', extraBody: '{"custom":7}' };
  for (const thinkingFormat of ['thinking', 'enable_thinking', 'chat_template_kwargs', 'reasoning']) {
    for (const thinking of ['on', 'off']) {
      const result = await validator.validate({ ...config, thinking, thinkingFormat });
      assert.equal(result.success, true); assert.equal(body.custom, 7); assert.equal(body.reasoning_effort, undefined);
      const expected = thinking === 'on';
      if (thinkingFormat === 'thinking') assert.equal(body.thinking.type, expected ? 'enabled' : 'disabled');
      if (thinkingFormat === 'enable_thinking') assert.equal(body.enable_thinking, expected);
      if (thinkingFormat === 'chat_template_kwargs') assert.equal(body.chat_template_kwargs.enable_thinking, expected);
      if (thinkingFormat === 'reasoning') assert.equal(body.reasoning.enabled, expected);
    }
    await validator.validate({ ...config, thinking: '', thinkingFormat });
    assert.equal(body.reasoning_effort, undefined); assert.equal(body[thinkingFormat], undefined); assert.equal(body.custom, undefined);
  }
});

test('quoted JSON reasoning settings reach the runtime while their .env lines remain intact', (t) => {
  const os = require('node:os');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'as2-thinking-env-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { EnvManager } = load('envManager', {
    './services/cliConfigFiles': require('../out/services/cliConfigFiles'),
    './shared/configDefaults': require('../out/shared/configDefaults'),
    vscode: { workspace: { workspaceFolders: [{ uri: { fsPath: directory } }] } },
    './shared/outputChannels': { getMainOutputChannel: () => ({ appendLine() {} }) },
  });
  const filename = path.join(directory, '.env'), json = '{"enable_thinking":false,"custom":7}';
  for (const text of [json, "'" + json + "'", JSON.stringify(json)]) {
    const original = 'AGENTSOCIETY_LLM_EXTRA_BODY=' + text + '\nAGENTSOCIETY_CODER_LLM_EXTRA_BODY=' + text + '\n';
    fs.writeFileSync(filename, original);
    const manager = new EnvManager();
    const read = manager.readEnv();
    assert.equal(JSON.parse(read.llmExtraBody).enable_thinking, false);
    assert.equal(JSON.parse(read.coderLlmExtraBody).custom, 7);
    manager.writeEnv({ llmThinking: 'off', llmThinkingFormat: 'enable_thinking' });
    const saved = fs.readFileSync(filename, 'utf8'); assert.ok(saved.startsWith(original));
    assert.equal(manager.readEnv().llmThinkingFormat, 'enable_thinking');
  }
});

test('MCP endpoint checks distinguish authentication challenges from access failures without exposing metadata', async (t) => {
  const { probeHttpMcpServer } = require('../out/services/mcpClient');
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    if (req.method === 'DELETE') { res.writeHead(204); res.end(); return; }
    const body = JSON.parse(text);
    if (req.url === '/needs-login') {
      res.writeHead(401, { 'www-authenticate': 'Bearer resource_metadata="https://auth.example/private-metadata"' }); res.end('private diagnostic'); return;
    }
    if (req.url === '/denied') { res.writeHead(403); res.end(); return; }
    if (body.method === 'initialize') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } })); return; }
    if (body.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
    res.writeHead(403, { 'www-authenticate': 'Bearer error="insufficient_scope", scope="private-scope"' }); res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const endpoint of ['/needs-login', '/needs-scope']) {
    const result = await probeHttpMcpServer(base + endpoint);
    assert.equal(result.authRequired, true); assert.equal(result.error, 'mcp_auth_required');
    assert.ok(!JSON.stringify(result).includes('private'));
  }
  const denied = await probeHttpMcpServer(base + '/denied');
  assert.equal(denied.ok, false); assert.equal(denied.status, 403); assert.equal(denied.authRequired, undefined);
});

test('MCP OAuth starts the selected official CLI, reuses running login and rejects disabled clients or unsafe IDs', async () => {
  const terminals = [], calls = [], created = [];
  const proxy = { HTTPS_PROXY: 'http://127.0.0.1:12345' };
  const vscode = { env: { remoteName: 'ssh-remote' }, workspace: { workspaceFolders: [{ uri: { fsPath: '/owned' } }] }, window: {
    terminals, createTerminal: (options) => { created.push(options); const terminal = { name: options.name, show: () => {}, exitStatus: undefined }; terminals.push(terminal); return terminal; },
  } };
  let failure;
  const { openMcpAuthentication } = load('services/mcpAuthentication', {
    './agentTerminal': require('../out/services/agentTerminal'),
    vscode, './mcpClient': require('../out/services/mcpClient'),
    child_process: { execFile: (app, args, options, callback) => { calls.push({ app, args, options }); callback(failure, 'Usage: mcp login --no-browser'); } },
  });
  const server = { id: 'agentsociety-notes', transport: 'http', url: 'https://example.invalid/mcp', enabledCodex: true, enabledClaude: true };
  await openMcpAuthentication(server, 'codex', proxy);
  assert.equal(calls.length, 1); assert.equal(calls[0].app, 'codex'); assert.deepEqual(Array.from(calls[0].args), ['mcp', 'login', '--help']);
  assert.deepEqual(Array.from(created[0].shellArgs), ['mcp', 'login', server.id, '--no-browser']); assert.equal(created[0].env, proxy);
  await openMcpAuthentication(server, 'codex', proxy); assert.equal(calls.length, 1); assert.equal(created.length, 1);
  terminals[0].exitStatus = { code: 0 };
  await openMcpAuthentication(server, 'claude', proxy); assert.equal(calls.at(-1).app, 'claude'); assert.equal(created.length, 2);
  for (const id of ['-flag', 'server with spaces', 'server;command', 'server\ncommand']) await assert.rejects(openMcpAuthentication({ ...server, id }, 'codex'), /mcp_auth_invalid_id/);
  await assert.rejects(openMcpAuthentication({ ...server, enabledCodex: false }, 'codex'), /mcp_auth_client_disabled/);
  await assert.rejects(openMcpAuthentication({ ...server, transport: 'stdio' }, 'codex'), /mcp_auth_http_required/);
  assert.equal(calls.length, 2);
  failure = Object.assign(new Error('unavailable'), { code: 'ENOENT' });
  await assert.rejects(openMcpAuthentication({ ...server, id: 'missing' }, 'codex'), /mcp_auth_cli_missing/);
  failure = new Error('private CLI diagnostics');
  await assert.rejects(openMcpAuthentication({ ...server, id: 'unsupported' }, 'claude'), /mcp_auth_cli_unsupported/);
  assert.equal(created.length, 2);
});

test('workspace temperatures survive save, validation, explicit zero and clearing', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'as2-temperature-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const channel = { getMainOutputChannel: () => ({ appendLine() {} }) };
  const { EnvManager } = load('envManager', {
    './services/cliConfigFiles': require('../out/services/cliConfigFiles'),
    './shared/configDefaults': require('../out/shared/configDefaults'),
    vscode: { workspace: { workspaceFolders: [{ uri: { fsPath: dir } }] } },
    './shared/outputChannels': channel,
  });
  const manager = new EnvManager();
  const sent = [];
  const { LLMValidator, LLMType } = load('services/llmValidator', {
    '../shared/outputChannels': channel,
    '../shared/samplingTemperature': load('shared/samplingTemperature'),
    './httpClient': { requestJson: async (_url, request) => {
      sent.push(request.body);
      return { ok: true, status: 200, data: {} };
    } },
  });
  const validator = new LLMValidator();
  const config = { apiBase: 'https://fixture.example', apiKey: 'fixture', model: 'fixture' };
  fs.writeFileSync(path.join(dir, '.env'), 'AGENTSOCIETY_LLM_TEMPERATURE="0.7" # shared\n');
  assert.equal(manager.readEnv().llmTemperature, '0.7');
  manager.writeEnv({ coderLlmTemperature: '0' });
  const saved = manager.readEnv();
  for (const apiType of ['openai', 'anthropic']) {
    for (const [raw, expected] of [[saved.llmTemperature, 0.7], [saved.coderLlmTemperature, 0], ['', undefined]]) {
      const result = await validator.validate({ ...config, apiType, temperature: raw });
      assert.equal(result.success, true);
      assert.equal(sent.at(-1).temperature, expected);
    }
  }
  manager.writeEnv({ llmTemperature: '', coderLlmTemperature: '' });
  assert.equal(manager.readEnv().coderLlmTemperature, '');
  await validator.validate({ ...config, temperature: '0.7' }, LLMType.Embedding);
  assert.equal(sent.at(-1).temperature, undefined);
  const requests = sent.length;
  assert.equal((await validator.validate({ ...config, temperature: '0x1' })).success, false);
  assert.equal(sent.length, requests);
});

test('literature validation selects the complete reader and checks its catalogue status', async () => {
  const { ConfigPageViewProvider } = load('configPageViewProvider', { vscode: {}, './i18n': { localize: key => key }, './services/mcpClient': require('../out/services/mcpClient') });
  const panel = Object.create(ConfigPageViewProvider.prototype);
  const messages = [];
  panel._panel = { webview: { postMessage: message => messages.push(message) } };
  const reader = ['search', 'status', 'get_paper', 'read', 'list_journals', 'resolve_dois', 'search_passages', 'find_evidence'];
  let names = ['old-literature_status', 'old-literature_search', ...reader.map(k => 'new-literature_' + k)];
  let reply = { structuredContent: { searchable_records: 12 }, content: [] };
  panel._mcpJsonRpc = async (url, headers, msg) => {
    assert.equal(url, 'https://llmapi.fiblab.net/mcp/');
    assert.equal(headers.Authorization, 'Bearer test-token');
    assert.equal(headers['x-mcp-servers'], 'Literature');
    let result = {};
    if (msg.method === 'tools/list') {
      result = { tools: names.map(name => ({ name })) };
    }
    if (msg.method === 'tools/call') {
      assert.equal(msg.params.name, 'new-literature_status');
      result = reply;
    }
    return { ok: true, status: 200, data: { result }, headers: new Headers() };
  };
  const config = { literatureSearchMcpUrl: 'https://llmapi.fiblab.net/mcp/', literatureSearchApiKey: 'Bearer test-token' };
  await panel._handleValidateLiteratureSearch(config, 7);
  assert.deepEqual({ ...messages.pop() }, { command: 'literatureValidationResult', requestId: 7, success: true, statusTool: 'new-literature_status', toolCount: 8, records: 12 });
  reply = { content: [{ type: 'text', text: '{"version":"compat-postgresql"}' }] };
  await panel._handleValidateLiteratureSearch(config, 7);
  assert.equal(messages.pop().success, false);
  names = ['partial-literature_search'];
  await panel._handleValidateLiteratureSearch(config, 8);
  assert.equal(messages.pop().error, 'configPage.validation.literatureAccess');
  names = reader.flatMap(k => ['first-literature_' + k, 'second-literature_' + k]);
  await panel._handleValidateLiteratureSearch(config, 9);
  assert.equal(messages.pop().error, 'configPage.validation.literatureMultiple');
});

test('one-click import uses the assigned reader key or derives the MCP endpoint from the OpenAI base', async () => {
  const { AgentsocietyWebConfigService } = load('services/agentsocietyWebConfig', {
    vscode: { workspace: { getConfiguration: () => ({ get: () => undefined }) } },
    './webConfigGatewayImport': require('../out/services/webConfigGatewayImport'),
  });
  const service = new AgentsocietyWebConfigService();
  const user = { approval_status: 'APPROVED', litellm_api_key: 'test-virtual', litellm_api_base: 'https://llmapi.fiblab.net/v1/' };
  service.getMetadata = async () => ({});
  service.getAccessToken = async () => 'fixture-session';
  service.getApi = async (path, token) => {
    if (path.endsWith('/litellm')) return { models: ['claude-sonnet-4-6'] };
    if (path.endsWith('/pricing')) return { data: [
      { interface: 'claude_code', mode: 'chat', name: 'claude-sonnet-4-6' },
    ] };
    assert.equal(path, '/api/users/me');
    assert.equal(token, 'fixture-session');
    return user;
  };
  const derived = await service.importConfig();
  assert.equal(derived.config.literatureSearchMcpUrl, 'https://llmapi.fiblab.net/mcp/');
  assert.equal(derived.config.literatureSearchApiKey, 'test-virtual');
  user.search_api_url = 'https://reader.example.org/mcp';
  user.search_api_key = 'test-search';
  const assigned = await service.importConfig();
  assert.equal(assigned.config.literatureSearchMcpUrl, 'https://reader.example.org/mcp/');
  assert.equal(assigned.config.literatureSearchApiKey, 'test-search');
  assert.equal(assigned.config.llmApiKey, 'test-virtual');
});

test('workspace validation cache drops legacy secrets and binds success to the tested model', async () => {
  const { validationDigest, hasValidatedModel, ONBOARDING_KEYS } = require('../out/onboardingState');
  const { modelValidationInput } = require('../out/shared/defaultModelConfig');
  const config = { llmApiBase: 'https://example.invalid', llmApiKey: 'dummy-key', llmModel: 'test-model' };
  const input = modelValidationInput(config);
  let cached = { fingerprint: JSON.stringify(config), at: 1 };
  const state = {
    get: () => cached,
    update: (key, value) => { assert.equal(key, ONBOARDING_KEYS.defaultLlmValidation); cached = value; },
  };
  assert.equal(await hasValidatedModel(state, input), false);
  assert.equal(cached, undefined);
  cached = await validationDigest(input);
  assert.match(cached, /^[0-9a-f]{32}\.[0-9a-f]{64}$/);
  assert.notEqual(cached, await validationDigest(input));
  assert.equal(await hasValidatedModel(state, input), true);
  for (const field of [...Object.keys(config), 'llmThinking', 'llmApiType', 'llmTemperature', 'llmThinkingFormat']) {
    assert.equal(await hasValidatedModel(state, modelValidationInput({ ...config, [field]: 'changed' })), false);
  }
});

test('Claude subscription stays direct even with a saved OpenAI API and a separate Codex route', async () => {
  const state = new Map([['aiCliGateway.routeClaude', true], ['aiCliGateway.routeCodex', true]]);
  const writes = [];
  const { AiCliGatewayManager } = load('services/aiCliGatewayManager', {
    './cliConfigFiles': { withCliFileRollback: fn => fn() },
    '../aiCli/providerAuth': require('../out/aiCli/providerAuth'),
    '../aiCli/officialEndpoints': require('../out/aiCli/officialEndpoints'),
    './claudeCodeSettings': {
      applyClaudeOfficialSubscription: () => writes.push('subscription'),
      writeClaudeConfig: () => writes.push('api'),
    },
  });
  const manager = Object.create(AiCliGatewayManager.prototype);
  manager.context = { globalState: { get: key => state.get(key), update: async (k,v) => state.set(k,v) },
    secrets: { get: async () => undefined } };
  manager.initialize = async () => {};
  manager.getPublicStatus = () => ({});
  manager.gateway = { getStatus: () => ({ running: false }) };
  manager.log = () => {};
  manager.providersCache = [
    { id: 'api', baseUrl: 'https://example.invalid', apiKey: 'test', authMode: 'api',
      apiKind: 'openai', activeClaude: true, activeCodex: true },
    { id: 'account', baseUrl: 'https://api.anthropic.com', apiKey: '', authMode: 'subscription',
      apiKind: 'anthropic', activeClaude: false },
  ];
  manager.saveProviders = async providers => { manager.providersCache = providers; };
  assert.equal(manager.getAnthropicProviderForGateway().id, 'api');
  await manager.activateProvider('account', 'claude');
  assert.equal(manager.isRouteClaudeViaGateway(), false);
  assert.equal(manager.isRouteCodexViaGateway(), true);
  assert.equal(manager.getAnthropicProviderForGateway(), undefined);
  assert.equal(manager.gatewayRoutes().claude.length, 0);
  manager.providersCache[0].failoverClaude = true;
  assert.equal(manager.gatewayRoutes().claude.length, 0);
  await assert.rejects(manager.setGatewayRoute('claude', true), /route_requires_api/);
  assert.deepEqual(writes, ['subscription']);
  manager.providersCache[1].activeClaude = false;
  assert.equal(manager.getAnthropicProviderForGateway(), undefined);
});

test('Claude sign-in detection ignores gateway settings and returns only the account state', async () => {
  let launch;
  const { detectClaudeOfficialLogin } = load('services/claudeOfficialLogin', {
    './agentTerminal': require('../out/services/agentTerminal'),
    'node:child_process': {
      execFile(file, args, options, done) {
        launch = { file, args, options };
        done(null, '{"loggedIn":true,"authMethod":"claude.ai","email":"not-for-webview@example.test"}');
      },
    },
  });
  assert.equal(await detectClaudeOfficialLogin(), 'signedIn');
  assert.equal(launch.file, 'claude');
  assert.deepEqual([...launch.args], ['--setting-sources=', 'auth', 'status', '--json']);
  assert.ok(launch.options.timeout > 0 && launch.options.timeout < 10000);
  for (const key of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    assert.equal(launch.options.env[key], undefined);
  }
});

test('official login uses its own terminal, reopens pending login, never switches providers on login', async () => {
  const opened = [], sent = [];
  const login = require('../out/services/claudeOfficialLogin');
  const { ConfigPageViewProvider } = load('configPageViewProvider', {
    vscode: { window: { createTerminal(options) {
      const terminal = { options, shown: 0, show() { this.shown++; } };
      opened.push(terminal);
      return terminal;
    } } },
    './aiCli/providerSetup': require('../out/aiCli/providerSetup'),
    './services/agentTerminal': require('../out/services/agentTerminal'),
    './services/claudeOfficialLogin': { ...login, detectClaudeOfficialLogin: async () => 'signedIn' },
  });
  const panel = Object.create(ConfigPageViewProvider.prototype);
  panel._panel = { webview: { postMessage: async m => sent.push(m) } };
  panel._loginTerminals = new Map();
  panel._openClaudeLoginTerminal();
  panel._openClaudeLoginTerminal();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened.length, 1);
  assert.equal(opened[0].shown, 2);
  assert.equal(opened[0].options.env.ANTHROPIC_AUTH_TOKEN, null);
  assert.deepEqual([...opened[0].options.shellArgs].slice(-3), ['--setting-sources=', 'auth', 'login']);
  assert.equal(opened[0].options.isTransient, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].command, 'claudeOfficialLoginStatus');
  assert.equal(sent[0].status, 'signedIn');
});

test('quick pick filters missing keys, preserves roles, and announces automatic proxy selection', async () => {
  const providers = [
    { id: 'g', name: 'Gemini', apiKey: 'example-secret', apiKind: 'openai', authMode: 'api',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'demo' },
    { id: 'd', name: 'DeepSeek', apiKey: 'example-secret', apiKind: 'openai', authMode: 'api',
      baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
    { id: 'bad', apiKey: '', authMode: 'api', baseUrl: 'https://example.invalid' },
  ];
  let choice;
  const switches = [], commands = [];
  const { ConfigPageViewProvider } = load('configPageViewProvider', {
    './aiCli/providerSetup': require('../out/aiCli/providerSetup'),
    './aiCli/agentTools': require('../out/aiCli/agentTools'),
    './i18n': { localize: s => s },
    vscode: {
      window: {
        showQuickPick: async rows => {
          assert.equal(rows.some(row => row.choice?.role === 'claude'), false);
          assert.doesNotMatch(JSON.stringify(rows), /example-secret|example.invalid/);
          assert.match(rows.find(row => row.choice?.id === 'g').description, /proxyRequired/);
          return rows.find(row => row.choice?.id === choice && row.choice.role === 'codex');
        },
        setStatusBarMessage(text, timeout) { assert.ok(text); assert.ok(timeout > 0); },
      },
      commands: { executeCommand: id => commands.push(id) },
    },
  });
  ConfigPageViewProvider.gatewayManager = {
    initialize: async () => {}, getProviders: () => providers,
    isRouteCodexViaGateway: () => false, isRouteClaudeViaGateway: () => false,
    activateProvider: (id, role) => switches.push([id, role]),
  };
  for (choice of ['cancelled', 'g', 'd']) { await ConfigPageViewProvider.pickGatewayProvider({ get: () => ['codex'] }); }
  assert.deepEqual(commands, []);
  assert.deepEqual(switches, [['g', 'codex'], ['d', 'codex']]);
});

test('disabled clients skip login probes, session scans and writes for shared providers', async () => {
  const events = [];
  const { AiCliGatewayManager } = load('services/aiCliGatewayManager', {
    '../aiCli/providerSetup': { needsTranslation: () => false },
    '../aiCli/agentTools': require('../out/aiCli/agentTools'),
    './codexSettings': { detectCodexOfficialLogin: async () => { events.push('login'); return true; } },
  });
  const manager = Object.create(AiCliGatewayManager.prototype);
  let enabled = ['claude'];
  manager.initialize = async () => {};
  manager.context = { globalState: { get: key => key === 'enabledAgents' ? enabled : undefined } };
  manager.applyGatewayChange = apply => apply();
  manager.checkOwner = async () => {};
  manager.applyActiveClaudeProvider = async () => events.push('claude');
  manager.applyActiveCodexProvider = async () => events.push('codex');
  const shared = { activeClaude: true, activeCodex: true };
  await manager.initialize();
  await manager.checkCodexLogin();
  await manager.saveProviderChange([shared], shared);
  assert.deepEqual(events, ['claude']);
  enabled = ['codex'];
  await manager.initialize();
  assert.deepEqual(events, ['claude']);
  await Promise.all([manager.checkCodexLogin(), manager.checkCodexLogin()]);
  await manager.saveProviderChange([shared], shared);
  enabled = [];
  assert.equal(await manager.syncSessionUsage(), 0);
  assert.deepEqual(events, ['claude', 'login', 'codex']);
  assert.deepEqual(shared, { activeClaude: true, activeCodex: true });
});

test('agent preferences persist independently of saved routes and skip checks for disabled tools', async () => {
  const tools = require('../out/aiCli/agentTools');
  const settings = new Map([['gatewayClient', 'codex']]);
  const replies = [], inspected = [];
  const { ConfigPageViewProvider } = load('configPageViewProvider', {
    './aiCli/agentTools': tools,
    './services/agentMaintenance': { agentMaintenance: { inspect: async tool => inspected.push(tool) } },
    vscode: { workspace: { isTrusted: true } },
  });
  const panel = Object.create(ConfigPageViewProvider.prototype);
  panel._panel = { webview: { postMessage: msg => replies.push(msg) } };
  panel._context = { globalState: {
    get: (key, fallback) => settings.get(key) ?? fallback, update: (key, value) => settings.set(key, value),
  } };
  let routed = true;
  ConfigPageViewProvider.gatewayManager = { isRouteClaudeViaGateway: () => routed, getOutboundProxy: () => null };
  await panel._setAgentEnabled('claude', false);
  assert.deepEqual(replies.pop().enabled, tools.agentTools);
  routed = false;
  await panel._setAgentEnabled('claude', false);
  await panel._setAgentEnabled('antigravity', false);
  assert.deepEqual(settings.get('enabledAgents'), ['codex']);
  assert.equal(replies.at(-1).client, 'codex');
  await panel._agentStatus(false, 7);
  assert.deepEqual(inspected, ['codex']);
  await panel._launchAgent('antigravity');
  assert.equal(replies.at(-1).error, 'invalid');
  await panel._setAgentEnabled('claude', true);
  assert.deepEqual(settings.get('enabledAgents'), ['claude', 'codex']);
});

test('standalone agent launches require trust and never read or inject gateway credentials', async () => {
  const terminals = [], replies = [];
  const workspace = { isTrusted: false };
  const vscode = { workspace, window: { createTerminal: options => { terminals.push(options); return { show() {} }; } } };
  const tools = require('../out/aiCli/agentTools');
  const { ConfigPageViewProvider } = load('configPageViewProvider', {
    './aiCli/agentTools': tools,
    './services/agentLauncher': load('services/agentLauncher', { vscode, '../aiCli/agentTools': tools, './agentTerminal': require('../out/services/agentTerminal') }),
    './services/agentTerminal': { agentExecutable: async tool => tool === 'antigravity' ? '/usr/bin/agy' : undefined },
    vscode,
  });
  const panel = Object.create(ConfigPageViewProvider.prototype);
  panel._context = { globalState: { get: (key, fallback) => fallback } };
  panel._panel = { webview: { postMessage: msg => replies.push(msg) } };
  let reads = 0;
  ConfigPageViewProvider.gatewayManager = { getProviders: () => { reads++; return []; } };
  await panel._launchAgent('antigravity');
  workspace.isTrusted = true;
  await panel._launchAgent('aider', 'old-provider');
  await panel._launchAgent('antigravity', 'stale-provider');
  await panel._launchAgent('sh');
  await panel._launchAgent('opencode');
  await panel._launchAgent('codex');
  await panel._launchAgent('antigravity');
  assert.deepEqual(replies.map(msg => msg.error), ['untrusted', 'invalid', 'invalid', 'invalid', 'invalid', 'missing', undefined]);
  assert.equal(reads, 0);
  assert.equal(terminals.length, 1);
  assert.equal(terminals[0].env, undefined);
  assert.equal(terminals[0].shellPath, '/usr/bin/agy');
  assert.equal(terminals[0].name, 'Antigravity CLI');
  assert.equal(terminals[0].isTransient, true);
  assert.equal(terminals[0].shellArgs.length, 0);
});

test('switching, syncing and saving report inline and only explicit restart can close terminals', async () => {
  const replies = [], confirmations = [], disposed = [];
  const { ConfigPageViewProvider } = load('configPageViewProvider', {
    './aiCli/agentTools': require('../out/aiCli/agentTools'),
    './i18n': { localize: key => key },
    vscode: { window: {
      terminals: [{ name: 'Codex', dispose: () => disposed.push('codex') }],
      showWarningMessage: async (...args) => { confirmations.push(args); },
    } },
  });
  const panel = Object.create(ConfigPageViewProvider.prototype);
  panel._panel = { webview: { postMessage: msg => replies.push(msg) } };
  panel._context = { globalState: { get() {} } };
  const feedback = () => replies.filter(r => r.command === 'gatewayFeedback');
  ConfigPageViewProvider.gatewayManager = {
    getPublicStatus: () => ({}), getProviderViews: () => [],
    activateProvider: async () => {}, setGatewayRoute: async (_, enabled) => enabled ? {} : { restoredDirect: true },
    syncCodexConfigFiles: async () => {}, updateProvider: async (_, p) => p,
  };
  await panel._handleGatewayActivateProvider('p', 'codex');
  await panel._handleGatewaySetRoute('codex', true);
  await panel._handleSyncCodexConfigFiles();
  await panel._handleGatewayUpdateProvider({ id: 'p', apiKey: 'fixture', activeClaude: true, activeCodex: true });
  assert.equal(feedback().length, 4);
  assert.ok(feedback().every(item => !item.error));
  await panel._handleGatewaySetRoute('codex', false);
  assert.equal(feedback().at(-1).text, 'aiCliGateway.directRestored');
  assert.equal(confirmations.length, 0);
  assert.equal(disposed.length, 0);
  await panel._handleRestartCodexCli();
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0][1].modal, true);
  assert.equal(disposed.length, 0);
});

test('Antigravity only uses a selected Google key for an explicit single-session launch', async () => {
  const terminals = [], replies = [];
  const workspace = { isTrusted: false };
  const vscode = { workspace, window: { createTerminal: options => {
    terminals.push(options);
    return { show() {} };
  } } };
  const tools = require('../out/aiCli/agentTools');
  const { ConfigPageViewProvider } = load('configPageViewProvider', {
    './aiCli/agentTools': tools,
    './services/agentLauncher': load('services/agentLauncher', { vscode, '../aiCli/agentTools': tools, './agentTerminal': require('../out/services/agentTerminal') }),
    './services/agentTerminal': { agentExecutable: async () => '/usr/bin/agy' },
    vscode,
  });
  const panel = Object.create(ConfigPageViewProvider.prototype);
  let enabled = [];
  panel._context = { globalState: { get: () => enabled } };
  panel._loginTerminals = new Map();
  panel._panel = { webview: { postMessage: m => replies.push(m) } };
  const { GEMINI_BASE_URL } = require('../out/aiCli/officialEndpoints');
  ConfigPageViewProvider.gatewayManager = { getProviders: () => [
    { id: 'good', baseUrl: GEMINI_BASE_URL, apiKey: 'one-session-key' },
    { id: 'other', baseUrl: 'https://example.org/v1', apiKey: 'wrong-provider' },
  ] };
  await panel._antigravity('login');
  assert.deepEqual(replies, []);
  enabled = ['antigravity'];
  await panel._antigravity('gemini', 'good');
  assert.equal(replies.at(-1).status, 'untrusted');
  workspace.isTrusted = true;
  await panel._antigravity('gemini', 'other');
  await panel._antigravity('gemini', 'missing');
  await panel._antigravity('unknown');
  assert.equal(terminals.length, 0);
  await panel._antigravity('login');
  await panel._antigravity('login');
  await panel._antigravity('gemini', 'good');
  assert.equal(terminals.length, 2);
  assert.deepEqual([...terminals[0].shellArgs], ['login', '--no-browser']);
  assert.equal(terminals[0].env, undefined);
  assert.deepEqual([...terminals[1].shellArgs], ['--settings', '{"modelProvider":"gemini"}']);
  assert.equal(terminals[1].env.GEMINI_API_KEY, 'one-session-key');
  assert.doesNotMatch(JSON.stringify(replies), /one-session-key|wrong-provider/);
});

test('saved API keys stay in the extension and cannot be reused after changing provider, URL or key', () => {
  const { AiCliGatewayManager } = load('services/aiCliGatewayManager', {
    '../aiCli/providerAuth': require('../out/aiCli/providerAuth'),
    './gatewayProviderUsage': { providerUsageCacheKey: require('../out/services/gatewayIdentity').gatewayCacheKey },
  });
  const manager = Object.create(AiCliGatewayManager.prototype);
  manager.providerUsageCacheSecret = Buffer.alloc(32);
  const p = { id: 'one', baseUrl: 'https://example.org/v1', apiKey: 'fixture-secret', authMode: 'api' };
  manager.providersCache = [p, { ...p, id: 'two' }];
  const views = manager.getProviderViews();
  assert.doesNotMatch(JSON.stringify(views), /fixture-secret/);
  assert.equal(views[0].apiKey, '');
  const key = views[0].keyRef;
  assert.equal(manager.resolveProviderKey(p.id, p.baseUrl, key), p.apiKey);
  assert.equal(manager.resolveProviderKey('two', p.baseUrl, key), undefined);
  assert.equal(manager.resolveProviderKey(p.id, 'https://other.example.org', key), undefined);
  p.apiKey = 'new-key';
  assert.equal(manager.resolveProviderKey(p.id, p.baseUrl, key), undefined);
});

test('Codex login probes only the official status command and distinguish API keys', async () => {
  for (const [text, error, expected] of [
    ['Logged in using ChatGPT', null, true], ['Logged in using an API key', null, false],
    ['Logged in using ChatGPT', Error('failed'), false],
  ]) {
    const { detectCodexOfficialLogin } = load('services/codexSettings', {
      './agentTerminal': { agentCommand: tool => tool },
      child_process: { execFile(bin, args, options, done) {
        assert.equal(bin, 'codex');
        assert.deepEqual([...args], ['login', 'status']);
        done(error, '', text);
      } },
    });
    assert.equal(await detectCodexOfficialLogin(), expected);
  }
});

test('model discovery never retries with a different credential header or follows redirects', async t => {
  const { fetchProviderModels } = require('../out/services/providerModels');
  const seen = [];
  let status;
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(req.url === '/elsewhere' ? 200 : status, { Location: '/elsewhere' });
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (status of [301, 307, 401, 403, 404, 429]) {
    seen.length = 0;
    const base = 'http://127.0.0.1:' + server.address().port;
    assert.equal((await fetchProviderModels(base, 'test-only', 'anthropic')).ok, false);
    assert.deepEqual(seen, ['/v1/models']);
  }
});

test('subscriptions cannot use custom balance endpoints, redirects or lookalike origins', () => {
  const { detectUsageTemplate } = require('../out/shared/providerUsage');
  const options = { apiKind: 'openai', authMode: 'subscription' };
  for (const url of ['http://api.openai.com', 'https://api.openai.com:8080', 'https://user@api.openai.com',
    'https://api.openai.com/proxy', 'https://api.openai.com.example.org/v1']) {
    assert.equal(detectUsageTemplate(url, { ...options, usageQuery: { mode: 'custom' } }), null);
  }
  assert.equal(detectUsageTemplate('https://api.openai.com/v1', options), 'codex_subscription');
});

test('backup order is independent per client, API-only, and stored without secrets', async () => {
  const state = new Map([['aiCliGateway.routeClaude', true], ['aiCliGateway.routeCodex', true]]);
  const { AiCliGatewayManager } = load('services/aiCliGatewayManager', {
    '../aiCli/providerAuth': require('../out/aiCli/providerAuth'),
  });
  const manager = Object.create(AiCliGatewayManager.prototype);
  manager.context = { globalState: { get: (k, d) => state.get(k) ?? d, update: async (k, v) => state.set(k, v) } };
  manager.initialize = async () => {};
  manager.gateway = { getStatus: () => ({ running: false }) };
  manager.providerToGatewayUpstream = p => p;
  const api = { apiKind: 'openai', authMode: 'api', baseUrl: 'https://example.invalid', model: 'lab', apiKey: 'test-only' };
  manager.providersCache = [
    { ...api, id: 'primary', activeClaude: true, activeCodex: true },
    { ...api, id: 'a' }, { ...api, id: 'b' },
    { ...api, id: 'subscription', authMode: 'subscription', baseUrl: 'https://api.openai.com', apiKey: '' },
    { ...api, id: 'empty', apiKey: '' }, { ...api, id: 'unconfigured', model: '' },
  ];
  const ids = role => Array.from(manager.gatewayRoutes()[role], p => p.id);
  await manager.setBackupOrder('codex', ['b', 'a']);
  await manager.setBackupOrder('claude', ['a', 'b']);
  await manager.setFailoverEnabled('codex', true);
  assert.deepEqual(ids('codex'), ['primary', 'b', 'a']);
  assert.deepEqual(ids('claude'), ['primary']);
  await manager.setFailoverEnabled('claude', true);
  assert.deepEqual(ids('claude'), ['primary', 'a', 'b']);
  for (const order of [['a', 'a'], ['empty'], ['subscription'], ['primary'], ['unconfigured']]) {
    await assert.rejects(manager.setBackupOrder('codex', order), /invalid_backup_order/);
  }
  assert.equal(JSON.stringify(state.get('aiCliGateway.providers')).includes(api.apiKey), false);
  await manager.setBackupOrder('codex', []);
  await manager.setBackupOrder('codex', ['a']);
  assert.deepEqual(ids('codex'), ['primary']);
  assert.deepEqual(ids('claude'), ['primary', 'a', 'b']);
});

test('Web import intersects key access with capabilities and keeps model-specific limits together', () => {
  const { AgentsocietyWebConfigService } = load('services/agentsocietyWebConfig', {
    './webConfigGatewayImport': require('../out/services/webConfigGatewayImport'),
    '../shared/configDefaults': require('../out/shared/configDefaults'),
  });
  const service = Object.create(AgentsocietyWebConfigService.prototype);
  const data = [
    { name: 'vector', mode: 'embedding', interface: 'openai_compatible' },
    { name: 'private', mode: 'chat', interface: 'claude_code' },
    { name: 'down', mode: 'chat', available: false },
    { name: 'text', mode: 'chat', interface: 'claude_code' },
    { name: 'image', mode: 'chat', interface: 'openai_compatible', capabilities: { chat: true, vision: true } },
  ];
  const build = (models, defaults = {}) => service.buildImportedConfig(
    { litellm_api_base: 'https://example.test', litellm_api_key: 'key' }, { models }, { data, defaults });
  const visible = ['text', 'image', 'down', 'vector'];
  for (const models of [[], ['vector'], ['down']]) assert.throws(() => build(models));
  const limited = build(visible, { simulation: 'private', codex: 'private', codexContextWindow: 1048576,
    claudeCodeOpus: 'down', easyPaperVlm: 'text', embedding: 'private', embeddingDims: 512 });
  assert.deepEqual([...limited.modelOptions.openaiCompatible], ['text', 'image']);
  assert.equal(limited.config.llmModel, 'text');
  assert.equal(limited.gatewayProvider.opusModel, 'text');
  assert.equal(limited.gatewayProvider.codexModel, 'text');
  assert.equal(limited.gatewayProvider.codexEnable1m, false);
  assert.equal(limited.gatewayProvider.codexContextWindow, undefined);
  assert.equal(limited.easyPaperConfig.vlmEnabled, false);
  assert.equal(limited.config.embeddingModel, undefined);
  assert.equal(limited.substituted, true);
  const full = build(visible, { simulation: 'text', claudeCode: 'text', codex: 'text', codexContextWindow: 131072,
    embedding: 'vector', embeddingDims: 768, easyPaperVlm: 'image', easyPaperLlm: 'image' });
  assert.equal(full.config.embeddingDims, 768);
  assert.equal(full.gatewayProvider.codexContextWindow, 131072);
  assert.equal(full.easyPaperConfig.llmModelName, 'image');
  assert.equal(full.easyPaperConfig.vlmEnabled, true);
  assert.equal(full.substituted, false);
});

test('Web sign-in accepts loopback issuers and checks both device links against the issuer', async () => {
  const stopped = new Error('test stopped before polling');
  for (const issuer of ['https://login.fiblab.net', 'http://localhost:18799', 'http://127.0.0.1:18799', 'http://[::1]:18799']) {
    let verificationUri = issuer + '/device';
    let verificationUriComplete = verificationUri + '?user_code=TEST-CODE';
    const { AgentsocietyWebConfigService } = load('services/agentsocietyWebConfig', {
      vscode: { workspace: { getConfiguration: () => ({ get: key => key === 'casdoorIssuer' ? issuer + '/' : undefined }) } },
      './httpClient': { requestJson: async (url, options) => {
        assert.equal(url, issuer + '/.well-known/openid-configuration');
        assert.equal(options.redirect, 'error');
        return { ok: true, data: { token_endpoint: issuer + '/token' } };
      } },
    });
    const service = new AgentsocietyWebConfigService({});
    service.readCache = async () => null;
    service.postForm = async url => {
      assert.equal(url, issuer + '/api/login/oauth/device/code');
      return { user_code: 'TEST-CODE', verification_uri: verificationUri, verification_uri_complete: verificationUriComplete };
    };
    await assert.rejects(service.importConfig({
      onDeviceAuthStarted(info) {
        assert.equal(info.verificationUri, verificationUri);
        assert.equal(info.verificationUriComplete, verificationUriComplete);
        throw stopped;
      },
    }), error => error === stopped);

    verificationUriComplete = 'https://other.example/device?user_code=TEST-CODE';
    const neverOpen = { onDeviceAuthStarted: () => assert.fail('Unsafe authorization link published') };
    await assert.rejects(service.importConfig(neverOpen), /地址必须与 Casdoor 服务地址匹配/);
    verificationUriComplete = undefined;
    verificationUri = issuer.replace('://', '://user:secret@') + '/device';
    await assert.rejects(service.importConfig(neverOpen), /不能包含凭据/);
    const wrongPort = new URL(issuer);
    wrongPort.port = '1234';
    verificationUri = new URL('/device', wrongPort).href;
    await assert.rejects(service.importConfig(neverOpen), /地址必须与 Casdoor 服务地址匹配/);
  }
});

test('Web sign-in rejects unsafe issuer settings before checking credentials or networking', async () => {
  for (const issuer of ['http://login.fiblab.net', 'ftp://127.0.0.1', 'http://localhost.example:18799',
    'https://user:secret@login.fiblab.net', 'https://login.fiblab.net/?a=b', 'https://login.fiblab.net/#fragment',
    'http://127.0.0.1:18799/?', 'http://[::1]:18799/#']) {
    const { AgentsocietyWebConfigService } = load('services/agentsocietyWebConfig', {
      vscode: { workspace: { getConfiguration: () => ({ get: key => key === 'casdoorIssuer' ? issuer : undefined }) } },
    });
    const service = new AgentsocietyWebConfigService({ get: () => assert.fail('Unsafe issuer reached secret storage') });
    await assert.rejects(service.importConfig(), /请使用 HTTPS 地址或本机服务|服务地址不能包含凭据/);
  }
});

test('Web sign-in rejects token discovery on another origin before sending credentials', async () => {
  const { AgentsocietyWebConfigService } = load('services/agentsocietyWebConfig', {
    vscode: { workspace: { getConfiguration: () => ({ get: () => undefined }) } },
    './httpClient': { requestJson: async () => ({ ok: true, data: { token_endpoint: 'https://other.example/token' } }) },
  });
  const service = new AgentsocietyWebConfigService({});
  service.readCache = async () => ({ refreshToken: 'private' });
  service.postForm = () => assert.fail('Token discovery reached the form POST');
  await assert.rejects(service.importConfig(), /地址必须与 Casdoor 服务地址匹配/);
});

test('Web sign-in moves a matching file only after verifying secret storage', async t => {
  const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'web-login-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, '.fiblab', 'agentsociety2-auth.json');
  fs.mkdirSync(path.dirname(file));
  const { AgentsocietyWebConfigService } = load('services/agentsocietyWebConfig', {
    os: { homedir: () => home }, vscode: { workspace: { getConfiguration: () => ({ get: () => undefined }) } },
  });
  const memory = new Map();
  const secrets = { get: async key => memory.get(key), store: async () => { throw new Error('locked'); } };
  const service = new AgentsocietyWebConfigService(secrets);
  const record = service.toCache({ access_token: 'fake', refresh_token: 'refresh' });
  fs.writeFileSync(file, JSON.stringify({ ...record, webBaseUrl: 'https://other.invalid' }));
  assert.equal(await service.readCache(), null);
  fs.writeFileSync(file, JSON.stringify(record));
  await assert.rejects(service.readCache(), /locked/);
  secrets.store = async () => {};
  await assert.rejects(service.readCache());
  assert.equal(fs.existsSync(file), true);
  secrets.store = async (key, data) => memory.set(key, data);
  assert.equal(await service.getAccessToken({}), 'fake');
  assert.equal(fs.existsSync(file), false);
  assert.equal(await service.hasLogin(), true);
  assert.equal((await service.readCache()).refreshToken, 'refresh');
});

test('selected workspace imports roll back on gateway failure and can be retried', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'web-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const vscode = { workspace: { isTrusted: true, workspaceFolders: [{ uri: { fsPath: dir } }] } };
  const files = require('../out/services/cliConfigFiles');
  const { ConfigPageViewProvider } = load('configPageViewProvider', { vscode, './services/cliConfigFiles': files,
    './services/easyPaperWorkspaceConfig': require('../out/services/easyPaperWorkspaceConfig') });
  const { EnvManager } = load('envManager', { vscode, './services/cliConfigFiles': files,
    './shared/outputChannels': { getMainOutputChannel: () => ({ appendLine() {} }) } });
  const env = path.join(dir, '.env');
  const paper = path.join(dir, 'easypaper_config.yaml');
  fs.writeFileSync(env, 'OTHER=keep\n');
  const panel = Object.create(ConfigPageViewProvider.prototype);
  const messages = [];
  panel._envManager = new EnvManager();
  panel._panel = { webview: { postMessage: m => messages.push(m) } };
  panel._context = { extensionPath: path.resolve(__dirname, '..') };
  panel._pendingImport = { workspace: dir, data: { config: { llmModel: 'new' }, modelOptions: { openaiCompatible: ['new'] },
    easyPaperConfig: { llmModelName: 'paper', llmApiKey: 'fixture-key', llmBaseUrl: 'https://test.invalid', vlmProvider: 'openai', vlmEnabled: false },
    gatewayProvider: { model: 'new' } } };
  ConfigPageViewProvider.gatewayManager = { upsertImportedGatewayProvider: async () => {
    assert.equal(fs.existsSync(paper), true);
    throw new Error('fixture-key');
  } };
  await panel._applyWebImport({ gateway: true, simulation: true, paper: true });
  assert.equal(messages.at(-1).success, false);
  assert.equal(JSON.stringify(messages).includes('fixture-key'), false);
  assert.equal(fs.readFileSync(env, 'utf8'), 'OTHER=keep\n');
  assert.equal(fs.existsSync(paper), false);
  vscode.workspace.isTrusted = false;
  await panel._applyWebImport({ simulation: true });
  assert.equal(messages.at(-1).success, false);
  vscode.workspace.isTrusted = true;
  await panel._applyWebImport({ simulation: true });
  assert.equal(messages.at(-1).success, true);
  assert.match(fs.readFileSync(env, 'utf8'), /OTHER=keep\nAGENTSOCIETY_LLM_MODEL=new/);
  assert.equal(fs.existsSync(paper), false);
});
