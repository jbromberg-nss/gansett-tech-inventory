// Undo puts a device's person, role and number back together or not at all (ADR-0005 rules 17, 39, 54, 55): an assigned device has
// a user and no number, a loaner has a number and no user. Putting back only the field that was not changed since would hand a
// spare a loaner's number, number an assigned device, or lend a loaner to a person. Two checks in the undo rules stand behind it:
// a user needs the Assigned role, and a number needs a numbered role.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const TECH = 'astella@nssk12.org';

function fresh() {
  const app = makeApp({ as: TECH });
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.people = () => Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  return app;
}
const loaner = (app) => app.rows('Devices').find((d) => d.role === 'library loaner' && d.number && !d.person);
const studentAt = (app, school) => app.rows('People').find((p) => p.role === 'student' && p.suspended !== 'yes' && p.school === school);
const plain = (x) => JSON.parse(JSON.stringify(x));

test('Undo of an Assign, after an Unassign, leaves the spare without the loaner number', () => {
  const app = fresh();
  const l = loaner(app), kid = studentAt(app, l.school);
  const a = app.call('assignDevice', l.serial, kid.email, { personalOk: true, schoolMove: 'keep' }).value;
  assert.ok(a.ok, JSON.stringify(a));
  app.tick();
  assert.ok(app.call('unassignDevice', l.serial, {}).value.ok);
  app.tick();
  const before = plain(app.dev(l.serial));
  const pre = app.call('undoPreview', a.txId).value;
  assert.deepStrictEqual(plain(pre.refused), [], 'a field changed since is left alone, not a refusal');
  const it = pre.devices[0];
  assert.deepStrictEqual(plain(it.back), [], 'nothing of the person, role and number group goes back');
  assert.deepStrictEqual(plain(it.skipped).filter((s) => ['person', 'role', 'number'].includes(s.field)).map((s) => s.field).sort(), ['number', 'person', 'role']);
  app.call('undoTransaction', a.txId);
  const now = app.dev(l.serial);
  assert.deepStrictEqual([now.role, now.number, now.person], [before.role, before.number, before.person]);
  assert.strictEqual(now.number, '', 'the spare holds no loaner number');
});

test('Undo of Change role loaner to spare, after an Assign, leaves the assigned device without a number', () => {
  const app = fresh();
  const l = loaner(app), kid = studentAt(app, l.school);
  const c = app.call('setRole', l.serial, 'spare', '', {}).value;
  assert.ok(c.ok, JSON.stringify(c));
  app.tick();
  assert.ok(app.call('assignDevice', l.serial, kid.email, { schoolMove: 'keep' }).value.ok);
  app.tick();
  app.call('undoTransaction', c.txId);
  const now = app.dev(l.serial);
  assert.deepStrictEqual([now.role, now.number, now.person], ['assigned', '', kid.email]);
});

test('Undo of an Unassign, after Change role to library loaner, does not lend the loaner to the person', () => {
  const app = fresh();
  const P = app.people();
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && x.person && P[x.person].suspended !== 'yes' && x.school === 'NPS');
  const u = app.call('unassignDevice', d.serial, {}).value;
  assert.ok(u.ok);
  app.tick();
  const c = app.call('setRole', d.serial, 'library loaner', '', {}).value;
  assert.ok(c.ok, JSON.stringify(c));
  app.tick();
  const pre = app.call('undoPreview', u.txId).value;
  assert.deepStrictEqual(plain(pre.refused), []);
  app.call('undoTransaction', u.txId);
  const now = app.dev(d.serial);
  assert.deepStrictEqual([now.role, now.person], ['library loaner', ''], 'a loaner with a user would be a loan, which the tool never makes');
});

test('an Undo that still has all three fields to put back puts them back together', () => {
  const app = fresh();
  const l = loaner(app), kid = studentAt(app, l.school);
  const a = app.call('assignDevice', l.serial, kid.email, { personalOk: true, schoolMove: 'keep' }).value;
  assert.ok(a.ok);
  app.tick();
  const u = app.call('undoTransaction', a.txId).value;
  assert.ok(u.ok, JSON.stringify(u));
  const now = app.dev(l.serial);
  assert.deepStrictEqual([now.role, now.number, now.person], [l.role, l.number, '']);
});

test('the undo rules refuse a user on a device that is not assigned and a number on a role without numbers', () => {
  const app = fresh();
  const Plan = app.ctx.Plan;
  const rules = { isPerson: () => true, needsRoom: () => '', isSchool: () => true };
  const cur = (o) => ({ S1: Object.assign({ serial: 'S1', school: 'NPS', role: 'spare', number: '', person: '', room: '' }, o) });
  const log = (field, old, nw) => [{ system: 'Record', serial: 'S1', field, old, 'new': nw, tech: 'x', when: '2026-12-01T10:00:00Z' }];
  // a user would go back onto a library loaner (nothing else in the Log says the role changed)
  let plan = Plan.undoPlan(log('person', 'kid@nssk12.org', ''), [], cur({ role: 'library loaner', number: 'L1' }), [], '', rules);
  assert.deepStrictEqual(plain(Plan.undoRefusals(plan).map((r) => [r.serial, r.field, r.why])), [['S1', 'person', 'loan']]);
  // a number would go back onto a spare
  plan = Plan.undoPlan(log('number', 'L1', ''), [], cur({ role: 'spare' }), [], '', rules);
  assert.deepStrictEqual(plain(Plan.undoRefusals(plan).map((r) => [r.serial, r.field, r.why])), [['S1', 'number', 'unnumbered']]);
  // the same number back onto a library loaner is fine
  plan = Plan.undoPlan(log('number', 'L1', ''), [], cur({ role: 'library loaner' }), [], '', rules);
  assert.deepStrictEqual(plain(plan.devices[0].back.map((b) => b.field)), ['number']);
  assert.deepStrictEqual(plain(Plan.undoRefusals(plan)), []);
});

test('Undo of an Unassign goes ahead for a person whose account is suspended now, and the preview says they are suspended (decision D17)', () => {
  const app = fresh();
  const P = app.people();
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && x.school === 'NPS' && P[x.person] && P[x.person].role === 'student' && P[x.person].suspended !== 'yes');
  const who = d.person;
  const un = app.call('unassignDevice', d.serial, {}).value;
  assert.ok(un.ok, JSON.stringify(un));
  app.tick();
  const row = app.ctx.Store.read('People').find((p) => p.email === who);
  app.ctx.Store.commit({ updates: [{ tab: 'People', row: row._row, record: Object.assign({}, row, { suspended: 'yes' }) }] });
  const pre = app.call('undoPreview', un.txId).value;
  assert.deepStrictEqual(plain(pre.refused), []);
  assert.deepStrictEqual(plain(pre.suspended).map((x) => [x.serial, x.email]), [[d.serial, who]]);
  assert.ok(app.call('undoTransaction', un.txId).value.ok, 'the Undo restores them anyway');
  assert.strictEqual(app.dev(d.serial).person, who);
});
