// An Undo moves a Chromebook back to the OU the change moved it from, even when the record alone names no OU for it now (the school's box for
// the old role is blank). The device page writes that at once; a big run's Undo goes through the Waiting queue and its drain, which must
// keep the same instruction (the row remembers it). roleous.test.js has the single-device case.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const REPAIR = '/NPS/Students/Repair Loaners';
const SPARES = '/NPS/Students/Spares';

test('Undo of a queued role change moves the devices back to the OU they came from, though their old role has no OU set now', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.schools();
  app.district({ bigRun: 1 }); // two devices are a big run: the changes and the Undo both go through the queue
  const g = app.ctx.Services.gadmin(), ou = (s) => g.getDevice(s).orgUnitPath;
  const loaners = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'repair loaner' && g.getDevice(d.serial)).slice(0, 2);
  assert.strictEqual(loaners.length, 2, 'two NPS repair loaners in Google Admin (F1)');
  loaners.forEach((d) => assert.strictEqual(ou(d.serial), REPAIR));
  // the admin blanks the repair loaner box
  const schools = app.call('schoolsState').value.schools;
  schools.find((s) => s.code === 'NPS').roleOus['repair loaner'] = '';
  assert.ok(app.call('saveSchools', schools).value);
  const serials = loaners.map((d) => d.serial);
  const r = app.call('runBulk', 'role', 'spare', serials.join(' '), {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(app.rows('Waiting').length > 0, 'it went through the queue');
  drainQueue(app);
  serials.forEach((s) => assert.strictEqual(ou(s), SPARES, 'moved to the spare OU'));
  const u = app.call('undoTransaction', r.txId, '').value;
  assert.ok(u.ok, JSON.stringify(u));
  drainQueue(app);
  assert.deepStrictEqual(app.rows('Devices').filter((d) => serials.includes(d.serial)).map((d) => d.role), ['repair loaner', 'repair loaner']);
  serials.forEach((s) => assert.strictEqual(ou(s), REPAIR, s + ' is back where it was, though the record alone names no OU for it'));
});
