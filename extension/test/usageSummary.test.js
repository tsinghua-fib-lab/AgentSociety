const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregateUsage, orderUsageByTime, selectAccountingUsageRecords } = require('../out/services/gatewayUsageTracker');
const { requestCost, summarizeUsageCost } = require('../out/shared/gatewayUsageSummary');
const { formatCost, getModelPrice } = require('../out/shared/gatewayModelPricing');
const { parseFiblabPricing } = require('../out/services/gatewayRemotePricing');
const { appendUsage, DETAIL_LIMIT } = require('../out/services/gatewayUsageHistory');
const { budgetStatus } = require('../out/shared/gatewayBudget');

const row = {
  app: 'claude', source: 'proxy', model: 'relay', ts: '2026-01-01T03:00:00Z',
  inputTokens: 1000000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
  requestId: 'proxy', upstream: 'test', serverToolUseTokens: 0,
};
const session = { ...row, source: 'session', requestId: 'session' };
const prices = { relay: { inputPerMillion: 2, outputPerMillion: 5 } };
const cny = { relay: { inputPerMillion: 3, outputPerMillion: 9 } };
const fiblab = { ...row, requestId: '2', upstream: 'https://llmapi.fiblab.net/v1/responses?test=omit' };

test('log and ledger ordering preserves ties across time zones without mutating the source', () => {
  const earlier = { ...row, ts: '2026-01-01T03:05:00+01:00' };
  const same = { ...session, ts: '2025-12-31T23:00:00-04:00' };
  const records = Object.freeze([row, earlier, same]);
  assert.deepEqual(orderUsageByTime(records, 'asc'), [earlier, row, same]);
  assert.deepEqual(orderUsageByTime(records, 'desc'), [row, same, earlier]);
});

test('repeated fingerprints consume proxies once in history order across time slots', () => {
  const time = Date.parse(row.ts);
  const proxy = (id, delta) => ({ ...row, requestId: id, ts: time + delta });
  const later = proxy('later', 600000);
  const earlier = proxy('earlier', -600000);
  const outside = proxy('outside', -600001);
  const correction = { ...session, requestId: 'later', ts: time + 3600000 };
  // The first session must consume "later". The correction cannot reuse it by ID.
  const records = [outside, later, earlier, session, correction];
  assert.deepEqual(selectAccountingUsageRecords(records), [outside, later, earlier, correction]);
  const second = { ...session, requestId: 'second' };
  const third = { ...session, requestId: 'third' };
  assert.deepEqual(selectAccountingUsageRecords([...records, second, third]),
    [outside, later, earlier, correction, third]);
});

test('matching an empty proxy by ID also removes it from a previously built time index', () => {
  const empty = [1, 2, 3].map(i => ({ ...row, requestId: String(i), inputTokens: 0, reportedCostUsd: i }));
  const delayed = { ...session, ts: '2026-01-02T00:00:00Z', requestId: '2' };
  const last = { ...session, requestId: 'retry' };
  const results = selectAccountingUsageRecords([...empty, session, delayed, last]);
  assert.deepEqual(results.map(r => r.reportedCostUsd), [1, 2, 3]);
});

test('a new pricing snapshot can resolve misses and override previous rates', () => {
  const batch = [row, row, { ...row, model: 'other' }, { ...row, reportedCostUsd: 0 }];
  assert.equal(summarizeUsageCost(batch, prices).missing, 1);
  const updated = { relay: { ...prices.relay, inputPerMillion: 3 }, other: prices.relay };
  const costs = summarizeUsageCost(batch, updated);
  assert.deepEqual([costs.missing, costs.reported, costs.estimated, costs.usd.total], [0, 1, 3, 8]);
  assert.equal(summarizeUsageCost(batch, prices).usd.total, 4);
});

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
  assert.equal(costs.usd.byModel.get('relay'), 2);
  assert.deepEqual([...costs.usd.byDay.values()], [2]);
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
  assert.equal(costs.usd.total, 2);
  assert.equal(costs.usd.cacheSavings, 0);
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

test('Fiblab rates are per million and unavailable or partial models do not appear free', () => {
  const price = { name: 'relay', input_cost_per_million: '3', output_cost_per_million: 9 };
  const parsed = parseFiblabPricing({ data: [
    price, { ...price, name: 'disabled', available: false }, { ...price, name: 'partial', output_cost_per_million: null },
    { ...price, name: 'negative', input_cost_per_million: -1 }, { ...price, name: '__proto__' },
  ] });
  assert.deepEqual(Object.keys(parsed), ['relay']);
  assert.equal(parsed.relay.inputPerMillion, 3);
  assert.equal(parsed.relay.outputPerMillion, 9);
  assert.equal(requestCost({ ...fiblab, cacheReadTokens: 10 }, prices, parsed), null);
});

test('the same model has separate currencies by origin and a missing CNY rate never falls back to USD', () => {
  for (const upstream of ['https://llmapi.fiblab.net.example.org', 'http://llmapi.fiblab.net',
    'https://llmapi.fiblab.net:1234', 'https://llmapi.fiblab.net@other.example.org']) {
    assert.equal(requestCost({ ...row, upstream }, prices, cny).amount, 2);
  }
  assert.equal(requestCost({ ...row, upstream: 'https://LLMAPI.fiblab.net:443/v1' }, prices, cny).amount, 3);
  assert.equal(requestCost(fiblab, prices), null);
  const totals = summarizeUsageCost([row, fiblab, { ...fiblab, reportedCostUsd: 0 },
    { ...fiblab, reportedCostUsd: 1.5 }], prices, cny);
  assert.equal(totals.usd.total, 2);
  assert.equal(totals.cny.total, 4.5);
  assert.equal(totals.cny.reported, 2);
  assert.equal(totals.cny.byModel.get('relay'), 4.5);
  assert.equal(totals.average, null);
  assert.equal(totals.mixed, true);
});

test('a later Claude session fills token counts without changing the original billing currency', () => {
  const proxy = { ...fiblab, inputTokens: 0 };
  const session = { ...proxy, inputTokens: 1_000_000, source: 'session', upstream: 'claude-session' };
  const records = selectAccountingUsageRecords([proxy, session]);
  assert.equal(records.length, 1);
  assert.equal(summarizeUsageCost(records, prices, cny).cny.total, 3);
  assert.equal(budgetStatus({ limitUsd: 2, period: 'day' }, [proxy, session], prices, new Date(proxy.ts)).spent, 0);
});

test('compaction excludes both Claude and Codex CNY entries from USD budgets without retaining request URLs', () => {
  const usd = { ...row, app: 'codex', ts: new Date().toISOString() };
  const yuan = { ...fiblab, app: 'codex', ts: usd.ts };
  const records = [usd, yuan, { ...yuan, app: 'claude', requestId: '3', reportedCostUsd: 8 }];
  const tail = Array(DETAIL_LIMIT).fill({ ...usd, reportedCostUsd: 0 });
  const history = appendUsage([], records.concat(tail));
  assert.equal(history.totals.length, 2);
  assert.doesNotMatch(JSON.stringify([history.totals, history.claude]), /omit/);
  const budget = budgetStatus({ limitUsd: 3, period: 'month' }, history, prices);
  assert.equal(budget.spent, 2);
  assert.equal(budget.level, 0);

  // A charged failure must not absorb an unrelated successful session after compaction.
  const failed = { ...row, ts: usd.ts, inputTokens: 0, status: 503, reportedCostUsd: 0.1 };
  const success = { ...session, ts: usd.ts, inputTokens: 500_000 };
  const rolled = appendUsage([], [failed, success, ...tail]);
  assert.equal(budgetStatus({ limitUsd: 3, period: 'month' }, JSON.parse(JSON.stringify(rolled)), prices).spent, 1.1);
});
