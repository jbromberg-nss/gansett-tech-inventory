// The drain reads the record and the Waiting rows, sends its writes, then saves. In between, a technician may save a newer change to
// the same device (it goes straight to Google Admin), or an admin may press Reject. The drain looks again before it sends and before it
// saves: a device changed meanwhile is left for the next round (worked out again from the record as it is then), and a rejected write
// is not sent, or, when it was already on its way, is logged as sent before the Reject reached it.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const trigger = (app) => app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
const tickOnce = (app) => app.call('jobTick', { triggerUid: trigger(app).getUniqueId() });
const google = (app, serial) => Object.assign({ annotatedUser: '', annotatedLocation: '' }, app.ctx.Services.gadmin().getDevice(serial));
function npsWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && inCopy.has(d.serial)).slice(0, n);
}

test('a device reassigned while the drain is sending its unassign ends up with the new user in Google Admin', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = npsWithCopy(app, 30);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r && r.ok, JSON.stringify(r));
  const x = list[0].serial;
  const has = new Set(app.rows('Devices').map((d) => d.person));
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && p.suspended !== 'yes' && !has.has(p.email) && p.orgUnit && p.orgUnit.indexOf('/NPS/') === 0);
  // the drain has worked out its writes and is sending them; a technician gives x to a student at that moment
  const g = app.ctx.Services.gadmin(), orig = g.patchDevices;
  let once = false, a = null;
  g.patchDevices = function (items) {
    if (!once) { once = true; a = app.as(TECH).call('assignDevice', x, kid.email, { schoolMove: 'keep', personalOk: true, suspendedOk: true }); }
    return orig.call(this, items);
  };
  tickOnce(app);
  g.patchDevices = orig;
  assert.ok(a && a.value && a.value.ok, 'the assign was saved: ' + JSON.stringify(a));
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === x).person, kid.email);
  drainQueue(app);
  const want = app.ctx.Core.annotatedUser(app.ctx.Actions.person(Object.fromEntries(app.rows('People').map((p) => [p.email, p]))[kid.email]));
  assert.strictEqual(google(app, x).annotatedUser, want, 'Google Admin names the new user');
  assert.strictEqual(app.rows('Waiting').length, 0);
});

test('a device changed by hand before the drain starts on it is written from the record as it is then', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = npsWithCopy(app, 30);
  assert.ok(app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value.ok);
  const x = list[1].serial;
  assert.ok(app.as(TECH).call('editDevice', x, { room: 'Room 99' }, {}).value.ok);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(google(app, x).annotatedUser, '', 'still unassigned');
  assert.match(google(app, x).annotatedLocation, /Room 99|Spare/, 'and carries the room as the record has it now');
});

test('a rejected write is not sent to Google Admin when Reject lands before the send', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = npsWithCopy(app, 30);
  const before = {};
  list.forEach((d) => { before[d.serial] = google(app, d.serial).annotatedUser; });
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r && r.ok, JSON.stringify(r));
  const g = app.ctx.Services.gadmin(), orig = g.patchDevices;
  let rej = null;
  g.patchDevices = function (items) {
    if (!rej) rej = app.call('rejectWaiting', null).value; // the admin presses Reject all while the chunk is on its way to Google
    return orig.call(this, items);
  };
  tickOnce(app);
  g.patchDevices = orig;
  assert.ok(rej && rej.ok && rej.changed === 30, 'Reject answered: ' + JSON.stringify(rej && rej.message));
  const changed = list.filter((d) => google(app, d.serial).annotatedUser !== before[d.serial]).length;
  assert.strictEqual(changed, 0, changed + ' of 30 rejected devices were written in Google Admin anyway');
  assert.strictEqual(app.rows('Waiting').length, 0);
  const done = app.rows('Log').filter((l) => l.txId === r.txId && l.system === 'GAdmin' && l.result === 'done').length;
  assert.strictEqual(done, 0, 'no "done" row follows the "rejected" rows');
});

test('a rejected write that was already sent is logged as sent before the Reject reached it', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = npsWithCopy(app, 30);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  const g = app.ctx.Services.gadmin(), orig = g.patchDevices;
  g.patchDevices = function (items) {
    const answer = orig.call(this, items);
    if (!g.rejected_) { g.rejected_ = true; app.call('rejectWaiting', [list[0].serial]); } // the Reject lands after this call's writes
    return answer;
  };
  tickOnce(app);
  g.patchDevices = orig;
  const x = list[0].serial;
  assert.ok(app.rows('Log').some((l) => l.action === 'Reject Google Admin writes' && l.serial === x && l.result === 'rejected'), 'the Reject is logged');
  const own = app.rows('Log').filter((l) => l.txId === r.txId && l.serial === x && l.system === 'GAdmin');
  assert.ok(own.some((l) => l.field === 'write' && l.result === 'done' && /before the reject reached it/i.test(l['new'])), 'the write that was already on its way is said so: ' + JSON.stringify(own.map((l) => [l.field, l.result, l['new']])));
  assert.ok(!own.some((l) => l.result === 'waiting' && !own.some((m) => m.field === l.field && m.result !== 'waiting')), 'no waiting row is left without a result');
});
