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
  return { app, seen, tick };
}

test('a job stops inside its time budget, saves its place and resumes', () => {
  const { app, seen, tick } = setup(100, 10, 60 * 1000); // 10 chunks of a minute each
  app.ctx.Jobs.start('walk', {});
  assert.strictEqual(app.gas.state.triggers.length, 1);
  tick();
  let s = app.ctx.Jobs.load('walk');
  assert.strictEqual(s.chunks, 5);           // 4.5-minute budget: chunks at 0,1,2,3,4 min
  assert.strictEqual(s.cursor, 50);
  assert.strictEqual(s.done, false);
  assert.strictEqual(app.gas.state.triggers.length, 1, 'next run scheduled');
  assert.strictEqual(app.gas.state.triggers[0].afterMs, 10000);
  tick();
  s = app.ctx.Jobs.load('walk');
  assert.strictEqual(s.done, true);
  assert.strictEqual(seen.length, 100);
  assert.deepStrictEqual(seen, Array.from({ length: 100 }, (_, i) => i), 'nothing repeated or skipped');
  assert.strictEqual(app.gas.state.triggers.length, 0, 'triggers cleaned up');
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
  assert.strictEqual(app.gas.state.triggers.length, 0);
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
