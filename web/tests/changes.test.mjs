import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldChanges, summaryFor } from '../src/utils/changes.ts';

test('ordinary changes preserve zero, arrays and nested numeric values', () => {
  const before = { status: 0, methods: ['GET'], plugins: { 'limit-count': { count: 10 } } };
  const after = { status: 1, methods: ['GET', 'POST'], plugins: { 'limit-count': { count: 20 } } };
  const summary = summaryFor(fieldChanges(before, after));
  assert.match(summary, /status 0 → 1/);
  assert.match(summary, /methods \["GET"\] → \["GET","POST"\]/);
  assert.match(summary, /plugins.limit-count.count 10 → 20/);
  assert.deepEqual(fieldChanges(before, { ...before, plugins: structuredClone(before.plugins) }), []);
});

test('sensitive and unknown fields retain raw diff values and put only paths in the summary', () => {
  const entries = ['apiKey', 'secret', 'password', 'token', 'cert', 'priv', 'Auth', 'cookie', 'credential', 'custom'];
  const doc = value => ({
    plugins: { 'jwt-auth': { name: value, secret: value } },
    custom: { name: value }, timeout: { private: value },
    methods: [{ secret: value }], labels: Object.fromEntries(entries.map(key => [key, value])),
  });
  const changes = fieldChanges(doc('raw-before'), doc('raw-after'));
  assert.equal(changes.find(change => change.path === 'plugins.jwt-auth.secret').before, 'raw-before');
  assert.equal(changes.find(change => change.path === 'plugins.jwt-auth.secret').after, 'raw-after');
  const summary = summaryFor(changes);
  assert.doesNotMatch(summary, /raw-before|raw-after/);
  for (const change of changes) assert.ok(summary.includes(change.path));
});

test('large summaries end at a field boundary', () => {
  const changes = fieldChanges({}, { desc: 'a'.repeat(700), priority: 12, status: 0 });
  const summary = summaryFor(changes);
  assert.ok(summary.length <= 500);
  assert.match(summary, /priority — → 12/);
  assert.match(summary, /共 3 项$/);
});
