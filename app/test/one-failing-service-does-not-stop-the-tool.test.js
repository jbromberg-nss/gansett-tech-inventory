// Review 3, m1: the code answered a failing Script Property read or a failing Sheets write with a plain message, but a CacheService that
// errored stopped every page load, call and timed job (the settings are read through it first), and a values.batchGet refused with 429 was
// not tried again as a write is.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const fail = (msg, code) => { const e = new Error(msg); if (code) e.details = { code }; throw e; };

test('a cache that errors does not stop the page: the settings tabs are read instead', () => {
  const app = runCopies(makeApp({ as: ADMIN })), inner = app.ctx.CacheService.getScriptCache;
  app.ctx.CacheService.getScriptCache = () => Object.assign(inner(), { get: () => fail('Service error: Cache'), put: () => fail('Service error: Cache') });
  app.newExecution();
  const r = app.call('searchList', '');
  assert.ok(!r.error, r.error);
  app.newExecution();
  assert.match(app.ctx.doGet({ parameter: {} }).getContent(), /<html|<!DOCTYPE/i);
  assert.ok(!app.as(app.gas.state.owner).call('jobTick', { triggerUid: app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick').getUniqueId() }).error);
});

test('a Log read refused with 429 once is tried again, as a write is', () => {
  const app = runCopies(makeApp({ as: ADMIN })), serial = app.rows('Devices').find((d) => d.role === 'assigned').serial;
  assert.ok(!app.call('setDeviceNotes', serial, 'one').error);
  const V = app.ctx.Sheets.Spreadsheets.Values, inner = V.batchGet;
  let refuse = 1, asked = 0;
  V.batchGet = (id, args) => (asked++, refuse-- > 0 ? fail("Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute per user'", 429) : inner(id, args));
  app.newExecution();
  const r = app.call('devicePage', serial);
  assert.ok(!r.error, r.error);
  assert.ok(asked >= 2, 'it was refused once and then asked again');
  assert.ok(app.gas.state.slept.length > 0, 'after a wait');
});

test('a read that fails for another reason is not hidden', () => {
  const app = runCopies(makeApp({ as: ADMIN })), serial = app.rows('Devices').find((d) => d.role === 'assigned').serial;
  assert.ok(!app.call('setDeviceNotes', serial, 'one').error);
  const V = app.ctx.Sheets.Spreadsheets.Values, inner = V.batchGet;
  V.batchGet = () => fail('Something else broke');
  app.newExecution();
  assert.ok(app.call('devicePage', serial).error);
  V.batchGet = inner;
});
