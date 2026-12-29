// T61: findings with one cause collapse into one batch finding at N or more devices;
// the batch Fix is one previewed transaction with one Undo, and who may accept it is
// three boxes for each technician on Management → Technicians (ADR-0005 rules 48, 49).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const find = (list, id) => list.findings.find((f) => f.id === id);

// Three NPS students of one class year hold devices the record puts at NES: three "other school" findings with one cause.
function setup(n) {
  const app = runCopies(makeApp({ as: ADMIN }));
  const S = app.ctx.Store;
  const people = Object.fromEntries(S.read('People').map((p) => [p.email, p]));
  const byYear = {};
  S.read('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && people[d.person] && /^\/NPS\/Students\/\d{4}$/.test(people[d.person].orgUnit)).forEach((d) => {
    const cy = people[d.person].orgUnit.slice(-4);
    (byYear[cy] = byYear[cy] || []).push(d);
  });
  const cy = Object.keys(byYear).find((k) => byYear[k].length >= 3);
  const picked = byYear[cy].slice(0, 3);
  picked.forEach((d) => S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, { school: 'NES' }) }] }));
  if (n) app.call('saveAuditFlags', [{ id: 'batchSchool', n }]);
  return { app, S, cy, picked };
}

test('under N the findings stay one per device; at N they collapse into one batch finding', () => {
  const { app, picked, cy } = setup(0);
  let a = app.call('auditList', '').value;
  assert.strictEqual(find(a, 'batchSchool:' + cy + ':NES:NPS'), undefined, 'default N is 40');
  picked.forEach((d) => assert.ok(find(a, 'otherSchool:' + d.serial), d.serial));
  assert.strictEqual(app.ctx.Audit.flags().find((f) => f.id === 'batchSchool').n, 40);

  assert.ok(app.call('saveAuditFlags', [{ id: 'batchSchool', n: 3 }]).value);
  a = app.call('auditList', '').value;
  const b = find(a, 'batchSchool:' + cy + ':NES:NPS');
  assert.match(b.text, new RegExp('^3 devices at NES belong to students in the class of ' + cy + ', which Google Admin keeps at NPS\\. Move them all to NPS in the record\\.$'));
  picked.forEach((d) => assert.strictEqual(find(a, 'otherSchool:' + d.serial), undefined, 'folded into the batch'));
  assert.deepStrictEqual(b.devices.slice().sort(), picked.map((d) => d.serial).sort());
  assert.deepStrictEqual(b.fixes.map((f) => f.fn), ['batchFix']);
  assert.ok(a.marks[picked[0].serial].includes(b.id), 'each device row is marked by the batch finding');

  // a student kept back is a standing exception: hidden findings are not counted toward the batch
  app.call('hideForPerson', 'otherSchool', picked[0].person, 'retained');
  a = app.call('auditList', '').value;
  assert.strictEqual(find(a, b.id), undefined, '2 left, N is 3');
  assert.ok(find(a, 'otherSchool:' + picked[1].serial));
});

test('the batch Fix: preview first, one transaction, one Undo; the copies go around it', () => {
  const { app, picked, cy } = setup(3);
  const id = 'batchSchool:' + cy + ':NES:NPS';
  const p = app.call('previewBatchFix', id).value;
  assert.ok(p.ok && p.allowed, JSON.stringify(p).slice(0, 300));
  assert.deepStrictEqual([p.counts.change, p.counts.same, p.counts.problem], [3, 0, 0]);
  assert.strictEqual(p.rows[0].text, 'NES → NPS');
  const r = app.call('batchFix', id, {}).value;
  assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
  const school = (s) => app.rows('Devices').find((d) => d.serial === s).school;
  picked.forEach((d) => assert.strictEqual(school(d.serial), 'NPS'));
  assert.strictEqual(new Set(app.rows('Log').filter((l) => l.txId === r.txId).map((l) => l.serial)).size, 3);
  assert.strictEqual(find(app.call('auditList', '').value, id), undefined, 'the finding goes');
  assert.ok(app.call('undoTransaction', r.txId).value.ok);
  picked.forEach((d) => assert.strictEqual(school(d.serial), 'NES'));
  assert.throws(() => { throw new Error(app.call('batchFix', 'batchSchool:2099:NES:NPS', {}).error); }, /gone|Something went wrong/);
});

test('who may accept it: three boxes for each technician on Management; In my schools and Move between schools start ticked; admins always have all three', () => {
  const { app, cy } = setup(3);
  const id = 'batchSchool:' + cy + ':NES:NPS';
  const tech = app.rows('Techs').find((t) => t.email === TECH);
  assert.strictEqual(tech.batchFix || '', '', 'blank means the default');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(app.call('listTechs').value.find((t) => t.email === TECH).batch)), ['mine', 'move']);
  assert.strictEqual(tech.homeSchools, 'NPS');

  // By default: a move that leaves or enters one of their home schools (NES to NPS enters NPS)
  app.as(TECH);
  const seen = app.call('auditList', '').value;
  assert.ok(find(seen, id), 'a technician sees the batch finding and every device in it');
  assert.strictEqual(app.call('previewBatchFix', id).value.allowed, true);

  // A move that touches none of their schools is refused: they see the preview, not the button
  app.as(ADMIN);
  assert.ok(app.call('saveTech', TECH, 'tech', 'NHS').value.ok);
  app.as(TECH);
  const p = app.call('previewBatchFix', id).value;
  assert.strictEqual(p.allowed, false, 'NES to NPS touches no NHS device');
  assert.match(p.why, /may not move devices between schools/);
  assert.match(app.call('batchFix', id, {}).error, /may not move devices between schools/);
  assert.ok(app.rows('Devices').some((d) => d.school === 'NES' && d.role === 'assigned'), 'nothing moved');

  // Move between schools off: In my schools alone covers no move, even into their own school
  app.as(ADMIN);
  app.call('saveTech', TECH, 'tech', 'NPS', 'mine');
  app.as(TECH);
  assert.strictEqual(app.call('previewBatchFix', id).value.allowed, false);

  // Anywhere in the district
  app.as(ADMIN);
  app.call('saveTech', TECH, 'tech', 'NHS', 'district');
  app.as(TECH);
  const r = app.call('batchFix', id, {}).value;
  assert.ok(r.ok, JSON.stringify(r).slice(0, 200));

  // The Log says what changed; every box off is stored as "none"; putting the default back stores a blank
  app.as(ADMIN);
  app.call('saveTech', TECH, 'tech', 'NHS', []);
  assert.strictEqual(app.rows('Techs').find((t) => t.email === TECH).batchFix, 'none');
  assert.ok(app.rows('Log').some((l) => l.field === 'batch fix' && l.person === TECH && l.new === 'none'));
  app.call('saveTech', TECH, 'tech', 'NHS', 'mine move');
  assert.strictEqual(app.rows('Techs').find((t) => t.email === TECH).batchFix, '');
  const R = (row) => JSON.parse(JSON.stringify(app.ctx.Admin.batchRights(row)));
  assert.deepStrictEqual(R({ role: 'admin', batchFix: 'none' }), ['mine', 'move', 'district']);
  assert.deepStrictEqual(R({ role: 'tech', batchFix: '' }), ['mine', 'move']);
  assert.deepStrictEqual(R({ role: 'tech', batchFix: 'none' }), []);
});
