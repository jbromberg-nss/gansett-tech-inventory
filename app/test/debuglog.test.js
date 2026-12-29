// Debug_Log is a debugging aid on the shared Sheets budget (60 requests a minute for the whole tool, review-architecture.md M6):
// a refused page load by any domain account must not cost a Sheets request each time, and the tab must not grow for good.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const STRANGER = 'nobody@nssk12.org'; // a domain account that is not a technician
const TECH = 'astella@nssk12.org';

test('a reload loop by someone who is not a technician writes one Debug_Log row a minute, not one a refusal', () => {
  const app = makeApp({ as: STRANGER });
  const before = app.book.batchUpdates;
  for (let i = 0; i < 20; i++) assert.match(app.call('lookup', 'FXVM0SD').error, /Not signed in as a tech/);
  assert.strictEqual(app.book.batchUpdates - before, 1);
  assert.strictEqual(app.rows('Debug_Log').length, 1);
  assert.match(app.rows('Debug_Log')[0].message, /refused at the tech gate: T-[A-Z2-9]{5}$/);
  Object.keys(app.gas.state.cache).forEach((k) => delete app.gas.state.cache[k]); // a minute on: the cache entry has expired
  app.call('lookup', 'FXVM0SD');
  assert.strictEqual(app.rows('Debug_Log').length, 2);
});

test('every refusal still reaches the execution log', () => {
  const app = makeApp({ as: STRANGER });
  const lines = require('../local/gas-fakes').captured.lines;
  const n0 = lines.filter((l) => /refused at the tech gate/.test(l)).length;
  for (let i = 0; i < 5; i++) app.call('lookup', 'FXVM0SD');
  assert.strictEqual(lines.filter((l) => /refused at the tech gate/.test(l)).length - n0, 5);
});

test('the limit is per entry point: a refused page load and a refused call each get their row', () => {
  const app = makeApp({ as: STRANGER });
  app.ctx.doGet({ parameter: {} });
  app.ctx.doGet({ parameter: {} });
  app.call('lookup', 'FXVM0SD');
  app.call('searchList', '');
  assert.deepStrictEqual(app.rows('Debug_Log').map((r) => r.where).sort(), ['doGet', 'lookup', 'searchList']);
});

test('a real fault is never rate limited', () => {
  const app = makeApp({ as: TECH });
  app.ctx.Views.searchList = () => { throw new Error('boom'); };
  for (let i = 0; i < 3; i++) app.call('searchList', '');
  assert.strictEqual(app.rows('Debug_Log').filter((r) => r.level === 'error').length, 3);
});

// --- the tab's size ----------------------------------------------------------------------------------

function fill(app, n) {
  const rows = app.book.tab('Debug_Log');
  for (let i = 0; i < n; i++) rows.push(['2026-01-01T00:00:00.000Z', 'info', 'fill', 'row ' + i]);
}

test('Debug_Log keeps its newest 2,000 rows: a write past 2,500 drops the oldest', () => {
  const app = makeApp({ as: TECH });
  fill(app, 2600);
  app.ctx.Debug.write('error', 'test', 'the newest');
  const rows = app.rows('Debug_Log');
  assert.strictEqual(rows.length, 2000);
  assert.strictEqual(rows[rows.length - 1].message, 'the newest');
  assert.strictEqual(rows[0].message, 'row 601', 'the oldest 601 rows went');
});

test('below 2,500 rows nothing is dropped', () => {
  const app = makeApp({ as: TECH });
  fill(app, 2400);
  app.ctx.Debug.write('error', 'test', 'the newest');
  assert.strictEqual(app.rows('Debug_Log').length, 2401);
});

test('the trim and the new row are one write', () => {
  const app = makeApp({ as: TECH });
  fill(app, 2600);
  const before = app.book.batchUpdates;
  app.ctx.Debug.write('error', 'test', 'x');
  assert.strictEqual(app.book.batchUpdates - before, 1);
});
