// One 503 in the middle of a night's copy (Google documents backendError while paging a long list) does not end the copy: the chunk that met
// it is tried again on the next run, twice, and the copy is "failed" only when three tries in a row fail. A refusal (403, 404) is not tried again.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const rules = (app, r) => app.ctx.FakeControl.fail(r);

test('one 503 on page 2 of the device list: the copy ends ok with every device', () => {
  const app = makeApp({ as: ADMIN });
  rules(app, { system: 'gadmin', method: 'listDevices', status: 503, skip: 1 });
  runCopies(app, ['gadminDevices']);
  const s = app.ctx.Copies.status('gadminDevices');
  assert.deepStrictEqual([s.state, s.error], ['ok', '']);
  assert.ok(app.rows('GAdmin_Copy').length > 500);
});

test('two 503s in a row are survived; three fail the copy, with Google\'s reason, and the old rows stay', () => {
  const app = makeApp({ as: ADMIN });
  runCopies(app);
  const before = app.rows('GAdmin_Copy').length;
  rules(app, { system: 'gadmin', method: 'listDevices', status: 503, skip: 1, times: 2 });
  runCopies(app, ['gadminDevices']);
  assert.strictEqual(app.ctx.Copies.status('gadminDevices').state, 'ok');
  rules(app, { system: 'gadmin', method: 'listDevices', status: 503, skip: 1, times: 3 });
  runCopies(app, ['gadminDevices']);
  const s = app.ctx.Copies.status('gadminDevices');
  assert.strictEqual(s.state, 'failed');
  assert.match(s.error, /GAdmin 503 backendError/);
  assert.strictEqual(app.rows('GAdmin_Copy').length, before, 'a failed night deletes nothing');
});

test('a refusal is not tried again: it fails the copy at once', () => {
  const app = makeApp({ as: ADMIN });
  rules(app, { system: 'pdq', method: 'listDevices', status: 403, reason: 'forbidden', times: 1 });
  runCopies(app, ['pdqDevices']);
  assert.strictEqual(app.ctx.Copies.status('pdqDevices').state, 'failed');
});

test('a rate limit left after the layer\'s own waits is tried again; a used-up quota is not', () => {
  const app = makeApp({ as: ADMIN });
  rules(app, { system: 'gadmin', method: 'listUsers', status: 429, times: 1 });
  runCopies(app, ['people']);
  assert.strictEqual(app.ctx.Copies.status('people').state, 'ok');
  assert.strictEqual(app.ctx.Copies.transient_(Object.assign(new Error('x'), { system: 'GAdmin', status: 0, reason: 'quota' })), false);
  assert.strictEqual(app.ctx.Copies.transient_(Object.assign(new Error('x'), { system: 'GAdmin', status: 403, reason: 'userRateLimitExceeded' })), true);
  assert.strictEqual(app.ctx.Copies.transient_(new Error('a bug')), false);
});
