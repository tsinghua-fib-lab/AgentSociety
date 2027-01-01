const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const history = require('../out/services/gatewayUsageHistory');
const tracker = require('../out/services/gatewayUsageTracker');
const pricing = require('../out/services/gatewayRemotePricing');
const { getModelPrice, mergeModelPricing } = require('../out/shared/gatewayModelPricing');

const USAGE = 'aiCliGateway.usageRecords';
const load = compileFunction(
  readFileSync(require.resolve('../out/services/aiCliGatewayManager'), 'utf8'),
  ['exports', 'require']
);

function setup({ records = [], scan, fetch, fetchFiblab, beforeWrite, state = new Map([[USAGE, records]]) } = {}) {
  let emitUsage;
  const alerts = [];
  const commands = [];
  const globalState = {
    get: (key, fallback) => state.get(key) ?? fallback,
    async update(key, value) {
      await beforeWrite?.(key, value);
      state.set(key, value);
    },
  };
  // Exercise the real manager without a VS Code host, account files or network.
  const dependencies = {
    vscode: {
      window: { async showWarningMessage(message, action) { alerts.push(message); return action; } },
      commands: { executeCommand(command) { commands.push(command); } },
    },
    '../i18n': { localize: (...args) => args.join(' ') },
    '../shared/gatewayBudget': require('../out/shared/gatewayBudget'),
    '../shared/gatewayUsageSummary': require('../out/shared/gatewayUsageSummary'),
    './gatewayUsageHistory': history,
    './cliConfigFiles': require('../out/services/cliConfigFiles'),
    './gatewayUsageTracker': tracker,
    './gatewayModelPricing': require('../out/services/gatewayModelPricing'),
    './sessionUsage': { scanSessionUsage: scan },
    'node:util': require('node:util'),
    './gatewayRemotePricing': { ...pricing, fetchRemoteGatewayPricing: fetch, fetchFiblabPricing: fetchFiblab },
    './aiCliGateway': { AiCliGateway: class { getStatus() { return { running: false }; } onLog() {} onUsage(listener) { emitUsage = listener; } onFailover() {} } },
    './gatewayProviderUsage': { ProviderUsageCache: class {} },
    '../aiCli/agentTools': require('../out/aiCli/agentTools'),
    '../aiCli/providerSetup': { needsTranslation: () => false },
    '../aiCli/providerAuth': require('../out/aiCli/providerAuth'),
    '../shared/outputChannels': { getSharedOutputChannel: () => ({}), appendSharedOutputLine() {} },
    crypto: require('node:crypto'), 'p-limit': require('p-limit'),
  };
  const exports = {};
  load(exports, name => dependencies[name] ?? {});
  const manager = new exports.AiCliGatewayManager({ globalState, globalStorageUri: { fsPath: '/test' }, secrets: { get: async () => undefined } });
  manager.initialize = async () => {};
  return { manager, state, alerts, commands, emitUsage };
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
  const refreshes = [manager.syncSessionUsage(), manager.syncSessionUsage()];
  await started.promise;
  manager.getSessionUsage().push(record('proxy', 'proxy'));
  await manager.persistUsage();
  release.resolve();
  assert.deepEqual(await Promise.all(refreshes), [1, 1]);
  assert.deepEqual(history.readHistory(state.get(USAGE) ?? []).records, [record('proxy', 'proxy'), record('session')]);
  assert.equal(scans, 1);
});

test('clearing before the first scan excludes old sessions across writes and restarts', async () => {
  const { manager, state } = setup();
  await manager.clearPersistedUsage();
  const clearedAt = state.get(USAGE)?.clearedAt ?? Date.now();
  manager.getSessionUsage().push(record('proxy', 'proxy'));
  await manager.persistUsage();
  const scan = async () => ({
    records: [-1, 0, 1].map(delta => ({
      ...record(String(delta)), ts: new Date(clearedAt + delta).toISOString(),
    })),
    cursor: { file: 42 },
  });
  const next = setup({ state, scan }).manager;
  assert.equal(await next.syncSessionUsage(), 1);
  assert.deepEqual((await next.getPersistedUsage()).map(r => r.requestId), ['proxy', '1']);
  assert.deepEqual(state.get(USAGE)?.cursor, { file: 42 });
});

test('clearing while scanning skips old sessions, advances the cursor and keeps new writes', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { manager, state } = setup({ records: [record('old')], scan: async cursor => {
    started.resolve();
    await release.promise;
    return { records: cursor.file ? [] : [record('before-clear')], cursor: { file: 12 } };
  } });
  const refresh = manager.syncSessionUsage();
  await started.promise;
  await manager.clearPersistedUsage();
  manager.getSessionUsage().push(record('new', 'proxy'));
  await manager.persistUsage();
  release.resolve();
  assert.equal(await refresh, 0);
  assert.equal(await manager.syncSessionUsage(), 0);
  assert.deepEqual(history.readHistory(state.get(USAGE) ?? []).records, [record('new', 'proxy')]);
  assert.deepEqual(state.get(USAGE)?.cursor, { file: 12 });
});

test('merge replaces only the first matching session and preserves proxy identities and order', async () => {
  const proxy = record('id', 'proxy');
  const duplicate = record('id', 'session', 'second');
  const updated = record('id', 'session', 'updated');
  const { manager, state } = setup({
    records: [null, proxy, record('id'), duplicate, record('ignore', 'session', 'models-list')],
    scan: async () => ({ records: [updated, record('next')], cursor: {} }),
  });
  await manager.syncSessionUsage();
  assert.deepEqual(history.readHistory(state.get(USAGE) ?? []).records, [proxy, updated, duplicate, record('next')]);
});

test('a failed write cannot restore pre-clear usage into the next batch', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { manager, state } = setup({ beforeWrite: async (key, value) => {
    if (key === USAGE && value?.records[0]?.requestId === 'old') {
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
  assert.deepEqual(history.readHistory(state.get(USAGE) ?? []).records, [record('new')]);
  assert.deepEqual(manager.getSessionUsage(), []);
});

test('failed clear keeps pending records in order and later writes remain usable', async () => {
  const { manager, state } = setup({ beforeWrite: async (key, value) => {
    if (key === USAGE && value?.clearedAt !== undefined) throw Error('clear failed');
  } });
  manager.getSessionUsage().push(record('old'));
  const clear = manager.clearPersistedUsage();
  manager.getSessionUsage().push(record('new'));
  const write = manager.persistUsage();
  await assert.rejects(clear, /clear failed/);
  await write;
  assert.deepEqual(history.readHistory(state.get(USAGE) ?? []).records, [record('old'), record('new')]);
});

test('failed session write keeps the cursor retryable and releases the refresh', async () => {
  let fail = true;
  const { manager, state } = setup({
    scan: async () => ({ records: [record('retry')], cursor: { file: 99 } }),
    beforeWrite: async key => {
      if (key === USAGE && fail) throw Error('write failed');
    },
  });
  await assert.rejects(manager.syncSessionUsage(), /write failed/);
  assert.equal(state.get(USAGE)?.cursor, undefined);
  fail = false;
  await manager.syncSessionUsage();
  assert.deepEqual(history.readHistory(state.get(USAGE) ?? []).records, [record('retry')]);
  assert.deepEqual(state.get(USAGE)?.cursor, { file: 99 });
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
      if (key === USAGE && fail && state.get(USAGE)?.clearedAt) throw Error('cursor unavailable');
    },
  });
  const refresh = manager.syncSessionUsage();
  await started.promise;
  await manager.clearPersistedUsage();
  release.resolve();
  await assert.rejects(refresh, /cursor unavailable/);
  fail = false;
  await manager.syncSessionUsage();
  assert.deepEqual(history.readHistory(state.get(USAGE) ?? []).records, []);
  assert.deepEqual(state.get(USAGE)?.cursor, { file: 8 });
});

test('merge retains the newest 10,000 entries and replaces repeated incoming session IDs', async () => {
  const records = Array.from({ length: 10_000 }, (_, i) => record(String(i)));
  const updated = record('new', 'session', 'final');
  const { manager, state } = setup({
    records,
    scan: async () => ({ records: [record('new'), updated], cursor: {} }),
  });
  await manager.syncSessionUsage();
  const stored = history.readHistory(state.get(USAGE) ?? []).records;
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
  assert.deepEqual(pricing.selectObservedRemotePricing({ 'vendor/private': a }, ['private']), {});
  assert.equal(getModelPrice('private', { 'vendor/private': a }), null);
  assert.equal(getModelPrice('private', { 'private-20261201': a }), null);
  const flash = 'deepseek-v4.1-flash-1017';
  const rates = { ['reseller/' + flash]: a, ['deepseek/' + flash]: b };
  assert.deepEqual(pricing.selectObservedRemotePricing(rates,
    [flash, 'reseller/' + flash, 'other/' + flash, flash + ':free']),
  { [flash]: b, ['reseller/' + flash]: a });
  assert.deepEqual(pricing.selectObservedRemotePricing({ ...rates, [flash]: a }, [flash]), { [flash]: a });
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
    return { pricing: { example: rate, code: rate, fable: rate }, sources: ['a', 'b'] };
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

test('partial pricing retries after 15 minutes without clearing manual rates', async t => {
  let now = 1_900_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const manual = { private: { inputPerMillion: 0, outputPerMillion: 1.2 } };
  const remote = { example: { inputPerMillion: 2, outputPerMillion: 3 } };
  const { manager } = setup({ records: [record('s')], fetch: async () =>
    ++calls === 1 ? { pricing: {}, sources: ['a'] } : { pricing: remote, sources: ['a', 'b'] } });
  await manager.saveCustomPricing(manual);
  assert.deepEqual(await manager.refreshObservedRemotePricing(), {});
  now += 15 * 60_000 - 1;
  await manager.refreshObservedRemotePricing();
  assert.equal(calls, 1);
  now++;
  assert.deepEqual(await manager.refreshObservedRemotePricing(), remote);
  assert.deepEqual(manager.getCustomPricing(), manual);
  assert.equal(calls, 2);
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

function charge(id, amount, ts = new Date().toISOString()) {
  return { ...record(id, 'proxy'), reportedCostUsd: amount, ts };
}

test('budget alerts survive restart, notify once per threshold and open the usage panel', async () => {
  const budget = { period: 'day', limitUsd: 10 };
  const { manager, state, alerts, commands } = setup({ records: [charge('initial', 7.99)] });
  await manager.saveBudget(budget);
  assert.equal(alerts.length, 0);
  manager.getSessionUsage().push(charge('near', 0.01));
  await Promise.all([manager.persistUsage(), manager.persistUsage(), manager.saveBudget(budget)]);
  assert.deepEqual(alerts, ['aiCliGateway.budgetNear aiCliGateway.budgetDay $8.00 $10.00']);
  assert.deepEqual(commands, ['aiSocialScientist.showGatewayUsage']);
  const next = setup({ state });
  for (const [i, cost] of [1, 1, 1].entries()) {
    next.manager.getSessionUsage().push({ ...charge(String(i), cost), app: 'codex' });
    await next.manager.persistUsage();
  }
  assert.deepEqual(next.alerts, ['aiCliGateway.budgetReached aiCliGateway.budgetDay $10.00 $10.00']);
  assert.equal(next.manager.getBudgetStatus().spent, 11);
  await next.manager.clearPersistedUsage();
  assert.equal(next.manager.getBudgetStatus().spent, 0);
  next.manager.getSessionUsage().push(charge('jump', 12));
  await next.manager.persistUsage();
  assert.equal(next.alerts.length, 2);
  assert.match(next.alerts[1], /budgetReached/);
  await next.manager.saveBudget(null);
  assert.equal(next.manager.getBudgetStatus(), null);
  next.manager.getSessionUsage().push(charge('off', 20));
  await next.manager.persistUsage();
  assert.equal(next.alerts.length, 2);
});

test('unknown costs, updated prices and synced sessions use the same deduplicated totals', async () => {
  const proxy = charge('proxy', 4);
  const session = { ...proxy, source: 'session' };
  const { manager, alerts } = setup({
    records: [proxy, { ...charge('probe', 100), model: 'models-list' },
      { ...charge('unpriced', undefined), inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }],
    scan: async () => ({ records: [session, { ...charge('other', 2), source: 'session' }], cursor: {} }),
  });
  await manager.saveBudget({ period: 'month', limitUsd: 10 });
  assert.equal(manager.getBudgetStatus().missing, 1);
  await manager.saveCustomPricing({ example: { inputPerMillion: 4, outputPerMillion: 0 } });
  assert.equal(manager.getBudgetStatus().missing, 0);
  await manager.syncSessionUsage();
  assert.equal(manager.getBudgetStatus().spent, 10);
  assert.deepEqual(alerts.map(a => a.split(' ')[0]), ['aiCliGateway.budgetNear', 'aiCliGateway.budgetReached']);
});

test('budget notification write failure never duplicates charges and invalid settings are rejected', async () => {
  let fail = true;
  const { manager, alerts, state } = setup({ beforeWrite(key, value) {
    if (key === 'aiCliGateway.usageBudget' && value?.notified && fail) { fail = false; throw Error('busy'); }
  } });
  for (const value of [undefined, {}, { period: 'year', limitUsd: 1 },
    ...[0, -1, 0.001, '1', NaN, Infinity].map(limitUsd => ({ period: 'day', limitUsd }))]) {
    await assert.rejects(manager.saveBudget(value));
  }
  await manager.saveBudget({ period: 'day', limitUsd: 1 });
  for (const id of ['a', 'b']) {
    manager.getSessionUsage().push(charge(id, 1));
    await manager.persistUsage();
  }
  assert.equal(alerts.length, 1);
  assert.equal(history.readHistory(state.get(USAGE) ?? []).records.length, 2);
  assert.equal(manager.getSessionUsage().length, 0);
});

test('local calendar boundaries reset the budget and notification level without a rolling window', async t => {
  const start = new Date(2026, 0, 31, 23, 59);
  t.mock.timers.enable({ apis: ['Date'], now: start.getTime() });
  const { manager, alerts } = setup({ records: [charge('last', 10)] });
  await manager.saveBudget({ period: 'month', limitUsd: 10 });
  t.mock.timers.tick(60_000);
  assert.equal(manager.getBudgetStatus().spent, 0);
  manager.getSessionUsage().push(charge('first', 8));
  await manager.persistUsage();
  assert.equal(alerts.length, 2);
  assert.match(alerts[1], /budgetNear/);
  t.mock.timers.tick(86400_000);
  assert.equal(manager.getBudgetStatus().spent, 8);
  await manager.saveBudget({ period: 'day', limitUsd: 10 });
  assert.equal(manager.getBudgetStatus().spent, 0);
});

test('small decimal budgets trigger at exactly 80% even with a full local history', async () => {
  const rows = Array.from({ length: 10000 }, (_, i) => charge(String(i), i === 0 ? 0.056 : 0));
  const { manager, alerts } = setup({ records: rows });
  await manager.saveBudget({ limitUsd: 0.07, period: 'day' });
  assert.equal(manager.getBudgetStatus().historyFull, true);
  assert.equal(manager.getBudgetStatus().level, 80);
  assert.equal(alerts.length, 1);
});

test('live gateway batches notify with the webview closed and skip intermediate thresholds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { manager, alerts, emitUsage } = setup();
  await manager.saveBudget({ period: 'day', limitUsd: 10 });
  for (let i = 0; i < 100; i++) { emitUsage(charge(String(i), 0.1)); }
  t.mock.timers.tick(300);
  assert.equal((await manager.getPersistedUsage()).length, 100);
  assert.deepEqual(alerts, ['aiCliGateway.budgetReached aiCliGateway.budgetDay $10.00 $10.00']);
});

test('a transient storage failure retries the final charge without another gateway request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const { manager, emitUsage, alerts } = setup({ beforeWrite(key) {
    if (key === USAGE && !attempts++) throw Error('temporary');
  } });
  await manager.saveBudget({ period: 'day', limitUsd: 10 });
  emitUsage(charge('last', 11));
  t.mock.timers.tick(300);
  assert.equal((await manager.getPersistedUsage()).length, 0);
  t.mock.timers.tick(1000);
  assert.equal((await manager.getPersistedUsage()).length, 1);
  assert.equal(alerts.length, 1);
  assert.equal(attempts, 2);
});

test('a session fills missing token counts without erasing an authoritative gateway charge', async () => {
  for (const amount of [0, 9]) {
    const proxy = { ...charge('', amount), inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
    const session = { ...record('session'), ts: proxy.ts, inputTokens: 12, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0 };
    const { manager } = setup({ records: [proxy, session] });
    await manager.saveBudget({ period: 'day', limitUsd: 10 });
    assert.equal(manager.getBudgetStatus().spent, amount);
    assert.equal(manager.getBudgetStatus().missing, 0);
    assert.equal(session.reportedCostUsd, undefined);
  }
});

test('active budget survives detail eviction, restart, re-pricing and clearing', async () => {
  const { manager, state, alerts } = setup();
  await manager.saveBudget({ period: 'month', limitUsd: 101 });
  const ts = new Date().toISOString();
  const rows = Array.from({ length: 10100 }, (_, i) => ({ ...charge(String(i), 0.01, ts), app: 'codex' }));
  manager.getSessionUsage().push(...rows);
  await manager.persistUsage();
  assert.equal((await manager.getPersistedUsage()).length, 10000);
  assert.equal(manager.getBudgetStatus().spent, 101);
  assert.equal(manager.getBudgetStatus().historyFull, false);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /budgetReached/);
  const next = setup({ state: new Map(JSON.parse(JSON.stringify([...state]))) }).manager;
  await next.saveBudget({ period: 'day', limitUsd: 102 });
  assert.equal(next.getBudgetStatus().spent, 101);
  await next.clearPersistedUsage();
  assert.equal(next.getBudgetStatus().spent, 0);
});

test('delayed session sync and price edits still match archived usage', async () => {
  const ts = new Date().toISOString();
  const proxy = { ...charge('proxy', 4, ts), inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
  const tokens = { ...proxy, inputTokens: 1000000, reportedCostUsd: undefined };
  const session = { ...tokens, source: 'session', requestId: 'session' };
  const { manager } = setup({ scan: async () => ({ records: [session], cursor: {} }) });
  manager.getSessionUsage().push(proxy, { ...tokens, app: 'codex', requestId: 'priced' },
    ...Array.from({length: 10000}, (_, i) => ({ ...charge(String(i), 0, ts), app: 'codex' })));
  await manager.persistUsage();
  await manager.saveBudget({ period: 'day', limitUsd: 12 });
  assert.equal(manager.getBudgetStatus().missing, 1);
  await manager.syncSessionUsage();
  await manager.saveCustomPricing({ example: { inputPerMillion: 3, outputPerMillion: 0 } });
  assert.equal(manager.getBudgetStatus().spent, 7);
  assert.equal(manager.getBudgetStatus().missing, 0);
  await manager.saveCustomPricing({ example: { inputPerMillion: 4, outputPerMillion: 0 } });
  assert.equal(manager.getBudgetStatus().spent, 8);
});

test('archived session corrections replace the original and expire at month rollover', async t => {
  const date = new Date(2026, 0, 31, 12);
  t.mock.timers.enable({ apis: ['Date'], now: date.getTime() });
  const session = { ...charge('s', 2), source: 'session' };
  const { manager } = setup({ scan: async () => ({ records: [{ ...session, reportedCostUsd: 3 }], cursor: {} }) });
  manager.getSessionUsage().push(session, ...Array.from({length: 10000}, (_, i) => ({ ...charge(String(i), 0), app: 'codex' })));
  await manager.persistUsage();
  await manager.saveBudget({ period: 'month', limitUsd: 5 });
  assert.equal(manager.getBudgetStatus().spent, 2);
  await manager.syncSessionUsage();
  assert.equal(manager.getBudgetStatus().spent, 3);
  t.mock.timers.tick(86400000);
  manager.getSessionUsage().push(charge('today', 1));
  await manager.persistUsage();
  assert.equal(manager.getBudgetStatus().spent, 1);
});

test('a failed second client restores initial files, removes new ones and keeps external edits', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { writeCliConfig } = require('../out/services/cliConfigFiles');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cli-save-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = path.join(root, 'settings.json');
  const catalog = path.join(root, 'catalog.json');
  const config = path.join(root, 'config.toml');
  fs.writeFileSync(settings, '{"existing":true}\r\n');
  const { manager } = setup();
  let inventory = [{ id: 'active', apiKey: 'before', activeClaude: true, activeCodex: true }];
  manager.getProviders = () => structuredClone(inventory);
  manager.saveProviders = async next => { inventory = next; };
  manager.normalizeProvider = p => p;
  manager.applyActiveClaudeProvider = async () => {
    writeCliConfig(settings, 'first');
    writeCliConfig(settings, 'second');
  };
  manager.applyActiveCodexProvider = async () => {
    writeCliConfig(catalog, '{}');
    writeCliConfig(config, 'pending');
    fs.writeFileSync(config, 'external');
    throw new Error('second write failed');
  };
  await assert.rejects(manager.updateProvider('active', { apiKey: 'after' }), /second write failed/);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{"existing":true}\r\n');
  assert.equal(fs.existsSync(catalog), false);
  assert.equal(fs.readFileSync(config, 'utf8'), 'external');
  assert.equal(inventory[0].apiKey, 'before');
});

test('a failed provider change restores the direct Codex backup and gateway routing', async () => {
  const { manager, state } = setup();
  const secret = 'aiCliGateway.codexLiveBackup.secret';
  const route = 'aiCliGateway.routeCodex';
  const storage = new Map();
  manager.context.secrets = {
    async get(key) { return storage.get(key); },
    async store(key, value) { storage.set(key, value); },
    async delete(key) { storage.delete(key); },
  };
  let inventory = [{ id: 'active', apiKey: 'before', apiKind: 'openai', baseUrl: 'https://example.invalid', model: 'lab', activeCodex: true }];
  manager.getProviders = () => structuredClone(inventory);
  manager.saveProviders = async next => { inventory = next; };
  manager.normalizeProvider = p => p;
  let runtime;
  manager.gateway.getStatus = () => ({ running: true });
  manager.gateway.configureRoutes = ({ codex }) => { runtime = codex[0]; };
  manager.getOpenAiProviderForGateway = () => inventory[0];
  manager.providerToGatewayUpstream = provider => provider;
  manager.applyActiveCodexProvider = async () => {
    runtime = null;
    await manager.storeCodexLiveBackup('new');
    state.set(route, false);
    throw Error('write failed');
  };
  for (const original of [undefined, 'old']) {
    if (original) await manager.storeCodexLiveBackup(original);
    state.set(route, true);
    await assert.rejects(manager.updateProvider('active', { apiKey: 'after' }), /write failed/);
    assert.equal(inventory[0].apiKey, 'before');
    assert.equal(storage.get(secret), original);
    assert.equal(manager.codexLiveBackupCache, original);
    assert.equal(state.get(route), true);
    assert.deepEqual(runtime, inventory[0]);
  }
});

test('manual pricing persists offline across restart, failed writes and reset', async () => {
  const custom = { 'local/model': { inputPerMillion: 1.25, outputPerMillion: 0 } };
  const { manager, state } = setup();
  await manager.saveCustomPricing(custom);
  const restarted = setup({ state, beforeWrite: async () => { throw Error('storage unavailable'); } }).manager;
  assert.deepEqual(restarted.getCustomPricing(), custom);
  await assert.rejects(restarted.saveCustomPricing({}), /storage unavailable/);
  assert.deepEqual(restarted.getCustomPricing(), custom);
  await manager.saveCustomPricing({});
  assert.deepEqual(setup({ state }).manager.getCustomPricing(), {});
});

test('Fiblab refreshes independently of public prices, coalesces requests and preserves the last good rates', async t => {
  let now = 1_900_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0, publicCalls = 0;
  const usd = { example: { inputPerMillion: 1, outputPerMillion: 2 } };
  const cny = { example: { inputPerMillion: 4, outputPerMillion: 5 } };
  const { manager } = setup({ records: [record('s')],
    fetch: async () => { publicCalls++; return { pricing: usd, sources: ['a', 'b'] }; },
    fetchFiblab: async () => {
      calls++;
      if (calls === 2) { throw new Error('offline'); }
      return cny;
    },
  });
  manager.providersCache = [{ baseUrl: 'https://llmapi.fiblab.net.example.org' }];
  assert.deepEqual(await manager.refreshObservedRemotePricing(), usd);
  assert.equal(calls, 0);
  manager.providersCache = [{ baseUrl: 'https://llmapi.fiblab.net/v1' }];
  await Promise.all([manager.refreshObservedRemotePricing(), manager.refreshObservedRemotePricing()]);
  assert.equal(manager.getFiblabPricing(), cny);
  assert.equal(calls, 1);
  assert.equal(publicCalls, 1);
  await manager.refreshObservedRemotePricing();
  assert.equal(calls, 1);
  now += 86_400_001;
  await manager.refreshObservedRemotePricing();
  await manager.refreshObservedRemotePricing();
  assert.equal(calls, 2);
  assert.equal(manager.getFiblabPricing(), cny);
  now += 60_001;
  await manager.refreshObservedRemotePricing();
  assert.equal(calls, 3);
  assert.equal(publicCalls, 2);
});
