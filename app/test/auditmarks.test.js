// Search shows a small mark on each device row for each open Audit finding about it.
// Audit.marks works out which finding marks which device (pure: findings in, ids out);
// auditList sends it with the findings, so the page reads them once and never asks the Sheet per row.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';

function audited(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  return app;
}
// Objects made inside the app's vm context have another Object prototype: compare plain copies.
const plain = (x) => JSON.parse(JSON.stringify(x === undefined ? null : x));
const fnd = (id, check, level, rest) => Object.assign({ id, check, level, icon: '?', serial: '', person: '', devices: undefined, hidden: null }, rest || {});

test('marks: a finding belongs to its own serial, or to every device it names', () => {
  const { Audit } = makeApp({ as: ADMIN }).ctx;
  const m = Audit.marks([
    fnd('a:S1', 'a', 'check', { serial: 'S1' }),
    fnd('swap:S2+S3', 'swap', 'fix', { serial: 'S2', devices: ['S2', 'S3'] }),
    fnd('several:p', 'several', 'check', { person: 'p@x.org', devices: ['S4', 'S5'] }),
    fnd('nodevice:p', 'nodevice', 'fix', { person: 'p@x.org' }),
    fnd('x', 'x', 'fix')
  ]);
  assert.deepStrictEqual(plain(m), { S1: ['a:S1'], S2: ['swap:S2+S3'], S3: ['swap:S2+S3'], S4: ['several:p'], S5: ['several:p'] }, 'a finding about a person with no device marks no row');
});

test('marks: worst level first, then the order the findings came; one mark per check per device', () => {
  const { Audit } = makeApp({ as: ADMIN }).ctx;
  const m = Audit.marks([
    fnd('i:S1', 'idle', 'info', { serial: 'S1' }),
    fnd('c1:S1', 'incomplete', 'check', { serial: 'S1' }),
    fnd('f:S1', 'ou', 'fix', { serial: 'S1' }),
    fnd('c2:S1', 'wrong', 'check', { serial: 'S1' }),
    fnd('c1b:S1', 'incomplete', 'check', { serial: 'S1', id2: 'a second finding of the same check' })
  ]);
  assert.deepStrictEqual(plain(m.S1), ['f:S1', 'c1:S1', 'c2:S1', 'i:S1'], 'fix, then check in order, then info; the second incomplete is dropped');
});

test('marks: hidden findings mark nothing, and neither do the lists that cover a whole school or model', () => {
  const { Audit } = makeApp({ as: ADMIN }).ctx;
  const hid = { by: TECH, when: '2026-12-01', until: '', rule: 'x', forPerson: false, note: '' };
  const m = Audit.marks([
    fnd('h:S1', 'ou', 'fix', { serial: 'S1', hidden: hid }),
    fnd('annotate:NPS', 'annotate', 'fix', { devices: ['S1', 'S2'] }),
    fnd('aue:all', 'aue', 'info', { devices: ['S1', 'S2'] }),
    fnd('noAue:M', 'noAue', 'check', { devices: ['S2'] }),
    fnd('unnumbered:NPS', 'unnumbered', 'info', { devices: ['S2'] })
  ]);
  assert.deepStrictEqual(plain(m), { S2: ['unnumbered:NPS'] });
  assert.deepStrictEqual(plain(Audit.marks([])), {});
  assert.deepStrictEqual(plain(Audit.marks(undefined)), {});
});

test('auditList sends marks: every id is a finding, every marked serial is named by it, nothing is hidden or a school-wide list', () => {
  const app = audited();
  const a = app.call('auditList', '').value;
  const by = {};
  a.findings.forEach((f) => { by[f.id] = f; });
  const serials = Object.keys(a.marks);
  assert.ok(serials.length > 10, 'the fixtures give many marked devices');
  serials.forEach((s) => a.marks[s].forEach((id) => {
    const f = by[id];
    assert.ok(f, id + ' is a finding');
    assert.ok(!f.hidden && !['annotate', 'aue', 'noAue'].includes(f.check), id + ' may mark a row');
    assert.ok(f.serial === s || (f.devices || []).includes(s), id + ' names ' + s);
  }));
  assert.deepStrictEqual(a.marks.FXHRBRU, ['ou:FXHRBRU'], 'the wrong class-year OU');
  assert.deepStrictEqual(a.marks.FX8JMV8.map((id) => id.split(':')[0]), ['spareInPdq', 'pdqFactory'], 'both are checks: the list order');
  assert.strictEqual(by['spareInPdq:FX8JMV8'].level, 'check');
  assert.ok(a.findings.some((f) => f.check === 'annotate'), 'the school-wide list is still a finding in the Audit');
});

test('marks follow Management: a check turned off marks nothing, and its level decides the order', () => {
  const app = audited(ADMIN);
  const order = () => app.call('auditList', '').value.marks.FX8JMV8.map((id) => id.split(':')[0]);
  assert.deepStrictEqual(order(), ['spareInPdq', 'pdqFactory']);
  app.call('saveAuditFlags', [{ id: 'spareInPdq', level: 'fix' }]);
  assert.deepStrictEqual(order(), ['spareInPdq', 'pdqFactory'], 'a Fix comes first');
  app.call('saveAuditFlags', [{ id: 'spareInPdq', level: 'info' }]);
  assert.deepStrictEqual(order(), ['pdqFactory', 'spareInPdq'], 'shown as Info now, so after the Check');
  app.call('saveAuditFlags', [{ id: 'spareInPdq', on: false }]);
  assert.deepStrictEqual(order(), ['pdqFactory'], 'turned off: no finding, no mark');
  app.call('saveAuditFlags', [{ id: 'pdqFactory', on: false }]);
  assert.strictEqual(app.call('auditList', '').value.marks.FX8JMV8, undefined, 'both off: the row has no marks');
});

test('marks follow the Audit\'s hides: one finding, 30 days, or one check for one person; Unhide brings them back', () => {
  const app = audited();
  const marked = (s) => app.call('auditList', '').value.marks[s] || [];
  assert.deepStrictEqual(marked('FXHRBRU'), ['ou:FXHRBRU']);
  app.call('hideFinding', 'ou:FXHRBRU', 'looked at', 0);
  assert.deepStrictEqual(marked('FXHRBRU'), [], 'hidden for good');
  app.call('unhideFinding', 'ou:FXHRBRU');
  assert.deepStrictEqual(marked('FXHRBRU'), ['ou:FXHRBRU']);
  app.call('hideFinding', 'ou:FXHRBRU', '', 30);
  assert.deepStrictEqual(marked('FXHRBRU'), [], 'hidden for 30 days');
  const realNow = app.ctx.now_;
  app.ctx.now_ = () => new Date(realNow().getTime() + 31 * 86400000);
  assert.ok(marked('FXHRBRU').includes('ou:FXHRBRU'), 'back after the date (a month on, idle and sign-in findings join it)');
  app.ctx.now_ = realNow;
  app.call('unhideFinding', 'ou:FXHRBRU');
  // One check for one person, on every device of theirs.
  const a = app.call('auditList', '').value;
  const f = a.findings.find((x) => x.person && x.serial && x.check === 'ou');
  assert.ok(app.call('hideForPerson', f.check, f.person, 'IEP', 0).value.ok);
  assert.ok(!marked(f.serial).includes(f.id), 'hidden for that person');
  app.call('unhideFinding', 'person:' + f.check + ':' + f.person);
  assert.ok(marked(f.serial).includes(f.id), 'back');
});
