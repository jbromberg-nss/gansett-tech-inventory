// Rule 71, the two edges of the approval week. (1) The week is the first live run's day plus 7: on that last day a write still waits for an
// admin, on the day after it does not. (2) A device whose earlier write still waits (nobody approved or rejected it) keeps taking later
// changes behind that write after the week is over: nothing is sent to Google Admin for it, not even the one field the new change touches.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const at = (app, iso) => { app.ctx.now_ = () => new Date(iso + 'T15:00:00Z'); };
const calls = (app) => ['patchDevice', 'patchDevices', 'moveDevices', 'deprovisionDevices'].reduce((n, m) => n + app.ctx.FakeControl.callCount('gadmin', m), 0);
const google = (app, serial) => Object.assign({ annotatedUser: '', annotatedLocation: '', notes: '' }, app.ctx.Services.gadmin().getDevice(serial));

test('approval is still needed on the last day of the week, and not on the day after', () => {
  const app = makeApp({ as: ADMIN }).district({ needApproval: 'yes', liveFrom: '2026-12-01' });
  const need = (day) => { at(app, day); return app.ctx.GAdminQueue.approval().needed; };
  assert.strictEqual(need('2026-12-01'), true, 'the first live day');
  assert.strictEqual(need('2026-12-07'), true, 'the sixth day after');
  assert.strictEqual(need('2026-12-08'), true, 'the last day: the first live run plus 7');
  assert.strictEqual(need('2026-12-09'), false, 'the day after the last day');
  assert.strictEqual(app.ctx.GAdminQueue.approval().until, '2026-12-08');
});

test('a device that still waits for approval after the week takes a later edit behind it: nothing is sent for it', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  at(app, '2026-12-09');
  app.district({ needApproval: 'yes', liveFrom: '2026-12-09' });
  const inCopy = new Set(app.rows('GAdmin_Copy').filter((c) => /\(/.test(c.annotatedUser)).map((c) => c.serial));
  const list = app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, 30);
  assert.ok(app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value.ok);
  assert.ok(app.rows('Waiting').every((w) => w.approval === 'wait'));
  at(app, '2026-12-20'); // the week is over; nobody approved or rejected anything
  assert.strictEqual(app.ctx.Actions.writesOn(), true, 'a device with nothing waiting would be written at once now');
  const held = list[0].serial;
  const other = app.rows('Devices').find((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial) && !list.some((x) => x.serial === d.serial));
  app.ctx.FakeControl.resetCalls();
  const e = app.as(TECH).call('editDevice', held, { notes: 'sticker on lid' }, {}).value;
  assert.ok(e && e.ok, JSON.stringify(e));
  assert.strictEqual(calls(app), 0, 'nothing was sent to Google Admin for the held device');
  assert.ok(!/sticker on lid/.test(google(app, held).notes), 'its note did not reach Google Admin');
  assert.strictEqual(app.rows('Waiting').filter((w) => w.serial === held).length, 2, 'the edit waits behind the unassign');
  // a device with nothing waiting is written at once
  assert.ok(other, 'a device the bulk did not take');
  const o = app.call('editDevice', other.serial, { notes: 'sticker on lid' }, {}).value;
  assert.ok(o && o.ok, JSON.stringify(o));
  assert.match(google(app, other.serial).notes, /sticker on lid/, 'a device with nothing waiting is written at once');
});
