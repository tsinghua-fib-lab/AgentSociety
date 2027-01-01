const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { AiCliGateway } = require('../out/services/aiCliGateway');
const { getOrCreateGatewayAuthToken } = require('../out/services/aiCliGatewayUpstream');

async function setup(
  t,
  handler,
  { codex = false, chat = false, shared = '', backupModel, enabled = true } = {}
) {
  const gateway = new AiCliGateway(3000);
  const calls = [],
    records = [],
    servers = [];
  t.after(async () => {
    await gateway.stop();
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  });
  gateway.onUsage((r) => records.push(r));
  async function mock() {
    const server = http.createServer(async (req, res) => {
      const parts = [];
      for await (const part of req) parts.push(part);
      const id = (req.headers.authorization || req.headers['x-api-key']).split('fake-').at(-1);
      calls.push([id, req.url]);
      handler(id, res, JSON.parse(Buffer.concat(parts).toString()), req);
    });
    servers.push(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return 'http://127.0.0.1:' + server.address().port;
  }
  const one = await mock();
  const candidates = [];
  for (const id of shared || 'AB') {
    const openai = codex || (id === 'B' && chat);
    candidates.push({
      baseUrl: (id === 'A' || shared ? one : await mock()) + (openai ? '/v1' : ''),
      providerId: id,
      providerName: id,
      codexModel: id === 'B' ? backupModel : undefined,
      apiKey: 'fake-' + id,
      apiKind: openai ? 'openai' : 'anthropic',
      model: 'lab',
      codexApiFormat: openai ? (id === 'B' && chat ? 'openai_chat' : 'openai_responses') : undefined,
    });
  }
  const routes = enabled ? candidates : [candidates[0]];
  const info = await gateway.start({ claude: codex ? [] : routes, codex: codex ? routes : [] });
  const send = async (session = 'X', stream = false, query = '') => {
    const response = await fetch(info.baseUrl + (codex ? '/v1/responses' : '/v1/messages') + query, {
      method: 'POST',
      signal: t.signal,
      headers: {
        connection: 'close',
        authorization: 'Bearer ' + getOrCreateGatewayAuthToken(),
        'content-type': 'application/json',
        'x-session-id': session,
        accept: stream ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify({
        model: 'lab',
        stream,
        ...(codex ? { input: 'test' } : { messages: [{ role: 'user', content: 'test' }], max_tokens: 10 }),
      }),
    });
    return { status: response.status, body: await response.text(), headers: response.headers };
  };
  return { gateway, send, calls, records };
}

for (const codex of [false, true])
  test((codex ? 'Codex' : 'Claude') + ' reselects protocol for a Chat fallback', async (t) => {
    const { send, calls, records } = await setup(
      t,
      (id, res, body) => {
        if (id === 'A') {
          res.writeHead(503);
          res.end();
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            id: 'msg',
            model: 'lab',
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 1, cost: 0.002 },
          })
        );
      },
      { chat: true, codex }
    );
    const result = await send();
    assert.deepEqual(calls, [
      ['A', codex ? '/v1/responses' : '/v1/messages'],
      ['B', '/v1/chat/completions'],
    ]);
    assert.equal(result.status, 200);
    assert.match(result.body, /ok/);
    assert.equal(records.length, 1);
    assert.equal(records[0].reportedCostUsd, 0.002);
  });

for (const status of [401, 402, 403, 429]) {
  test('refusal ' + status + ' never rotates credentials or providers', async t => {
    const { send, calls, gateway } = await setup(t, (_id, res) => {
      res.writeHead(status, { 'retry-after': '60' });
      res.end('{}');
    }, { shared: 'ABCD' });
    assert.equal((await send()).status, status);
    if (status === 429) assert.equal((await send('Y')).status, status);
    assert.deepEqual(calls.map(c => c[0]), ['A']);
    assert.doesNotMatch(JSON.stringify(gateway.getStatus()), /fake-|Bearer/);
  });
}

test('temporary fallback stays in the session and never rewrites the role default', async (t) => {
  const { send, calls, gateway } = await setup(t, (id, res) => {
    if (id === 'A' && calls.length === 2) res.writeHead(503);
    res.end('{}');
  });
  for (const session of ['X', 'Y', 'X', 'Y']) await send(session);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['A', 'A', 'B', 'A', 'B']
  );
  assert.equal(gateway.routes.claude[0].providerName, 'A');
});

const overload = 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error"}}\n\n';
const text = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"你好"}}\n\n';
test('split first SSE error can fail over, including when Accept says SSE', async (t) => {
  const { send, calls, records } = await setup(t, (id, res) => {
    if (id === 'A') res.setHeader('x-litellm-response-cost', '0.03');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (id === 'A') {
      res.write(': ping\n\n' + overload.slice(0, 25));
      setTimeout(() => res.end(overload.slice(25)), 10);
    } else res.end(text);
  });
  const result = await send('X', true);
  assert.equal(result.body, text);
  assert.equal(calls.length, 2);
  assert.equal(records.length, 2);
  assert.equal(records[0].reportedCostUsd, 0.03);
});
test('an error after visible SSE content is accounted as a failure and never replayed', async (t) => {
  const { send, calls, records } = await setup(t, (_id, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(text + overload);
  });
  assert.equal((await send('X', true)).body, text + overload);
  assert.equal(calls.length, 1);
  assert.equal(records[0].status, 503);
});
test('a truncated Chat response ends the Claude request and keeps its reported cost', { timeout: 3000 }, async t => {
  const { send, records } = await setup(t, (id, res) => {
    if (id === 'A') { res.writeHead(503); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '500', 'x-litellm-response-cost': '0.02' });
    res.write('{"choices":', () => res.destroy());
  }, { chat: true });
  assert.equal((await send()).status, 502);
  assert.deepEqual(records.map(r => [r.status, r.reportedCostUsd]), [[502, 0.02]]);
});

test('chunked JSON is not a stream of SSE events', async (t) => {
  const { send, records } = await setup(t, (_id, res) => {
    res.setHeader('content-type', 'application/json');
    res.write('{"model":"api-model",');
    res.end('"usage":{"input_tokens":22,"output_tokens":4,"cost":0}}');
  });
  await send();
  assert.equal(records[0].inputTokens, 22);
  assert.equal(records[0].reportedCostUsd, 0);
  assert.equal(records[0].streaming, false);
});

test('diagnostics contain steps and cooldown only, clear without affecting defaults', async (t) => {
  const { send, gateway, records } = await setup(
    t,
    (id, res) => {
      if (id === 'A') res.writeHead(503, { 'retry-after': '30' });
      res.end('{}');
    },
    { codex: true }
  );
  await send('sensitive-conversation');
  const routes = gateway.getStatus().recentRoutes;
  assert.deepEqual(
    routes[0].attempts.map((a) => [a.provider, a.wire, a.status]),
    [
      ['A', 'responses', 503],
      ['B', 'responses', 200],
    ]
  );
  assert.equal(routes[0].attempts[0].retryAfterMs, 30000);
  assert.doesNotMatch(JSON.stringify(routes), /sensitive|fake-|127\.0\.0\.1|Bearer/);
  assert.equal(records.length, 1);
  const health = await fetch(gateway.getStatus().baseUrl + '/health');
  assert.deepEqual(await health.json(), { ok: true, service: 'agentsociety-ai-cli-gateway' });
  gateway.clearRecentRoutes();
  assert.deepEqual(gateway.getStatus().recentRoutes, []);
});
test('nonretryable client error is counted once without replay', async (t) => {
  const { send, calls, records } = await setup(t, (_id, res) => {
    res.writeHead(400);
    res.end('{"error":"bad_request"}');
  });
  assert.equal((await send()).status, 400);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    records.map((x) => x.status),
    [400]
  );
});
test('a translated stream that fails after output has no synthetic completion or second retry', async (t) => {
  const { send, calls, records } = await setup(
    t,
    (id, res) => {
      if (id === 'A') {
        res.writeHead(503);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"hello"}}]}\n\n' + overload
      );
    },
    { chat: true, codex: true }
  );
  const reply = await send('X', true);
  assert.match(reply.body, /hello/);
  assert.match(reply.body, /event: error/);
  assert.doesNotMatch(reply.body, /response.completed/);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    records.map((r) => r.status),
    [503]
  );
});
test('native Responses backup uses its own configured model', async (t) => {
  const models = [];
  const { send } = await setup(
    t,
    (id, res, body) => {
      models.push(body.model);
      if (id === 'A') res.writeHead(503);
      res.end('{}');
    },
    { codex: true, backupModel: 'standby' }
  );
  await send();
  await send();
  assert.deepEqual(models, ['lab', 'standby', 'standby']);
});
test('the retry date parser observes dates, seconds and a one-day ceiling', () => {
  const { retryAfterMs } = require('../out/services/gatewayRoutes');
  assert.equal(retryAfterMs('50', 0), 50000);
  assert.equal(retryAfterMs('Thu, 01 Jan 1970 01:00:00 GMT', 0), 3600000);
  assert.equal(retryAfterMs('9999999999', 0), 86400000);
  assert.equal(retryAfterMs('0', 0), undefined);
});

test('disabled failover relays the original 429, headers and cost without touching a backup', async (t) => {
  const { send, calls, records } = await setup(
    t,
    (_id, res) => {
      res.writeHead(429, {
        'content-type': 'application/json',
        'retry-after': '15',
        'x-litellm-response-cost': '0',
      });
      res.end('{"error":{"message":"daily limit"}}');
    },
    { enabled: false }
  );
  const result = await send();
  assert.equal(result.status, 429);
  assert.match(result.body, /daily limit/);
  assert.equal(result.headers.get('retry-after'), '15');
  assert.equal(calls.length, 1);
  assert.deepEqual(
    records.map((r) => [r.status, r.reportedCostUsd]),
    [[429, 0]]
  );
});

test('cooldown returns Retry-After without retrying exhausted credentials or inventing charges', async (t) => {
  const { send, calls, records } = await setup(
    t,
    (id, res) => {
      res.writeHead(429, { 'retry-after': id === 'A' ? '30' : '45' });
      res.end('{}');
    },
    { shared: 'AB' }
  );
  const first = await send();
  assert.equal(first.status, 429);
  const next = await send();
  assert.equal(next.status, 429);
  assert.ok(Number(next.headers.get('retry-after')) > 0 && Number(next.headers.get('retry-after')) <= 30);
  assert.equal(calls.length, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0].reportedCostUsd, undefined);
});

test('an exhausted tool stream is never retried even if its next event is overload', async (t) => {
  const body =
    'event: content_block_start\ndata: {"type":"content_block_start","content_block":{"type":"tool_use","id":"id1","name":"test"}}\n\n' +
    overload;
  const { send, calls, records } = await setup(t, (_id, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(body);
  });
  assert.equal((await send('X', true)).body, body);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    records.map((r) => r.status),
    [503]
  );
});
test('an explicit charge on a retried failure survives without double counting the final attempt', async (t) => {
  const { send, records } = await setup(t, (id, res) => {
    res.writeHead(id === 'A' ? 503 : 200, { 'x-litellm-response-cost': id === 'A' ? '0.002' : '0.05' });
    res.end('{}');
  });
  await send();
  assert.deepEqual(
    records.map((r) => [r.provider, r.status, r.reportedCostUsd]),
    [
      ['A', 503, 0.002],
      ['B', 200, 0.05],
    ]
  );
});

test('route identities isolate credentials and sessions without exposing their values', () => {
  const { upstreamId, sessionKey } = require('../out/services/gatewayRoutes');
  const upstream = { baseUrl: 'https://example.org/v1', apiKey: 'mock-key', apiKind: 'openai', providerId: 'work' };
  const first = upstreamId(upstream);
  assert.equal(first, upstreamId({ ...upstream, baseUrl: upstream.baseUrl + '/' }));
  assert.notEqual(first, upstreamId({ ...upstream, apiKey: 'rotated' }));
  assert.notEqual(first, upstreamId({ ...upstream, providerId: 'other' }));
  assert.ok(!first.includes(upstream.apiKey));
  const key = sessionKey({ 'x-session-id': 'session-alpha' }, '/v1/messages?debug=1', 'model');
  assert.equal(key, sessionKey({ 'session-id': 'session-alpha' }, '/v1/messages', 'model'));
  assert.notEqual(key, sessionKey({ 'session-id': 'session-beta' }, '/v1/messages', 'model'));
  assert.ok(!key.includes('session-alpha'));
});

test('a streaming rate limit is terminal before the first content event', async t => {
  const { send, calls } = await setup(t, (_id, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(overload.replace('overloaded_error', 'rate_limit_error'));
  });
  const result = await send('X', true);
  assert.equal(result.status, 429);
  assert.equal(calls.length, 1);
});

test('only protocol headers are forwarded to upstream providers', () => {
  const { filterForwardHeaders } = require('../out/services/gatewayHttp');
  assert.deepEqual(filterForwardHeaders({
    cookie: 'private', authorization: 'Bearer secret', 'x-api-key': 'secret', 'x-session-id': 'secret',
    'anthropic-version': 'test', accept: 'text/event-stream', 'content-type': 'application/json',
  }, 'relay.example'), {
    host: 'relay.example', 'anthropic-version': 'test', accept: 'text/event-stream', 'content-type': 'application/json',
  });
});

for (const codex of [false, true]) {
  test((codex ? 'Codex' : 'Claude') + ' cannot reach a disabled route via the other client', async (t) => {
    const { gateway, send, calls } = await setup(t, (_, res) => res.end('{}'), { codex });
    const { claude, codex: openai } = gateway.routes;
    gateway.configureRoutes({ claude: openai, codex: claude });
    assert.equal((await send()).status, 503);
    assert.deepEqual(calls, []);
  });
}

test('editing Codex preserves Claude session affinity and isolates provider health', async (t) => {
  const { gateway, send, calls } = await setup(t, (id, res) => {
    res.writeHead(id === 'A' ? 503 : 200);
    res.end('{}');
  });
  assert.equal((await send()).status, 200);
  const { claude } = gateway.routes;
  gateway.configureRoutes({ claude, codex: claude.map(p => ({ ...p, apiKind: 'openai' })) });
  assert.equal((await send()).status, 200);
  assert.deepEqual(calls.map(([id]) => id), ['A', 'B', 'B']);
  const { failoverHealth } = gateway.getStatus();
  assert.equal(failoverHealth.claude.A, 'degraded');
  assert.ok(!failoverHealth.codex.A || failoverHealth.codex.A === 'healthy');
});

test('removing a backup mid-request prevents replay to the removed provider', async (t) => {
  const { gateway, send, calls } = await setup(t, (_, res) => {
    gateway.configureRoutes({ claude: gateway.routes.claude.slice(0, 1), codex: [] });
    res.writeHead(503);
    res.end('{}');
  });
  assert.equal((await send()).status, 503);
  assert.deepEqual(calls.map(([id]) => id), ['A']);
});

test('request paths determine both the client and usage even when query parameters mention another API', async t => {
  const { send, records, gateway } = await setup(t, (_, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ usage: { input_tokens: 10, output_tokens: 5 } }));
  });
  assert.equal((await send('X', false, '?ref=/v1/responses')).status, 200);
  assert.equal(gateway.getStatus().recentRoutes[0].app, 'claude');
  assert.deepEqual(records.map(r => r.app), ['claude']);
});

test('restarting the gateway leaves an offline local upstream port available', async t => {
  const { gateway } = await setup(t, (_, res) => res.end('{}'));
  const old = gateway.getStatus();
  const [primary, backup] = gateway.routes.claude;
  await gateway.stop();
  const current = await gateway.start({ claude: [primary, { ...backup, baseUrl: old.baseUrl }], codex: [] });
  assert.notEqual(current.port, old.port);
});
