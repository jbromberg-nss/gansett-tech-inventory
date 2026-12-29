// Round 2 architecture review B1. In Apps Script every google.script.run call and every trigger is a NEW execution that starts again
// from the code, so Core starts each one on the sample schools. One refactor (ae4ad8b) dropped the line that reads the Schools tab
// into Core, and for a while every call but the page itself ran on the samples: an unassigned Chromebook stayed in its class OU
// (the sample schools have no spare OU), and the nightly People copy worked out each person's school from the samples. Node keeps
// one context between calls, so nothing here could see it; app.newExecution() (app/local/app.js) runs the code again the way Apps
// Script starts every execution. These tests run each entry in such a fresh execution.
'use strict';

const assert = require('assert');
const { makeApp, publicFunctions, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const spareOu = (app) => app.ctx.Schools.list().find((s) => s.code === 'NPS').roleOus.spare;
const ousOf = (app) => JSON.stringify(app.ctx.Core.getSchools().map((s) => s.roleOus));

test('a page call that runs in its own execution works on the master record\'s schools: an unassigned Chromebook goes to its school\'s spare OU', () => {
  const app = makeApp({ as: ADMIN }).schools();
  runCopies(app);
  const want = spareOu(app);
  assert.ok(want, 'the F1 Schools tab gives NPS a spare OU');
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  const gdev = (s) => app.ctx.Services.gadmin().getDevice(s);
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && inCopy.has(x.serial) && gdev(x.serial) && gdev(x.serial).orgUnitPath !== want);
  app.newExecution();
  assert.strictEqual(app.ctx.Core.getSchools().find((s) => s.code === 'NPS').roleOus.spare, '', 'a new execution starts on the samples (what this test stands on)');
  const r = app.call('unassignDevice', d.serial, {});
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.strictEqual(gdev(d.serial).orgUnitPath, want, 'the call moved the Chromebook to the spare OU of the Schools tab');
});

test('a timed job, and the 2 a.m. nightly, run on the master record\'s schools too', () => {
  const app = makeApp({ as: ADMIN }).schools();
  const want = JSON.stringify(app.ctx.Schools.list().map((s) => s.roleOus));
  app.newExecution();
  app.ctx.Jobs.start('copy-pdqDevices', { name: 'pdqDevices' });
  app.newExecution(); // the trigger's run is a new execution
  let seen = null;
  const orig = app.ctx.Copies.chunk;
  app.ctx.Copies.chunk = function (s) { seen = ousOf(app); return orig.call(this, s); };
  const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  const r = app.as(app.gas.state.owner).call('jobTick', { triggerUid: trig.getUniqueId() });
  assert.ok(!r.error, r.error);
  assert.strictEqual(seen, want, 'jobTick ran on the master record\'s schools');
  // the nightly trigger
  app.newExecution();
  app.gas.state.triggers.push({ getUniqueId: () => 'n1', getHandlerFunction: () => 'nightly' });
  let nightly = null;
  app.ctx.Copies.startAll = function () { nightly = ousOf(app); };
  const n = app.call('nightly', { triggerUid: 'n1' });
  assert.ok(!n.error, n.error);
  assert.strictEqual(nightly, want, 'nightly ran on the master record\'s schools');
});

test('every public function, run in a fresh execution, reads the settings before anything else', () => {
  // The gate refuses somebody who is not signed in, after the settings were read: a function that reaches the gate (or its own work)
  // without them is one that skipped the one entry every execution passes through (execute_ in Gate.js).
  const app = makeApp({ as: '' }).schools();
  const names = publicFunctions(app.ctx);
  assert.ok(names.length > 100 && names.includes('doGet') && names.includes('jobTick') && names.includes('nightly'), 'the list of entries is the real one');
  const missed = [];
  for (const fn of names) {
    app.newExecution();
    let began = 0;
    const inner = app.ctx.beginExecution_;
    app.ctx.beginExecution_ = function () { began++; return inner.apply(this, arguments); };
    if (fn === 'doGet') app.ctx.doGet({ parameter: {} }); else app.call(fn, 'FXVM0SD', 'x');
    if (began !== 1) missed.push(fn + ' (' + began + ')');
    if (fn !== 'doGet') assert.strictEqual(ousOf(app), JSON.stringify(app.ctx.Schools.list().map((s) => s.roleOus)), fn + ' did not leave Core on the Schools tab');
  }
  assert.deepStrictEqual(missed, [], 'these functions did not start their execution once');
});

test('a person\'s school, worked out by the nightly People copy in its own execution, comes from the Schools tab', () => {
  const app = makeApp({ as: ADMIN }).schools();
  // Give the Transition OU a name the samples do not know: only a copy reading the tab can mark those students.
  const list = JSON.parse(JSON.stringify(app.ctx.Schools.list()));
  list.find((s) => s.code === 'NPS').transitionOu = '/NPS/Students/Moving On';
  app.ctx.Schools.writeTab(list);
  app.ctx.Services.gadmin().listUsers({ maxResults: 1 }); // opens the fake Google data
  const mem = app.ctx.FAKE_MEMORY_.gadminUsers;
  const key = mem.order.find((k) => /\/NPS\/Students\//.test(JSON.parse(mem.json[k]).orgUnitPath));
  const u = JSON.parse(mem.json[key]);
  u.orgUnitPath = '/NPS/Students/Moving On';
  mem.json[key] = JSON.stringify(u);
  app.newExecution();
  app.ctx.Copies.start('people');
  for (let i = 0; i < 30 && app.ctx.Jobs.running().length; i++) {
    app.newExecution(); // every tick is an execution of its own
    const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
    app.as(app.gas.state.owner).call('jobTick', { triggerUid: trig.getUniqueId() });
  }
  const p = app.rows('People').find((x) => x.email === String(u.primaryEmail).toLowerCase());
  assert.ok(p, 'the person is in People');
  assert.strictEqual(p.transition, 'yes', 'the Transition OU came from the Schools tab');
});
