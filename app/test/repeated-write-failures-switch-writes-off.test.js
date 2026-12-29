// After a number of failed Google Admin writes in a row (a District setting, default 5) the tool switches Google Admin writes off
// by itself, says so on Management -> Status and emails the alert addresses; a success ends the run of failures. No other email is
// sent, and no student or staff name is in one (ADR-0005 rule 72; T79).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';

const setup = (values) => runCopies(makeApp({ as: ADMIN })).district(Object.assign({ alertEmails: 'alerts1@nssk12.org, alerts2@nssk12.org' }, values || {}));
function npsWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, n);
}
const bulk = (app, list) => app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
const mail = (app) => app.ctx.FakeControl.mail();
// 403: Google Admin does not let the tool write (a sign-in class answer, which counts toward the switch-off; a 400 or 404 is that one device's own trouble and does not).
const refuse = (app, times, skip) => app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times, skip: skip || 0 });

test('five failed writes in a row switch Google Admin writes off by themselves, with one email to the alert addresses and a line on Status', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  refuse(app, 30);
  drainQueue(app);
  const st = app.call('status').value;
  assert.strictEqual(st.writes.on, false);
  assert.strictEqual(st.writes.by, 'the tool');
  assert.match(st.writes.why, /^5 Google Admin writes failed in a row/);
  assert.strictEqual(st.gadmin.alerts, 2);
  assert.ok(app.rows('Log').some((l) => l.action === 'Google Admin writes off' && l.tech === 'the tool' && l.system === 'Setting'), 'the Log says the tool did it');
  // exactly one email, to the two addresses, without a name, a serial or an address in the text
  assert.strictEqual(mail(app).length, 1);
  const m = mail(app)[0];
  assert.deepStrictEqual(Array.from(m.to), ['alerts1@nssk12.org', 'alerts2@nssk12.org']);
  assert.match(m.subject, /Google Admin writes were switched off/);
  assert.match(m.body, /5 Google Admin writes failed in a row/);
  assert.doesNotMatch(m.body, /FX[0-9A-Z]{3}|@/);
  // everything that failed stays in Waiting, with its error
  assert.strictEqual(app.rows('Waiting').length, 30);
  assert.ok(app.rows('Waiting').every((w) => /refused/i.test(w.error) && w.tries === '1'));
  // writes are off now: nothing drains
  assert.strictEqual(app.ctx.GAdminQueue.kick(), false);
  assert.match(app.call('catchUpGAdmin').error, /Turn Google Admin writes on first/);
});

test('with the tool at fault again nothing else is emailed; turning writes back on starts the run of failures from zero and drains what waits', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  refuse(app, 30);
  drainQueue(app);
  assert.strictEqual(mail(app).length, 1);
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 5);
  const on = app.call('setGAdminWrites', true).value;
  assert.strictEqual(on.on, true);
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0, 'what failed is written now');
  assert.strictEqual(mail(app).length, 1, 'and no other email goes out');
});

test('a success ends the run of failures: four failures, a success, four failures do not switch writes off', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  // devices 1-4 refused, 5 written, 6-9 refused
  refuse(app, 4);
  refuse(app, 4, 1);
  drainQueue(app);
  assert.strictEqual(app.call('status').value.writes.on, true);
  assert.strictEqual(app.rows('Waiting').length, 8);
  assert.strictEqual(mail(app).length, 0);
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0, 'the later successes ended the run');
});

test('the number is a District setting: with 3, three failures in a row switch writes off', () => {
  const app = setup({ failStop: '3' });
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  refuse(app, 30);
  drainQueue(app);
  assert.match(app.call('status').value.writes.why, /^3 Google Admin writes failed in a row/);
});

test('with no alert addresses writes still switch off, and no email is sent', () => {
  const app = setup({ alertEmails: '' });
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  refuse(app, 30);
  drainQueue(app);
  const st = app.call('status').value;
  assert.strictEqual(st.writes.on, false);
  assert.strictEqual(st.gadmin.alerts, 0);
  assert.strictEqual(mail(app).length, 0);
});

test('a healthy big run sends no email at all, and a device that is gone from Google Admin is not a failure', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  bulk(app, list);
  // seven devices are not in Google Admin any more: the copy still has them, the read finds nothing
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'getDevice', status: 'empty', times: 7 });
  drainQueue(app);
  assert.strictEqual(mail(app).length, 0);
  assert.strictEqual(app.call('status').value.writes.on, true);
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0);
  assert.strictEqual(app.rows('Waiting').length, 0, 'a device Google Admin does not have is not kept waiting');
  assert.strictEqual(app.rows('Log').filter((l) => l.system === 'GAdmin' && l['new'] === 'not in Google Admin').length, 7, 'the Log says so for each');
});
