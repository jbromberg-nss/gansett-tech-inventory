// The drain sends Google Admin patches 20 devices at a time, and between two chunks an admin may press Reject (or a technician change the
// device). Before each chunk it asks the Waiting tab again which devices are still wanted. This reads what was SENT (the fake Google Admin's
// own state), not only the final record, because the record ends up right either way: the next tick would write the device again.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const google = (app, serial) => Object.assign({ annotatedUser: '', annotatedLocation: '' }, app.ctx.Services.gadmin().getDevice(serial));

test('a device rejected after the drain planned its write, before its chunk goes out, is not written', () => {
  const app = runCopies(makeApp({ as: ADMIN })).district({ needApproval: 'no', bigRun: 5 });
  const inCopy = new Set(app.rows('GAdmin_Copy').filter((c) => /\(/.test(c.annotatedUser)).map((c) => c.serial));
  const list = app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, 30).map((d) => d.serial);
  assert.strictEqual(list.length, 30);
  const before = {};
  list.forEach((s) => { before[s] = google(app, s).annotatedUser; });
  assert.ok(app.call('runBulk', 'unassign', '', list.join(' ')).value.ok);
  assert.strictEqual(app.rows('Waiting').length, 30);
  const victim = list[25], first = list[0]; // the victim goes in the second chunk of 20
  // The Reject arrives when the drain has worked out its writes and is about to send the first chunk.
  const guard = app.ctx.GAdminQueue.guard_;
  let injected = false;
  app.ctx.GAdminQueue.guard_ = function (jobs, rejectsOnly) {
    if (rejectsOnly && !injected) {
      injected = true;
      const r = app.call('rejectWaiting', [victim]);
      assert.ok(r.value && r.value.ok, JSON.stringify(r));
    }
    return guard.apply(this, arguments);
  };
  app.ctx.GAdminQueue.drain({});
  app.ctx.GAdminQueue.guard_ = guard;
  assert.ok(injected, 'the drain asked before sending a chunk');
  assert.strictEqual(google(app, first).annotatedUser, '', 'the first device was written');
  assert.strictEqual(google(app, victim).annotatedUser, before[victim], 'the rejected device was not written');
  assert.ok(!app.rows('Waiting').some((w) => w.serial === victim), 'and its rows are gone');
});
