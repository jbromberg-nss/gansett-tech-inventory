// Rules 89 and 92: the school calendar step's choice is any technician's, so any technician may undo their own; a calendar load has no
// Undo and says so (it used to say "every field has changed since").
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const NEXT = 'date,end,kind,name,school\n2027-09-08,,first-day,First day of school,\n2027-10-11,,no-school,Columbus Day,\n2027-11-24,2027-11-26,no-school,Thanksgiving recess,\n' +
  '2027-12-23,2028-01-03,no-school,Holiday recess,\n2028-02-21,2028-02-25,no-school,Winter break,\n2028-04-17,2028-04-21,no-school,Spring recess,\n2028-06-16,,last-day,Last day of school,\n';
const at = (app, iso) => { app.ctx.now_ = () => new Date(iso + 'T12:00:00Z'); return app; };
const lastTx = (app, field) => app.rows('Log').filter((x) => x.field === field).pop().txId;

test('a technician undoes their own skip of the calendar step', () => {
  const app = at(runCopies(makeApp({ as: TECH })), '2027-07-10');
  assert.ok(app.call('calendarStep', 'skip').value.ok);
  const tx = lastTx(app, 'summer step');
  const p = app.call('undoPreview', tx).value;
  assert.strictEqual(p.blocked, '', 'a technician made the choice, so a technician may undo it');
  assert.match(p.records[0].text, /not chosen again/);
  const r = app.call('undoTransaction', tx).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.rows('Summer_Steps').length, 0);
  assert.strictEqual(app.rows('Log').filter((x) => x.action === 'Undo School calendar step').length, 1);
});

test('an Undo of a skip that was changed since says so and changes nothing', () => {
  const app = at(runCopies(makeApp({ as: TECH })), '2027-07-10');
  app.call('calendarStep', 'skip');
  const tx = lastTx(app, 'summer step');
  app.call('calendarStep', '');
  const r = app.call('undoTransaction', tx).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /changed since/);
});

test('a calendar load has no Undo, and the message says to load the earlier file again', () => {
  const app = at(runCopies(makeApp({ as: TECH })), '2027-07-10');
  assert.ok(app.call('saveCalendar', NEXT).value.ok);
  const tx = lastTx(app, 'school calendar');
  assert.match(app.call('undoPreview', tx).value.blocked, /A calendar load has no Undo: load the earlier file again\./);
  const r = app.call('undoTransaction', tx).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /load the earlier file again/);
  assert.ok(app.rows('Calendar').length > 0, 'nothing was removed');
});

test('an admin\'s other summer checklist choices still need an admin to undo', () => {
  const app = at(runCopies(makeApp({ as: ADMIN })), '2027-09-02');
  assert.ok(app.call('summerStep', 'advanceGrades', 'hand', 'NES').value.ok);
  const tx = lastTx(app, 'summer step');
  assert.strictEqual(app.as(TECH).call('undoPreview', tx).value.blocked.indexOf('needs an admin') > 0, true);
});
