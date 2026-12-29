// Chunked timed jobs that save their place.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

// A job that walks 0..total-1 in chunks of `size`, each chunk "taking" `ms`.
function setup(total, size, ms) {
  const app = makeApp({ seed: false });
  let clock = Date.parse('2026-12-09T08:00:00Z');
  app.ctx.now_ = () => new Date(clock);
  const seen = [];
  app.ctx.Jobs.handlers.walk = (state) => {
    const from = state.cursor || 0;
    for (let i = from; i < Math.min(from + size, total); i++) seen.push(i);
    clock += ms;
    state.cursor = Math.min(from + size, total);
    state.done = state.cursor >= total;
    return state;
  };
  const tick = () => {
    const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
    return app.call('jobTick', { triggerUid: trig.getUniqueId() });
  };
  return { app, seen, tick, advance: (ms) => { clock += ms; } };
}

test('a job stops inside its time budget, saves its place and resumes', () => {
  const { app, seen, tick } = setup(100, 10, 60 * 1000); // 10 chunks of a minute each
  app.ctx.Jobs.start('walk', {});
  assert.strictEqual(app.gas.state.triggers.length, 1, 'only the heartbeat: starting a job makes no trigger');
  tick();
  let s = app.ctx.Jobs.load('walk');
  // A chunk starts only while 90 seconds of the 4.5-minute budget remain, so a slow chunk still ends before Google's 6-minute kill.
  assert.strictEqual(s.chunks, 3);           // chunks at 0, 1 and 2 minutes; the one at 3 minutes would leave 90 seconds
  assert.strictEqual(s.cursor, 30);
  assert.strictEqual(s.done, false);
  assert.strictEqual(app.gas.state.triggers.length, 1, 'the heartbeat stands; the next heartbeat carries on');
  for (let i = 0; i < 6 && !app.ctx.Jobs.load('walk').done; i++) tick();
  s = app.ctx.Jobs.load('walk');
  assert.strictEqual(s.done, true);
  assert.strictEqual(seen.length, 100);
  assert.deepStrictEqual(seen, Array.from({ length: 100 }, (_, i) => i), 'nothing repeated or skipped');
  assert.strictEqual(app.gas.state.triggers.length, 1, 'the heartbeat is permanent');
});

test('a job cannot start twice, and cancel stops it', () => {
  const { app, tick } = setup(100, 10, 60 * 1000);
  app.ctx.Jobs.start('walk', {});
  assert.throws(() => app.ctx.Jobs.start('walk', {}), /already running/);
  app.as('sdomenicali@nssk12.org').seed();
  app.as('sdomenicali@nssk12.org');
  assert.strictEqual(app.call('jobCancel', 'walk').value.cancelled, true);
  tick();
  assert.strictEqual(app.ctx.Jobs.load('walk').chunks, 0);
});

test('a failing chunk stops the job and logs identity-free', () => {
  const { app, tick } = setup(10, 5, 1000);
  app.ctx.Jobs.handlers.walk = () => { throw new Error('GAdmin 500 while moving mchilton33@nssk12.org'); };
  app.ctx.Jobs.start('walk', {});
  tick();
  const s = app.ctx.Jobs.load('walk');
  assert.strictEqual(s.failed, true);
  assert.strictEqual(s.error, 'GAdmin 500 while moving [email]');
});

// --- a run that is killed (review H1) ----------------------------------------------------------------------------

test('a job nothing has saved for 10 minutes is dead: it is not running, a new start replaces it, and tick leaves it alone', () => {
  const { app, tick, advance } = setup(100, 10, 60 * 1000);
  const J = app.ctx.Jobs;
  J.start('walk', {});
  assert.strictEqual(J.running().length, 1);
  advance(9 * 60 * 1000);
  assert.strictEqual(J.running().length, 1, 'nine minutes of silence is still a job waiting for its trigger');
  assert.throws(() => J.start('walk', {}), /already running/);
  advance(2 * 60 * 1000);
  assert.strictEqual(J.running().length, 0, 'eleven minutes: the run that held it was killed');
  const again = J.start('walk', {});
  assert.strictEqual(again.chunks, 0, 'a fresh job, not a second copy of the old one');
  assert.strictEqual(J.running().length, 1);
  tick();
  assert.ok(J.load('walk').chunks > 0);
});

test('a dead job does not hold up the nightly copy or the refresh: the copy starts again and the page says the user list is not refreshing', () => {
  const app = makeApp({ as: 'astella@nssk12.org' });
  let clock = Date.parse('2026-12-09T20:00:00Z');
  app.ctx.now_ = () => new Date(clock);
  app.ctx.Jobs.start('copy-people', { name: 'people' });
  assert.strictEqual(app.call('usersStatus').value.running, true);
  clock += 11 * 60 * 1000; // killed by the time limit mid-chunk: nothing saved since
  assert.strictEqual(app.call('usersStatus').value.running, false);
  assert.strictEqual(app.ctx.Copies.status('people').state, 'never');
  const r = app.call('refreshUsers').value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.match(r.message, /^Refreshing the user list/);
  assert.strictEqual(app.ctx.Jobs.running().length, 1);
});

test('a second press of "Refresh the user list" that races the first says it is already refreshing, not "That job is already running."', () => {
  const app = makeApp({ as: 'astella@nssk12.org' });
  app.ctx.Jobs.start('copy-people', { name: 'people' }); // the first press started it ...
  const orig = app.ctx.Copies.status;
  app.ctx.Copies.status = (n) => Object.assign(orig(n), { state: 'ok' }); // ... after the second press read "not running"
  const r = app.call('refreshUsers');
  assert.ok(!r.error, r.error);
  assert.strictEqual(r.value.running, true);
  assert.strictEqual(r.value.message, 'The user list is already refreshing.');
});
