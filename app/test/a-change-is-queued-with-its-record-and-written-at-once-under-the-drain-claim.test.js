// One path (ADR-0004): every change commits the record, its Log rows and its Waiting rows together, then writes its own devices at once, in the
// same call, under the claim the timed drain takes. Whatever happens after the record is saved, the write is in the queue; a device the claim
// or the switch keeps from being written waits there and the answer says so; the Log says what happened to each write.
'use strict';

const assert = require('assert');
const { fresh, assigned, refuse } = require('./writes-helpers');

const APPROVAL = { needApproval: 'yes', liveFrom: '2026-12-08' };

test('a small change writes at once, leaves no Waiting row, logs "waiting" from the save and then what Google Admin took, and says so', () => {
  const app = fresh();
  const d = assigned(app)[0];
  const r = app.ok('unassignDevice', d.serial, {});
  assert.strictEqual(r.devices[0].gadmin, 'done');
  assert.strictEqual(app.waiting().length, 0);
  const g = app.log(d.serial).filter((l) => l.system === 'GAdmin' && l.field === 'annotatedUser');
  assert.deepStrictEqual(g.map((l) => l.result), ['waiting', 'done'], 'the waiting row is saved with the change, the result row follows it');
  assert.ok(app.log(d.serial).some((l) => l.system === 'GAdmin' && l.field === 'annotatedUser' && l.result === 'done'));
  assert.strictEqual(app.google(d.serial).annotatedUser, '');
});

test('a notes edit saved in the approval week is in the queue whatever happens after the record is saved', () => {
  const app = fresh(APPROVAL);
  const d = assigned(app)[0];
  let n = 0; // the second save of this call is refused by the Sheets API (or the execution ends before it)
  app.starts.push((a) => { const commit = a.ctx.Store.commit; a.ctx.Store.commit = function (c) { if (++n === 2) throw new Error('Service Spreadsheets failed'); return commit.call(this, c); }; });
  app.call('editDevice', d.serial, { notes: 'Hinge cracked, keep' }, {});
  app.starts.length = 0;
  assert.strictEqual(app.dev(d.serial).notes, 'Hinge cracked, keep', 'the record has the notes');
  assert.strictEqual(app.waiting(d.serial).length, 1, 'and so does the queue: both were saved in the first commit');
});

test('while Google Admin is down the tool switches writes off after five, and the changes after that are queued too', () => {
  const app = fresh({ alertEmails: 'alerts1@nssk12.org' });
  const list = assigned(app, 8);
  app.fail('getDevice', 'timeout', 5);
  const said = [];
  list.forEach((d) => { said.push(app.ok('unassignDevice', d.serial, {}).message); app.tick(); });
  const w = app.ctx.Actions.writes();
  assert.ok(!w.on && w.by === 'the tool', 'switched off after five');
  assert.strictEqual(app.waiting().length, 8, 'every device is in the queue: the first five failed their read, the last three were never sent');
  assert.match(said[0], /may not have taken .* stay in the queue|stays in the queue/);
  assert.match(said[7], /writes are off/);
  app.ok('setGAdminWrites', true, '');
  app.drain();
  list.forEach((d) => assert.strictEqual(app.google(d.serial).orgUnitPath, '/NPS/Students/Spares', d.serial));
  assert.strictEqual(app.waiting().length, 0);
});

test('a small run stops sending when its failures switch writes off', () => {
  const app = fresh();
  const list = assigned(app, 12);
  refuse(app, list.map((d) => d.serial), 403);
  app.ok('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
  const tried = new Set(app.rows('Log').filter((l) => l.system === 'GAdmin' && l.result === 'refused').map((l) => l.serial)).size;
  assert.ok(!app.ctx.Actions.writes().on);
  assert.strictEqual(tried, 5, tried + ' devices were sent; writes went off after 5');
  assert.strictEqual(app.waiting().length, 12, 'all of them wait: five failed, seven were not sent');
});

test('when another run holds the claim, a small change waits in the queue, says so, and is written by the next run', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.starts.push((a) => { a.ctx.Settings.set('GADMIN_DRAINING', a.ctx.now_().toISOString()); }); // a drain is at work
  const r = app.ok('unassignDevice', d.serial, {});
  app.starts.length = 0;
  assert.strictEqual(r.devices[0].gadmin, 'waiting');
  assert.match(r.message, /busy with another run: this change waits in the queue/);
  assert.strictEqual(app.waiting(d.serial).length, 1);
  assert.ok(app.log(d.serial).some((l) => l.system === 'GAdmin' && l.result === 'waiting'), 'the Log says it waits');
  assert.ok(/@/.test(app.google(d.serial).annotatedUser), 'Google Admin still has the old user');
  app.ctx.Settings.set('GADMIN_DRAINING', '');
  app.drain();
  app.ok('catchUpGAdmin');
  assert.strictEqual(app.waiting().length, 0);
  assert.strictEqual(app.google(d.serial).annotatedUser, '');
});

test('a write Google Admin refuses stays queued with its reason and is written when Google Admin takes it', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.fail('patchDevices', 400);
  const r = app.ok('unassignDevice', d.serial, {});
  assert.strictEqual(r.devices[0].gadmin, 'refused');
  assert.match(r.message, /stays in the queue .* tried again tonight/);
  assert.strictEqual(app.waiting(d.serial).length, 1);
  assert.match(app.waiting(d.serial)[0].error, /refused/i);
  app.ok('catchUpGAdmin');
  assert.strictEqual(app.waiting().length, 0);
  assert.strictEqual(app.google(d.serial).annotatedUser, '');
});

test('four changes of one device leave the same history whether they were written at once or waited', () => {
  const story = (district, approve) => {
    const app = fresh(Object.assign({ failStop: '100000' }, district));
    const x = assigned(app, 1)[0].serial, owner = app.dev(x).person;
    [['unassignDevice', x, {}], ['assignDevice', x, owner, { schoolMove: 'keep', personalOk: true, suspendedOk: true }], ['unassignDevice', x, {}],
      ['assignDevice', x, owner, { schoolMove: 'keep', personalOk: true, suspendedOk: true }]].forEach((a) => { app.ok(...a); app.tick(); });
    if (approve) app.ok('approveWaiting', [x]);
    app.drain();
    return app.ctx.Plan.parseHistory(app.google(x).notes);
  };
  assert.strictEqual(story(APPROVAL, true).length, story({}, false).length);
});

test('a small Advance grades run is queued as a grade-only write: a user text typed by hand meanwhile stays', () => {
  const run = (bigRun) => {
    const app = fresh(Object.assign({}, APPROVAL, { bigRun: String(bigRun) }));
    const list = assigned(app, 3).map((d) => ({ serial: d.serial, person: d.person }));
    list.forEach((r) => {
      const p = app.ctx.Actions.person(app.rows('People').find((x) => x.email === r.person));
      app.g().patchDevice(r.serial, { annotatedUser: app.ctx.Core.annotatedUser(p).replace(/\([^)]*\)/, '(1)') }); // last year's grade
    });
    app.night();
    app.newExecution();
    assert.ok(app.ctx.SummerWrite.runAdvance_({ email: 'sdomenicali@nssk12.org', admin: true }, 'Summer: Advance grades, NPS', list).ok);
    app.g().patchDevice(list[0].serial, { annotatedUser: 'Art room cart' });
    app.night();
    app.ok('approveWaiting', list.map((r) => r.serial));
    app.drain();
    return app.google(list[0].serial).annotatedUser;
  };
  assert.strictEqual(run(1), 'Art room cart', 'queued by a big run');
  assert.strictEqual(run(25), 'Art room cart', 'queued by a small run');
});
