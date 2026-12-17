import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeImpact } from '../src/utils/impact.ts';
import { compareSimulation, forwardIssues, simulate, simulationRows } from '../src/utils/routeMatch.ts';
import { nodesOf, upstreamIssues, weightPercentages } from '../src/utils/upstream.ts';
import { validationPath } from '../src/utils/validation.ts';

const item = (id, value) => ({ id, value, hash: 'h', external_drift: false });
const svc = { hosts: ['api.test'], upstream_id: 'u', enable_websocket: false, timeout: { read: 20 },
  plugins: { cors: {}, 'proxy-rewrite': { uri: '/old' } } };
const services = [item('s', svc)];
const bound = value => ({ uri: '/orders', service_id: 's', ...value });
const request = { host: 'api.test', uri: '/orders', method: 'GET', ip: '', port: '80', headers: '', cookies: '', query: '' };
const routes = [
  item('a', bound({})), item('b', bound({ upstream_id: 'u', enable_websocket: false, host: 'local.test', plugins: { cors: {} } })),
  item('c', bound({ upstream: { nodes: {} }, plugin_config_id: 'pc', timeout: { read: 42 } })),
  item('d', { uri: '/other', upstream_id: 'x' }),
];

test('Upstream distinguishes direct binding, inheritance, and inline overrides', () => {
  const rows = analyzeImpact('upstreams', 'u', { nodes: { a: 1 } }, { nodes: { a: 2 } }, routes, services, []);
  assert.deepEqual(rows.map(r => r.fields[0].relation), ['继承生效', '直接引用', '本地覆写']);
  assert.ok(rows.every(row => row.fields[0].changed));
  assert.ok(analyzeImpact('upstreams', 'u', {}, { name: 'new' }, routes, services, []).every(row => !row.fields[0].changed));
});

test('Service includes removals, explicit false, equal local upstream, and plugin config precedence', () => {
  const after = { ...svc, upstream_id: 'x', enable_websocket: true, plugins: { 'proxy-rewrite': { uri: '/old' } } };
  const rows = analyzeImpact('services', 's', svc, after, routes, [], [item('pc', { plugins: { cors: {} } })]);
  const field = (i, key) => rows[i].fields.find(f => f.name === key);
  assert.equal(rows.length, 3);
  assert.equal(field(0, 'cors').relation, '继承生效');
  assert.ok(field(0, 'cors').changed);
  assert.equal(field(1, 'cors').relation, '本地覆写');
  for (const key of ['upstream', 'enable_websocket', 'hosts']) assert.equal(field(1, key).relation, '本地覆写');
  assert.equal(field(2, 'timeout').relation, '本地覆写');
  assert.equal(field(2, 'cors').relation, '公共配置覆写');
  assert.equal(field(0, 'proxy-rewrite').changed, false);
  const missing = analyzeImpact('services', 's', svc, after, [routes[2]], [], []);
  assert.equal(missing[0].fields.find(f => f.name === 'cors').relation, '来源未知');
});

test('comparison replaces the edited route only in the candidate and keeps lower-ranked matches', async () => {
  const live = [item('a', bound({ priority: 10 })), item('b', bound({ priority: 2 }))];
  const draft = item('a', bound({ priority: 1 }));
  const { online, candidate } = await compareSimulation(request, live, draft, services, [], []);
  assert.equal(online.winner.route.id, 'a');
  assert.equal(candidate.winner.route.id, 'b');
  assert.deepEqual(candidate.runners.map(r => r.route), [draft]);
  assert.equal(live[0].value.priority, 10);
  assert.deepEqual(simulationRows(online, candidate).map(row => row.changed), [true, true, false, false, false]);
});

test('comparison detects changed plugin parameters, URI rewrite, target, and a new route', async () => {
  const draft = item('a', bound({ upstream_id: 'new', plugins: { 'proxy-rewrite': { uri: '/new' } } }));
  const { online, candidate } = await compareSimulation(request, [routes[0]], draft, services, [], []);
  assert.deepEqual(simulationRows(online, candidate).map(row => row.changed), [false, false, true, true, true]);
  const created = await compareSimulation(request, [], draft, services, [], []);
  assert.equal(created.online.winner, undefined);
  assert.equal(created.candidate.rewritten, '/new');
});

test('Lua and unknown variables remain uncertain', async () => {
  for (const config of [{ script: 'lua' }, { filter_func: 'lua' }, { vars: [['unknown', '==', '']] },
    { vars: [['OR', ['host', '==', 'api.test'], ['unknown', '==', '']]] }]) {
    assert.equal((await simulate(request, [item('a', bound(config))], services, [], [])).uncertain, true);
  }
});

test('node groups keep zero and separate priorities, including address maps', () => {
  const nodes = [{ host: 'a', weight: 1 }, { host: 'b', weight: 3 }, { host: 'c', weight: 1, priority: -1 }];
  assert.deepEqual(weightPercentages(nodesOf(nodes)).map(n => n.percent), [25, 75, 100]);
  assert.deepEqual(weightPercentages(nodesOf({ a: 0, b: 2 })).map(n => n.percent), [0, 100]);
  assert.equal(upstreamIssues({ nodes: [{ host: 'a', weight: 0 }] })[0].path, 'nodes.0.weight');
  assert.equal(upstreamIssues({ nodes, discovery_type: 'dns', service_name: 'n' })[0].path, 'json');
  assert.equal(upstreamIssues({ discovery_type: 'dns' })[0].path, 'service_name');
  assert.deepEqual(upstreamIssues({ discovery_type: 'dns', service_name: 'n' }), []);
});

test('local issues and server pointers identify section, nested field and JSON fallback', () => {
  assert.deepEqual(forwardIssues({ timeout: { read: 1 } }).map(e => e.path), ['timeout.connect', 'timeout.send']);
  assert.equal(validationPath('schema check failed at /nodes/0/weight (/minimum)', { nodes: [{}] }, 'upstreams'), 'nodes.0.weight');
  assert.equal(validationPath('schema check failed at /checks/passive (/type)', {}, 'upstreams'), 'checks.passive');
  assert.equal(validationPath('forward-auth uri must be an HTTP(S) URL', { plugins: { 'forward-auth': { uri: 'bad' } } }, 'services'), 'plugins.forward-auth.uri');
  assert.equal(validationPath('APISIX schema dry-run rejected the configuration', {}, 'routes'), 'json');
});
