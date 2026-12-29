// Rule 72: after a run of failed Google Admin writes the tool switches writes off by itself. A batch call that fails as a whole
// (one 503, one timeout) fails every device in it; that is one failed call, not 20 to 100 failed writes in a row. Devices that fail
// one by one still count one each, and so do the direct writes of a change to 25 devices or fewer.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const setup = (values) => runCopies(makeApp({ as: ADMIN })).district(Object.assign({ alertEmails: 'alerts1@nssk12.org' }, values || {}));
function npsWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, n);
}
const unassign = (app, list) => app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;

test('one 503 on one patch call for 30 devices is one failed call: writes stay on, nothing is emailed', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  assert.ok(unassign(app, list).ok);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevices', status: 503, times: 1 });
  drainQueue(app);
  assert.strictEqual(app.ctx.Actions.writes().on, true);
  assert.strictEqual(app.ctx.FakeControl.mail().length, 0);
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 1, 'one failed call');
  assert.strictEqual(app.rows('Waiting').length, 30, 'the failed call left them waiting for the next try');
  app.call('catchUpGAdmin');
  assert.strictEqual(app.rows('Waiting').length, 0, 'which wrote them all');
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0, 'and a good write ended the run');
});

test('five failed calls in a row, each for devices that had not failed before, still switch writes off: each such call adds one', () => {
  const app = setup({ bigRun: '1' });
  const list = npsWithCopy(app, 10);
  for (let i = 1; i <= 5; i++) {
    assert.strictEqual(app.ctx.Actions.writes().on, true, 'still on after ' + (i - 1) + ' failed calls');
    assert.ok(unassign(app, list.slice(2 * (i - 1), 2 * i)).ok);
    app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevices', status: 503, times: 1 });
    drainQueue(app);
    assert.strictEqual(app.ctx.GAdminQueue.fails(), i);
  }
  assert.strictEqual(app.ctx.Actions.writes().on, false);
  assert.match(app.ctx.Actions.writes().why, /^5 Google Admin writes failed in a row/);
  assert.strictEqual(app.ctx.FakeControl.mail().length, 1);
});

test('the same devices failing again and again are one failure, not five: writes stay on (a row that fails again never counts again)', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  assert.ok(unassign(app, list).ok);
  const failOneCall = () => app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevices', status: 503, times: 1 });
  failOneCall();
  drainQueue(app);
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 1);
  for (let i = 2; i <= 6; i++) { failOneCall(); app.call('catchUpGAdmin'); }
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 1, 'the repeats add nothing');
  assert.strictEqual(app.ctx.Actions.writes().on, true);
  assert.strictEqual(app.ctx.FakeControl.mail().length, 0);
});

test('devices that fail one by one count one each, as before: five in a row switch writes off', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  assert.ok(unassign(app, list).ok);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 30 });
  drainQueue(app);
  assert.strictEqual(app.ctx.Actions.writes().on, false);
  assert.match(app.ctx.Actions.writes().why, /^5 Google Admin writes failed in a row/);
});

test('direct writes (a change to 25 devices or fewer) count too: twenty refused writes switch writes off, and the rest of the run waits', () => {
  const app = setup();
  const list = npsWithCopy(app, 20);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 100 });
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'moveDevices', status: 403, times: 100 });
  const r = unassign(app, list);
  assert.ok(r.ok, r.message);
  const st = app.call('status').value;
  assert.strictEqual(st.writes.on, false, 'writes were switched off by the failures');
  assert.strictEqual(st.writes.by, 'the tool');
  assert.match(st.writes.why, /^5 Google Admin writes failed in a row/);
  assert.strictEqual(app.ctx.FakeControl.mail().length, 1, 'one email to the alert addresses');
  // the devices after the fifth did not go to Google Admin at all: they wait
  assert.strictEqual(app.rows('Waiting').length, 20, 'the five that failed stay queued, tried again; the 15 after them were never sent and wait for writes to be turned on');
  assert.strictEqual(app.rows('Waiting').filter((w) => w.tries === '1').length, 5);
  const refused = app.rows('Log').filter((l) => l.txId === r.txId && l.system === 'GAdmin' && l.result === 'refused');
  assert.ok(new Set(refused.map((l) => l.serial)).size === 5, 'five devices were tried');
  assert.match(r.message, /Google Admin waits: writes are off/);
});

test('a direct write that works ends the run of failures', () => {
  const app = setup();
  const list = npsWithCopy(app, 6);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 3 });
  assert.ok(unassign(app, list).ok);
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0, 'three refused, then three written');
  assert.strictEqual(app.ctx.Actions.writes().on, true);
});
