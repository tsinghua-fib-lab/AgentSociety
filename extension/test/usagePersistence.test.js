const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const tracker = require('../out/services/gatewayUsageTracker');
const pricing = require('../out/services/gatewayRemotePricing');
const { getModelPrice, mergeModelPricing } = require('../out/shared/gatewayModelPricing');

const USAGE = 'aiCliGateway.usageRecords';
const CURSOR = 'aiCliGateway.claudeSessionUsageCursor';
const load = compileFunction(
  readFileSync(require.resolve('../out/services/aiCliGatewayManager'), 'utf8'),
  ['exports', 'require']
);

function setup({ records = [], scan, fetch, beforeWrite } = {}) {
  const state = new Map([[USAGE, records]]);
  const globalState = {
    get: (key, fallback) => state.get(key) ?? fallback,
    async update(key, value) {
      await beforeWrite?.(key, value);
      state.set(key, value);
    },
  };
  // Exercise the real manager without a VS Code host, account files or network.
  const dependencies = {
    './gatewayUsageTracker': tracker,
    './gatewayModelPricing': require('../out/services/gatewayModelPricing'),
    './claudeSessionUsage': { scanClaudeSessionUsage: scan },
    './gatewayRemotePricing': { ...pricing, fetchRemoteGatewayPricing: fetch },
    './aiCliGateway': { AiCliGateway: class { onLog() {} onUsage() {} onFailover() {} } },
    './gatewayProviderUsage': { ProviderUsageCache: class {} },
    './codexSettings': { getCodexOfficialLoginSnapshot: () => ({}) },
    '../shared/outputChannels': { getSharedOutputChannel: () => ({}), appendSharedOutputLine() {} },
    crypto: require('node:crypto'),
  };
  const exports = {};
  load(exports, name => dependencies[name] ?? {});
  const manager = new exports.AiCliGatewayManager({ globalState, secrets: { get: async () => undefined } });
  manager.initialize = async () => {};
  return { manager, state };
}

function record(requestId, source = 'session', model = 'example') {
  return { app: 'claude', requestId, source, model };
}

test('concurrent refreshes share one scan and preserve intervening proxy writes', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let scans = 0;
  const { manager, state } = setup({ scan: async () => {
    scans++;
    started.resolve();
    await release.promise;
    return { records: [record('session')], cursor: { file: 8 } };
  } });
  const refreshes = [manager.syncClaudeSessionUsage(), manager.syncClaudeSessionUsage()];
  await started.promise;
  manager.getSessionUsage().push(record('proxy', 'proxy'));
  await manager.persistUsage();
  release.resolve();
  assert.deepEqual(await Promise.all(refreshes), [1, 1]);
  assert.deepEqual(state.get(USAGE), [record('proxy', 'proxy'), record('session')]);
  assert.equal(scans, 1);
});

test('clearing while scanning skips old sessions, advances the cursor and keeps new writes', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { manager, state } = setup({ records: [record('old')], scan: async cursor => {
    started.resolve();
    await release.promise;
    return { records: cursor.file ? [] : [record('before-clear')], cursor: { file: 12 } };
  } });
  const refresh = manager.syncClaudeSessionUsage();
  await started.promise;
  await manager.clearPersistedUsage();
  manager.getSessionUsage().push(record('new', 'proxy'));
  await manager.persistUsage();
  release.resolve();
  assert.equal(await refresh, 0);
  assert.equal(await manager.syncClaudeSessionUsage(), 0);
  assert.deepEqual(state.get(USAGE), [record('new', 'proxy')]);
  assert.deepEqual(state.get(CURSOR), { file: 12 });
});

test('merge replaces only the first matching session and preserves proxy identities and order', async () => {
  const proxy = record('id', 'proxy');
  const duplicate = record('id', 'session', 'second');
  const updated = record('id', 'session', 'updated');
  const { manager, state } = setup({
    records: [null, proxy, record('id'), duplicate, record('ignore', 'session', 'models-list')],
    scan: async () => ({ records: [updated, record('next')], cursor: {} }),
  });
  await manager.syncClaudeSessionUsage();
  assert.deepEqual(state.get(USAGE), [proxy, updated, duplicate, record('next')]);
});

test('a failed write cannot restore pre-clear usage into the next batch', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { manager, state } = setup({ beforeWrite: async (key, value) => {
    if (key === USAGE && value[0]?.requestId === 'old') {
      started.resolve();
      await release.promise;
      throw Error('write failed');
    }
  } });
  manager.getSessionUsage().push(record('old'));
  const write = manager.persistUsage();
  await started.promise;
  const clear = manager.clearPersistedUsage();
  manager.getSessionUsage().push(record('new'));
  const next = manager.persistUsage();
  release.resolve();
  await Promise.all([write, clear, next]);
  await manager.persistUsage();
  assert.deepEqual(state.get(USAGE), [record('new')]);
  assert.deepEqual(manager.getSessionUsage(), []);
});

test('failed clear keeps pending records in order and later writes remain usable', async () => {
  const { manager, state } = setup({ beforeWrite: async (key, value) => {
    if (key === USAGE && !value.length) throw Error('clear failed');
  } });
  manager.getSessionUsage().push(record('old'));
  const clear = manager.clearPersistedUsage();
  manager.getSessionUsage().push(record('new'));
  const write = manager.persistUsage();
  await assert.rejects(clear, /clear failed/);
  await write;
  assert.deepEqual(state.get(USAGE), [record('old'), record('new')]);
});

test('failed session write keeps the cursor retryable and releases the refresh', async () => {
  let fail = true;
  const { manager, state } = setup({
    scan: async () => ({ records: [record('retry')], cursor: { file: 99 } }),
    beforeWrite: async key => {
      if (key === USAGE && fail) throw Error('write failed');
    },
  });
  await assert.rejects(manager.syncClaudeSessionUsage(), /write failed/);
  assert.equal(state.has(CURSOR), false);
  fail = false;
  await manager.syncClaudeSessionUsage();
  assert.deepEqual(state.get(USAGE), [record('retry')]);
  assert.deepEqual(state.get(CURSOR), { file: 99 });
});

test('pricing shares concurrent fetches and caches an empty selection for known models', async () => {
  let calls = 0;
  const { manager } = setup({ records: [record('s')], fetch: async () => {
    calls++;
    return { pricing: { another: { inputPerMillion: 1, outputPerMillion: 2 } }, sources: ['fixture'] };
  } });
  await Promise.all(Array.from({ length: 10 }, () => manager.refreshObservedRemotePricing()));
  await manager.refreshObservedRemotePricing();
  assert.equal(calls, 1);
  manager.getSessionUsage().push(record('new', 'proxy', 'another'));
  assert.deepEqual(await manager.refreshObservedRemotePricing(), { another: { inputPerMillion: 1, outputPerMillion: 2 } });
  assert.equal(calls, 1);
});

test('pricing backs off after both sources fail, allows force and retries after expiry', async t => {
  let now = 1_900_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const { manager } = setup({ records: [record('s')], fetch: async () => {
    calls++;
    if (calls === 1) return { pricing: {}, sources: [] };
    if (calls === 2) throw Error('offline');
    return { pricing: { example: { inputPerMillion: 2, outputPerMillion: 3 } }, sources: ['fixture'] };
  } });
  await manager.refreshObservedRemotePricing();
  await manager.refreshObservedRemotePricing();
  assert.equal(calls, 1);
  await manager.refreshObservedRemotePricing(true);
  assert.equal(calls, 2);
  await manager.refreshObservedRemotePricing();
  assert.equal(calls, 2);
  now += 60_001;
  assert.deepEqual(await manager.refreshObservedRemotePricing(), { example: { inputPerMillion: 2, outputPerMillion: 3 } });
  assert.equal(calls, 3);
});

test('cursor write failure after a clear does not reimport skipped records on retry', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let fail = true;
  const { manager, state } = setup({
    scan: async cursor => {
      started.resolve();
      await release.promise;
      return { records: cursor.file ? [] : [record('skipped')], cursor: { file: 8 } };
    },
    beforeWrite: async key => {
      if (key === CURSOR && fail) throw Error('cursor unavailable');
    },
  });
  const refresh = manager.syncClaudeSessionUsage();
  await started.promise;
  await manager.clearPersistedUsage();
  release.resolve();
  await assert.rejects(refresh, /cursor unavailable/);
  fail = false;
  await manager.syncClaudeSessionUsage();
  assert.deepEqual(state.get(USAGE), []);
  assert.deepEqual(state.get(CURSOR), { file: 8 });
});

test('merge retains the newest 10,000 entries and replaces repeated incoming session IDs', async () => {
  const records = Array.from({ length: 10_000 }, (_, i) => record(String(i)));
  const updated = record('new', 'session', 'final');
  const { manager, state } = setup({
    records,
    scan: async () => ({ records: [record('new'), updated], cursor: {} }),
  });
  await manager.syncClaudeSessionUsage();
  const stored = state.get(USAGE);
  assert.equal(stored.length, 10_000);
  assert.deepEqual(stored[0], records[1]);
  assert.deepEqual(stored.at(-1), updated);
});

test('pricing preserves provider paths, ambiguity, dated snapshots and explicit overrides', () => {
  const a = { inputPerMillion: 1, outputPerMillion: 2 };
  const b = { inputPerMillion: 3, outputPerMillion: 4 };
  const catalog = { 'a/model': a, 'b/model': b };
  assert.deepEqual(pricing.selectObservedRemotePricing(catalog,
    ['model', 'other/model', 'b/model', 'A/model@20261201', 'b/model:free']),
  { 'b/model': b, 'A/model@20261201': a });
  assert.equal(getModelPrice('model', catalog), null);
  assert.equal(getModelPrice('b/model', catalog), b);
  assert.equal(getModelPrice('third-party/gpt-5.5'), null);
  assert.deepEqual(getModelPrice('openai/gpt-5.5-2026-12-01'), getModelPrice('gpt-5.5'));
  const merged = mergeModelPricing({ 'b/model-20261201': b, 'c/model': b }, { 'B/model': a });
  assert.equal(getModelPrice('b/model-20261201', merged), a);
  assert.equal(getModelPrice('c/model', merged), b);
});

test('a warm nonempty catalog prices new Codex and Fable models without polling or extending TTL', async t => {
  let now = 1_900_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const rate = { inputPerMillion: 1, outputPerMillion: 2 };
  let calls = 0;
  const { manager } = setup({ records: [record('s')], fetch: async () => {
    calls++;
    return { pricing: { example: rate, code: rate, fable: rate }, sources: ['fixture'] };
  } });
  assert.deepEqual(await manager.refreshObservedRemotePricing(), { example: rate });
  now += 3600_000;
  manager.getProviders = () => [{ codexModel: 'code', fableModel: 'fable' }];
  manager.getSessionUsage().push(record('other', 'proxy', 'missing'));
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await manager.refreshObservedRemotePricing(), { example: rate, code: rate, fable: rate });
  }
  assert.equal(calls, 1);
  now += 23 * 3600_000;
  await manager.refreshObservedRemotePricing();
  assert.equal(calls, 2);
});

test('price sources retain long cache rates on agreement, reject blanks and preserve zero', async t => {
  const https = require('node:https');
  const { EventEmitter } = require('node:events');
  const openrouter = { data: ['same', 'different', 'invalid'].map(id => ({
    id, pricing: { prompt: id === 'invalid' ? ' ' : '0.000001', completion: '0.000002',
      input_cache_read: '0', input_cache_write_1h: '0.000004' },
  })) };
  const litellm = {
    same: { input_cost_per_token: 0.000001, output_cost_per_token: 0.000002 },
    different: { input_cost_per_token: 0.000003, output_cost_per_token: 0.000002 },
  };
  const agents = [];
  t.mock.method(https, 'get', (url, options, callback) => {
    agents.push(options.agent?.constructor.name);
    const res = Object.assign(new EventEmitter(), { statusCode: 200 });
    callback(res);
    res.emit('data', JSON.stringify(url.includes('openrouter') ? openrouter : litellm));
    res.emit('end');
    return new EventEmitter();
  });
  const { pricing: rates } = await pricing.fetchRemoteGatewayPricing({ url: 'http://127.0.0.1:8080' });
  assert.deepEqual(agents, ['HttpsProxyAgent', 'HttpsProxyAgent']);
  assert.equal(rates.same.cacheCreationLongPerMillion, 4);
  assert.equal(rates.same.cacheReadPerMillion, 0);
  assert.equal(rates.different.cacheCreationLongPerMillion, undefined);
  assert.equal(rates.invalid, undefined);
});

test('a complete refresh retires stale rates while partial and failed fetches preserve them', async () => {
  const rate = { inputPerMillion: 1, outputPerMillion: 2 };
  const catalog = { example: rate };
  const responses = [
    { sources: ['a', 'b'], pricing: catalog },
    { sources: [], pricing: {} },
    { sources: ['a'], pricing: { other: rate } },
    { sources: ['a', 'b'], pricing: { other: rate } },
  ];
  const { manager } = setup({ records: [record('s')], fetch: async () => responses.shift() });
  for (const expected of [catalog, catalog, catalog, {}]) {
    assert.deepEqual(await manager.refreshObservedRemotePricing(true), expected);
  }
});
