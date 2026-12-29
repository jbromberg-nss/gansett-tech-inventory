// Test helper: runs the Waiting queue's timed job to its end, the way the trigger's ticks would (T75). A change to more devices
// than the District setting "Big change from" allows saves the record at once and leaves its Google Admin writes in the Waiting
// tab; a test that looks at what Google Admin holds afterwards calls this first.
'use strict';

function drainQueue(app) {
  for (let i = 0; i < 60 && app.ctx.Jobs.running().length; i++) {
    const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
    if (!trig) break;
    app.call('jobTick', { triggerUid: trig.getUniqueId() });
  }
  return app;
}

module.exports = { drainQueue };
