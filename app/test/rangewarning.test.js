// Rule 65: a full number range goes on above it, so a device always has a number, and the technician is told every
// time the numbers go past the range, and by how much. A warning, never a refusal.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';
const LOANER = 'library loaner';

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(as || ADMIN);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}
function setRanges(app, code, ranges) {
  const was = app.gas.state.active;
  app.as(ADMIN);
  const list = app.call('schoolsState').value.schools;
  const s = list.find((x) => x.code === code);
  s.ranges = Object.assign({}, s.ranges);
  Object.keys(ranges).forEach((r) => { s.ranges[r] = { from: ranges[r][0], to: ranges[r][1] }; });
  const out = app.call('saveSchools', list);
  app.as(was);
  assert.ok(!out.error, out.error);
}
const add = (app, serial, role, number, school) => app.call('addDevice', { serial, school: school || 'NES', role, number: number || '', model: 'Chromebook 3110' }).value;
// NES library loaners run L1 to L2 and both are taken.
function fullRange(app) {
  setRanges(app, 'NES', { [LOANER]: [1, 2], 'lab station': [1, 24] });
  assert.strictEqual(add(app, 'FXRNG0001', LOANER, 'L1').ok, true);
  assert.strictEqual(add(app, 'FXRNG0002', LOANER, 'L2').ok, true);
}
const NOTE3 = 'NES library loaners run L1 to L2; L3 is 1 beyond the end (the range is unchanged).';

test('Plan.rangeNotes: how far past the range, one line for each school, role and side; nothing inside, with no range, or for a kiosk', () => {
  const app = fresh();
  setRanges(app, 'NES', { 'lab station': [1, 24], [LOANER]: [3, 5] });
  const P = app.ctx.Plan;
  const one = (role, school, number) => P.rangeNote(role, school, number);
  assert.strictEqual(one('lab station', 'NES', 'S25'), 'NES lab stations run S1 to S24; S25 is 1 beyond the end (the range is unchanged).');
  assert.strictEqual(one('lab station', 'NES', 'S027'), 'NES lab stations run S1 to S24; S27 is 3 beyond the end (the range is unchanged).');
  assert.strictEqual(one(LOANER, 'NES', 'L1'), 'NES library loaners run L3 to L5; L1 is 2 before the start (the range is unchanged).');
  assert.strictEqual(one('lab station', 'NES', 'S24'), '');
  assert.strictEqual(one(LOANER, 'NES', 'L3'), '');
  assert.strictEqual(one('repair loaner', 'NES', 'R99'), '', 'no range for the role at this school');
  assert.strictEqual(one(LOANER, 'NPS', 'L99'), '', 'another school with no range');
  assert.strictEqual(one('kiosk', 'NES', 'K-HALL'), '');
  assert.strictEqual(one('spare', 'NES', 'L99'), '');
  const many = P.rangeNotes([{ role: 'lab station', school: 'NES', number: 'S27' }, { role: 'lab station', school: 'NES', number: 'S25' }, { role: 'lab station', school: 'NES', number: 'S26' }, { role: LOANER, school: 'NES', number: 'L6' }]);
  assert.deepStrictEqual(Array.from(many), [
    'NES lab stations run S1 to S24; these 3 are S25, S26, S27, up to 3 beyond the end (the range is unchanged).',
    'NES library loaners run L3 to L5; L6 is 1 beyond the end (the range is unchanged).'
  ]);
});

test('Add: a number that goes past the range is saved and the result says how far; one inside the range says nothing', () => {
  const app = fresh();
  fullRange(app);
  const inside = add(app, 'FXRNG0010', 'lab station', '');
  assert.strictEqual(inside.ok, true);
  assert.ok(!inside.rangeLines, 'S1 is inside S1 to S24');
  const r = add(app, 'FXRNG0011', LOANER, ''); // the range is full: L3
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev('FXRNG0011').number, 'L3');
  assert.deepStrictEqual(r.rangeLines, [NOTE3]);
  assert.ok(r.message.includes(NOTE3), r.message);
  const typed = add(app, 'FXRNG0012', LOANER, 'L9');
  assert.strictEqual(typed.ok, true);
  assert.deepStrictEqual(typed.rangeLines, ['NES library loaners run L1 to L2; L9 is 7 beyond the end (the range is unchanged).']);
});

test('Change role to a numbered role and Number…: a number past the range is saved with the warning', () => {
  const app = fresh();
  fullRange(app);
  add(app, 'FXRNG0020', 'spare', '');
  const r = app.call('setRole', 'FXRNG0020', LOANER, '', {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev('FXRNG0020').number, 'L3');
  assert.deepStrictEqual(r.rangeLines, [NOTE3]);
  assert.ok(r.message.includes(NOTE3));
  const n = app.call('setNumber', 'FXRNG0020', 'L5', {}).value;
  assert.strictEqual(n.ok, true);
  assert.match(n.rangeLines[0], /L5 is 3 beyond the end \(the range is unchanged\)/);
  const back = app.call('setNumber', 'FXRNG0020', 'L2', { move: true }).value; // inside the range: nothing to say
  assert.strictEqual(back.ok, true);
  assert.ok(!back.rangeLines);
});

test('Bulk Change role: each row and the preview say how far the range goes; the run result says it too', () => {
  const app = fresh();
  fullRange(app);
  ['FXRNG0030', 'FXRNG0031', 'FXRNG0032'].forEach((s) => add(app, s, 'spare', ''));
  const text = 'FXRNG0030 FXRNG0031 FXRNG0032';
  const p = app.call('previewBulk', 'role', LOANER, text).value;
  assert.deepStrictEqual(p.rows.map((r) => r.range), [
    NOTE3, 'NES library loaners run L1 to L2; L4 is 2 beyond the end (the range is unchanged).',
    'NES library loaners run L1 to L2; L5 is 3 beyond the end (the range is unchanged).']);
  assert.deepStrictEqual(p.rangeLines, ['NES library loaners run L1 to L2; these 3 are L3, L4, L5, up to 3 beyond the end (the range is unchanged).']);
  const r = app.call('runBulk', 'role', LOANER, text, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(r.rangeLines, p.rangeLines);
  assert.ok(r.message.includes(p.rangeLines[0]));
  assert.deepStrictEqual(['FXRNG0030', 'FXRNG0031', 'FXRNG0032'].map((s) => app.dev(s).number), ['L3', 'L4', 'L5']);
  // a preview inside the range has no lines
  setRanges(app, 'NES', { [LOANER]: [1, 40] });
  assert.deepStrictEqual(app.call('previewBulk', 'role', 'lab station', 'FXRNG0030').value.rangeLines, []);
});

test('Devices import: each row and the review say how far the range goes, the run summary says it, and the file is still imported', () => {
  const app = fresh();
  fullRange(app);
  const good = ['Serial,Model,School,Role,Number', 'FXRNG0040,Chromebook 3110,NES,library loaner,', 'FXRNG0041,Chromebook 3110,NES,library loaner,', 'FXRNG0042,Chromebook 3110,NES,lab station,S2'].join('\r\n');
  const p = app.call('previewImport', good, 'devices', {}).value;
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['new', 'new', 'new']);
  assert.strictEqual(p.rows[0].range, NOTE3);
  assert.match(p.rows[1].range, /L4 is 2 beyond the end \(the range is unchanged\)/);
  assert.ok(!p.rows[2].range, 'S2 is inside S1 to S24');
  assert.deepStrictEqual(p.rangeLines, ['NES library loaners run L1 to L2; these 2 are L3, L4, up to 2 beyond the end (the range is unchanged).']);
  const r = app.call('runImport', good, 'devices', {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(r.message.startsWith('Imported 3 devices. NES library loaners run L1 to L2; these 2 are L3, L4'), r.message);
  assert.deepStrictEqual(r.rangeLines, p.rangeLines);
  assert.deepStrictEqual([app.dev('FXRNG0040').number, app.dev('FXRNG0041').number], ['L3', 'L4']);
});

test('Edit school renumbering and Bulk Change school: the new number past the school\'s range is said before and after', () => {
  const app = fresh();
  setRanges(app, 'NES', { [LOANER]: [50, 51] }); // NES numbers its library loaners L50 and L51, both taken
  assert.strictEqual(add(app, 'FXRNG0001', LOANER, 'L50').ok, true);
  assert.strictEqual(add(app, 'FXRNG0002', LOANER, 'L51').ok, true);
  put(app, { serial: 'FXRNG0050', school: 'NPS', role: LOANER, number: 'L50', model: 'Chromebook 3110' });
  put(app, { serial: 'FXRNG0051', school: 'NPS', role: LOANER, number: 'L51', model: 'Chromebook 3110' });
  const note = 'NES library loaners run L50 to L51; L52 is 1 beyond the end (the range is unchanged).';
  app.as(TECH);
  const ask = app.call('editDevice', 'FXRNG0050', { school: 'NES' }, {}).value; // NES holds L50: it would become L52
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.numberMove.to, 'L52');
  assert.strictEqual(ask.numberMove.range, note);
  assert.ok(ask.message.includes(note));
  const done = app.call('editDevice', 'FXRNG0050', { school: 'NES' }, { numberOk: { to: ask.numberMove.to } }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.deepStrictEqual(Array.from(done.rangeLines), [note]);
  assert.ok(done.message.includes(note));
  // Bulk: L51 is held at NES too and L52 is taken now, so the next one is L53
  app.as(ADMIN);
  const p = app.call('previewBulk', 'school', 'NES', 'FXRNG0051').value;
  assert.match(p.rows[0].text, /L51 is already used at NES, so it becomes L53/);
  assert.match(p.rows[0].range, /L53 is 2 beyond the end \(the range is unchanged\)/);
  assert.strictEqual(p.rangeLines.length, 1);
  const r = app.call('runBulk', 'school', 'NES', 'FXRNG0051', {}).value;
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(Array.from(r.rangeLines), Array.from(p.rangeLines));
  // Undo puts back what was there and does not warn about the number it restores
  const undo = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(undo.ok, true, JSON.stringify(undo));
  assert.ok(!undo.rangeLines, 'Undo says nothing about ranges');
  assert.deepStrictEqual([app.dev('FXRNG0051').school, app.dev('FXRNG0051').number], ['NPS', 'L51']);
});

function put(a, rec) { a.gas.book.getSheetByName('Devices').rows.push(a.ctx.Schema.toRow('Devices', Object.assign({ updated: '' }, rec))); }
