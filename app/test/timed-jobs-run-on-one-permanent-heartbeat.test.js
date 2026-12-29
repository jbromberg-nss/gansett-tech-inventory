// Review 3, M2. Timed jobs used to hang on a chain of one-time triggers: a job started as the last run ended, a run that met a busy lock,
// a trigger that could not be made, all left a job nothing would run (and "running" for ten minutes). Now installTriggers makes ONE
// permanent trigger, jobTick every minute; starting a job only saves it, and the next heartbeat works it. Nothing in a run
// makes or removes a trigger, so nothing in a run can break the chain.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const TECH = 'astella@nssk12.org';
const heartbeats = (app) => app.gas.state.triggers.filter((t) => t.getHandlerFunction() === 'jobTick');

function setup(opts) {
  const app = makeApp(Object.assign({ as: TECH }, opts)).schools();
  let clock = Date.parse('2026-12-09T08:00:00Z');
  app.ctx.now_ = () => new Date(clock);
  const seen = [];
  app.ctx.Jobs.handlers.walk = (st) => { seen.push(st.cursor || 0); st.cursor = (st.cursor || 0) + 1; st.done = st.cursor >= 3; return st; };
  // one heartbeat, as Google would fire it (as the tool account; every call starts an execution: Gate.execute_)
  const beat = () => {
    const t = heartbeats(app)[0];
    const who = app.gas.state.active;
    app.as(app.gas.state.owner);
    const r = app.call('jobTick', { triggerUid: t.getUniqueId() });
    app.as(who);
    clock += 5 * 60 * 1000;
    return r;
  };
  return { app, seen, beat, advance: (ms) => { clock += ms; } };
}

test('installTriggers makes one permanent heartbeat every minute, and replaces what an older version left', () => {
  const { app } = setup({ heartbeat: false });
  assert.strictEqual(heartbeats(app).length, 0);
  app.ctx.ScriptApp.newTrigger('jobTick').timeBased().after(10000).create(); // a one-time trigger of the old chain
  const r = app.as(app.gas.state.owner).call('installTriggers');
  assert.ok(!r.error, r.error);
  assert.strictEqual(heartbeats(app).length, 1);
  assert.strictEqual(heartbeats(app)[0].everyMinutes, 1);
  assert.strictEqual(heartbeats(app)[0].afterMs, null, 'not a one-time trigger');
  app.as(app.gas.state.owner).call('installTriggers');
  assert.strictEqual(heartbeats(app).length, 1, 'running it again does not add a second');
  assert.deepStrictEqual(app.gas.state.triggers.map((t) => t.getHandlerFunction()).sort(), ['jobTick', 'nightly', 'weeklyWarranty']);
});

test('starting a job makes no trigger and a run makes none; the heartbeat that stands runs every job', () => {
  const { app, seen, beat } = setup();
  const before = heartbeats(app)[0];
  app.ctx.Jobs.start('walk', {});
  assert.deepStrictEqual(app.gas.state.triggers.map((t) => t.getUniqueId()), [before.getUniqueId()]);
  assert.ok(!beat().error);
  assert.deepStrictEqual(seen, [0, 1, 2]);
  assert.strictEqual(app.ctx.Jobs.load('walk').done, true);
  assert.deepStrictEqual(app.gas.state.triggers.map((t) => t.getUniqueId()), [before.getUniqueId()], 'the same one trigger after the run');
});

test('a job started while a run is ending is picked up by the next heartbeat', () => {
  const { app, seen, beat } = setup();
  const J = app.ctx.Jobs;
  J.start('walk', {});
  // the moment the run has seen "no job left": a technician presses Refresh
  const inner = J.releaseTick_;
  J.releaseTick_ = function () { app.as(TECH).call('refreshUsers'); app.as(app.gas.state.owner); return inner.call(J); };
  assert.ok(!beat().error);
  J.releaseTick_ = inner;
  assert.ok(J.live(J.load('copy-people')), 'the refresh was started');
  assert.ok(!beat().error);
  assert.ok(J.load('copy-people').chunks > 0, 'and the next heartbeat ran it');
  assert.ok(seen.length === 3);
});

test('a run that meets a busy lock does nothing, says nothing, and loses nothing: the next heartbeat runs the job', () => {
  const { app, seen, beat } = setup();
  app.ctx.Jobs.start('walk', {});
  app.gas.state.lockHeld = true; // another execution holds the script lock for ten seconds
  const r = beat();
  assert.ok(!r.error, 'a trigger run that fails sends the owner an error mail: ' + r.error);
  assert.deepStrictEqual(seen, []);
  assert.ok(app.ctx.Jobs.live(app.ctx.Jobs.load('walk')), 'the job is still waiting');
  app.gas.state.lockHeld = false;
  assert.ok(!beat().error);
  assert.deepStrictEqual(seen, [0, 1, 2]);
});

test('a second heartbeat beside a running run does nothing; a run that was killed holds nothing after 6 minutes', () => {
  const { app, seen, beat, advance } = setup();
  const J = app.ctx.Jobs;
  J.start('walk', {});
  let second = null;
  const outer = J.handlers.walk;
  J.handlers.walk = (st) => {
    if (!second) { // the next heartbeat fires while this chunk works
      const who = app.gas.state.active;
      app.as(app.gas.state.owner);
      second = app.call('jobTick', { triggerUid: heartbeats(app)[0].getUniqueId() });
      app.as(who);
    }
    return outer(st);
  };
  beat();
  assert.ok(!second.error, second.error);
  assert.deepStrictEqual(seen, [0, 1, 2], 'every chunk ran once, in order: nothing worked the job twice');
  // killed: the claim stands, then lapses
  J.handlers.walk = outer;
  seen.length = 0;
  J.start('walk', {});
  app.ctx.Settings.set(J.RUNNING_KEY, new Date(app.ctx.now_().getTime() + J.TICK_MAX_MS).toISOString());
  assert.ok(!beat().error);
  assert.deepStrictEqual(seen, [], 'nothing worked while the claim stood');
  advance(90 * 1000); // the claim ran out 6 minutes after it was made, 5 of them passed with the first heartbeat
  assert.ok(!beat().error);
  assert.deepStrictEqual(seen, [0, 1, 2]);
});

test('a cancel that comes in while a run is working stops the job at the next chunk', () => {
  const { app, seen, beat } = setup();
  const J = app.ctx.Jobs;
  J.start('walk', {});
  const outer = J.handlers.walk;
  J.handlers.walk = (st) => {
    if (!st.cursor) { const s = J.load('walk'); s.cancelled = true; app.gas.state.props['JOB:walk'] = JSON.stringify(s); } // another execution cancels
    return outer(st);
  };
  beat();
  assert.deepStrictEqual(seen, [0], 'one chunk, then the cancel was seen');
  assert.strictEqual(J.load('walk').cancelled, true);
});

test('Status says when the heartbeat is missing, and every timed job waits for it', () => {
  const { app } = setup({ heartbeat: false });
  app.as('sdomenicali@nssk12.org');
  let s = app.call('status').value;
  assert.deepStrictEqual({ installed: s.heartbeat.installed, minutes: s.heartbeat.minutes }, { installed: false, minutes: 1 });
  app.as(app.gas.state.owner).call('installTriggers');
  s = app.as('sdomenicali@nssk12.org').call('status').value;
  assert.strictEqual(s.heartbeat.installed, true);
});

test('Status shows when the timed jobs last ran another version of the page than the one asking (after a rollback, or between a push and a redeploy)', () => {
  const { app, beat } = setup();
  const J = app.ctx.Jobs;
  app.as('sdomenicali@nssk12.org');
  assert.strictEqual(app.call('status').value.builds.mixed, false, 'no timed run yet: nothing to compare');
  app.ctx.Copies.start('people'); // a heartbeat with no job to run ends at once and notes nothing
  beat();
  let b = app.call('status').value.builds;
  assert.ok(b.page && b.jobs === b.page && !b.mixed, 'the same code: ' + JSON.stringify(b));
  // the page now runs another version than the heartbeat last saw
  const id = app.ctx.Build.id;
  app.ctx.Build.id = () => 'ffffffffffffffff';
  b = app.call('status').value.builds;
  assert.strictEqual(b.mixed, true);
  app.ctx.Copies.start('people');
  beat(); // a run of that code notes it
  assert.strictEqual(app.call('status').value.builds.mixed, false);
  app.ctx.Build.id = id;
});
