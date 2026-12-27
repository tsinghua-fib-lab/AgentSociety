const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregateUsage, selectAccountingUsageRecords } = require('../out/services/gatewayUsageTracker');
const { requestCost, summarizeUsageCost } = require('../out/shared/gatewayUsageSummary');
const { formatCost, getModelPrice } = require('../out/shared/gatewayModelPricing');

const row = {
  app: 'claude', source: 'proxy', model: 'relay', ts: '2026-01-01T03:00:00Z',
  inputTokens: 1000000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
  requestId: 'proxy', upstream: 'test', serverToolUseTokens: 0,
};
const session = { ...row, source: 'session', requestId: 'session' };
const prices = { relay: { inputPerMillion: 2, outputPerMillion: 5 } };

test('match in original order across IDs and fingerprints, consuming each proxy once', () => {
  const byId = { ...row, requestId: session.requestId, inputTokens: 70 };
  const later = { ...session, requestId: 'later' };
  assert.deepEqual(selectAccountingUsageRecords([row, byId, session, later]), [row, byId, later]);
  assert.deepEqual(selectAccountingUsageRecords([byId, row, session, later]), [byId, row]);
});

test('fingerprints include both window boundaries and never remove Codex usage', () => {
  for (const delta of [600000, -600000, 600001, -600001]) {
    const other = { ...session, ts: new Date(Date.parse(row.ts) + delta).toISOString() };
    const codex = { ...other, app: 'codex' };
    assert.deepEqual(selectAccountingUsageRecords([row, other, codex]),
      Math.abs(delta) > 600000 ? [row, other, codex] : [row, codex]);
  }
  const empty = { ...row, inputTokens: 0 };
  assert.deepEqual(selectAccountingUsageRecords([empty, session]), [session]);
  const invalid = { ...session, ts: 'invalid' };
  assert.deepEqual(selectAccountingUsageRecords([empty, invalid]), [empty, invalid]);
});

test('reported zero counts as priced and takes precedence over local prices', () => {
  const costs = summarizeUsageCost([row, { ...row, reportedCostUsd: 0 }], prices);
  assert.equal(costs.reported, 1);
  assert.equal(costs.estimated, 1);
  assert.equal(costs.average, 1);
  assert.equal(costs.byModel.get('relay'), 2);
  assert.deepEqual([...costs.byDay.values()], [2]);
  assert.equal(formatCost(0), '$0.00');
  assert.equal(requestCost({ ...row, reportedCostUsd: -1 }, prices).source, 'estimated');
});

test('plan averages exclude missing costs but include reported zero charges', () => {
  const partial = [
    { ...row, cacheReadTokens: 500 },
    { ...row, cacheCreationTokens: 100 },
    { ...row, inputTokens: 0 },
    { ...row, model: 'unlisted' },
  ];
  const costs = summarizeUsageCost([row, ...partial], prices);
  assert.equal(costs.missing, 4);
  assert.equal(costs.noUsage, 1);
  assert.equal(costs.missingPrice, 1);
  assert.equal(costs.missingCachePrice, 2);
  assert.equal(costs.priced, 1);
  assert.equal(costs.average, 2);
  assert.equal(summarizeUsageCost(partial, prices).average, null);
  assert.equal(summarizeUsageCost([...partial, { ...row, reportedCostUsd: 0 }], prices).average, 0);
  assert.equal(costs.total, 2);
  assert.equal(costs.cacheSavings, 0);
  assert.equal(summarizeUsageCost([], prices).average, null);
  assert.equal(getModelPrice('relay', { relay: { inputPerMillion: 1 } }), null);
  assert.equal(requestCost(partial[0], { relay: { ...prices.relay, cacheReadPerMillion: 0 } }).amount, 2);
  const long = { ...partial[1], cacheCreationLongTokens: 100 };
  assert.equal(requestCost(long, { relay: { ...prices.relay, cacheCreationPerMillion: 1 } }), null);
  assert.equal(requestCost(long, { relay: { ...prices.relay, cacheCreationLongPerMillion: 2 } }).amount, 2.0002);
});

test('model names are data keys even if they match Object properties', () => {
  const stats = aggregateUsage(['constructor', '__proto__'].map(model => ({ ...row, model })));
  assert.equal(stats.byModel.constructor.requests, 1);
  assert.equal(stats.byModel.__proto__.requests, 1);
});

test('a matching request ID fills a zero-token stream without changing its billing day', () => {
  const start = '2026-02-28T23:59:58Z';
  const later = { ...session, ts: '2026-03-01T00:00:01Z' };
  for (const requestId of [session.requestId, '']) {
    for (const reportedCostUsd of [0, 7, undefined]) {
      const proxy = { ...row, requestId, ts: start, inputTokens: 0, reportedCostUsd };
      const [filled, duplicate] = selectAccountingUsageRecords([proxy, later]);
      assert.equal(duplicate, undefined);
      assert.equal(filled.inputTokens, session.inputTokens);
      assert.equal(filled.ts, start);
      assert.equal(filled.reportedCostUsd, reportedCostUsd);
      assert.equal(requestCost(filled, prices).amount, reportedCostUsd ?? 2);
    }
  }
});
