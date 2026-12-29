// An AI-safe file is an allow-list (Plan.aiSafeTable). Three kinds of column used to keep any short word that fits a pattern, so a word a
// technician typed (a room in a Bulk run, a hand-typed lab station number, a Google Asset ID, an OU made for one person) went through
// (review 3, B2, M5). Each is now kept only when it is on a list the tool itself holds. And a person has one hash, never a first-name
// hash and a surname hash of their own (review 3, M2). F1 data only.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

const whole_ = (found) => found.filter(([, a]) => !/[ :]$/.test(a));
function fresh() {
  const app = makeApp({ as: ADMIN });
  runCopies(app);
  app.as(ADMIN);
  app.dev = (role) => app.rows('Devices').find((d) => d.role === role && d.school === 'NPS');
  return app;
}
const SHAPE = /^<text, (up to 20|21 to 80|over 80) chars>$/;

test('a Bulk run is named in fixed words, and the room it was given is in no Action column', () => {
  const app = fresh(), d = app.rows('Devices').filter((x) => x.role === 'spare' && x.school === 'NPS').slice(0, 2);
  const r = app.call('runBulk', 'room', 'Mrs Albon 204', d.map((x) => x.serial).join('\n'), {}).value;
  assert.ok(r.ok);
  const tx = app.rows('Log').filter((l) => l.txId === r.txId);
  assert.ok(tx.length && tx.every((l) => l.action === 'Bulk: Change room'), 'the action is fixed words: ' + [...new Set(tx.map((l) => l.action))]);
  assert.ok(tx.some((l) => l.field === 'room' && l['new'] === 'Mrs Albon 204'), 'the room is in the rows of the devices it changed');
  app.as(TECH);
  assert.ok(!/albon/i.test(app.call('exportLog', 'ai').value.csv), 'the AI-safe Log');
  assert.ok(!/albon/i.test(app.call('problemReport', { page: 'log', error: '' }).value.text), 'the AI-safe problem report');
});

test('a Log row written before this change with a typed value in its action comes out as its shape', () => {
  const app = fresh(), dev = app.dev('assigned');
  app.ctx.Store.commit({ appends: [{ tab: 'Log', record: { txId: 'tx-old-bulk', when: '2026-12-01T10:00:00.000Z', tech: ADMIN, action: 'Bulk: Change room to Mrs Albon 204 (run 1 of 2)',
    serial: dev.serial, person: '', system: 'Record', field: 'room', old: '', 'new': 'Mrs Albon 204', result: 'done' } }] });
  app.as(TECH);
  const csv = app.call('exportLog', 'ai').value.csv;
  assert.ok(!/albon/i.test(csv), 'the old typed value is not in the AI-safe Log');
  assert.ok(csv.split('\r\n').some((l) => l.startsWith('tx-old-bulk,') && /<text, /.test(l)), 'the action is its shape');
});

test('an action text is kept only when it is one the tool writes, with an Undo or a part number around it', () => {
  const app = fresh(), { Plan } = app.ctx, ctx = { schools: { NPS: 1 } };
  const keep = (a) => assert.strictEqual(Plan.aiValue('action', a, ctx), a, a);
  const shape = (a) => assert.match(Plan.aiValue('action', a, ctx), SHAPE, a);
  ['Assign', 'Bulk: Change room', 'Batch fix: Change school', 'Undo Bulk: Delete (run 2 of 3)', 'Undo Assign', 'Summer: Advance grades, NPS (run 1 of 2)', 'Full exports: admins',
    'Import device assignments', 'Google Admin catch-up', 'Rooms at NPS', 'Undo Rooms at NPS', 'Rooms at NPS (run 2 of 3)'].forEach(keep);
  ['Bulk: Change room to Mrs Albon 204', 'Assign to Max', 'Mrs Albon 204', 'Summer: Advance grades, ALBON', 'Undo Mrs Albon', 'Bulk: Change locker', 'Rooms at ALBON', 'Rooms at NPS Mrs Albon'].forEach(shape);
});

test('every action text the code writes is on the fixed list (the source is read, so a new one cannot be forgotten)', () => {
  const app = fresh(), { Plan } = app.ctx, ctx = { schools: { NPS: 1 } };
  const dir = path.join(__dirname, '../apps-script'), found = [];
  fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !/^Fake/.test(f)).forEach((f) => {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const grab = (re, group) => { let m; while ((m = re.exec(src))) found.push([f, m[group || 1]]); };
    grab(/Store\.tx\([^,()]+(?:\([^)]*\))?,\s*'([^']+)'/g);
    grab(/Actions\.run\(tech, '([^']+)'/g);
    grab(/action: '([A-Z][^']*)'/g);
    const edit = /var action = only\.length === 1 \? \{([^}]*)\}/.exec(src);
    if (edit) edit[1].replace(/'([^']+)'/g, (m, a) => { found.push([f, a]); return m; });
    const other = /\? '(Edit device)'|: '(Edit device)'/.exec(src);
    if (other) found.push([f, other[1] || other[2]]);
  });
  assert.ok(whole_(found).length > 40, 'the labels were found: ' + found.length);
  const whole = found.filter(([, a]) => !/[ :]$/.test(a)); // 'Undo ' and 'Import ' are the start of a text the code builds: checked below
  const missing = whole.filter(([, a]) => Plan.aiValue('action', a, ctx) !== a).map(([f, a]) => f + ': ' + a);
  assert.deepStrictEqual([...new Set(missing)], [], 'not on the list of action texts in Plan.js (AI_ACTIONS)');
  Object.keys(app.ctx.Bulk.ACTIONS).forEach((k) => assert.strictEqual(Plan.aiValue('action', 'Bulk: ' + app.ctx.Bulk.ACTIONS[k], ctx), 'Bulk: ' + app.ctx.Bulk.ACTIONS[k]));
  ['technicians', 'admins'].forEach((w) => assert.strictEqual(Plan.aiValue('action', 'Full exports: ' + w, ctx), 'Full exports: ' + w));
  Object.values(app.ctx.Import.LABELS).forEach((l) => assert.strictEqual(Plan.aiValue('action', 'Import ' + l.toLowerCase(), ctx), 'Import ' + l.toLowerCase()));
});

test('a number is kept as a role letter and digits; a word that fits the box is not, whether typed on a device or held by Google as an Asset ID', () => {
  const app = fresh(), { Plan } = app.ctx;
  ['L7', 'S12', 'R3', 'K-CAF01'].forEach((n) => assert.strictEqual(Plan.aiValue('number', n, {}), n, n));
  ['ALBON', 'ALBON-HOME', 'K-ALBON', 'S', 'L12345'].forEach((n) => assert.match(Plan.aiValue('number', n, {}), SHAPE, n));
  const station = app.dev('lab station');
  assert.ok(app.call('setNumber', station.serial, 'ALBON', {}).value.ok);
  assert.ok(!/albon/i.test(app.call('exportTable', 'Devices', 'ai').value.csv), 'a lab station named for a person');
  const loaner = app.dev('library loaner');
  app.ctx.Services.gadmin().patchDevice(loaner.serial, { annotatedAssetId: 'ALBON-HOME' });
  runCopies(app, ['gadminDevices']);
  app.as(TECH);
  assert.ok(app.call('setNumber', loaner.serial, 'L77', {}).value.ok);
  assert.ok(!/albon/i.test(app.call('exportLog', 'ai').value.csv), 'Google\u2019s Asset ID text');
});

test('a serial is kept only when the record, the Deleted tab or a nightly copy holds it', () => {
  const app = fresh(), { Plan, Views } = app.ctx, ctx = Views.aiContext();
  const dev = app.dev('assigned'), copied = app.rows('GAdmin_Copy')[0];
  [dev.serial, copied.serial, dev.serial.toLowerCase()].forEach((s) => assert.strictEqual(Plan.aiValue('serial', s, ctx), s, s));
  ['ALBON-IPAD', 'NOBODYHOLDSTHIS1', 'Mrs-Albon'].forEach((s) => assert.match(Plan.aiValue('serial', s, ctx), SHAPE, s));
  assert.match(Plan.aiValue('serial', '999850', Object.assign({}, ctx, { serials: { 999850: 1 }, idLike: (v) => /^\d{6}$/.test(v) })), SHAPE, 'one as long as a student number is not kept even when held');
  // a device taken out of the master record for good leaves its old Log rows with a serial nobody holds
  // a hand-added piece of equipment is in no nightly copy
  const gone = { serial: 'FXEQ0099' };
  assert.ok(app.call('addDevice', { serial: gone.serial, school: 'NPS', role: 'equipment', room: '204', name: 'printer', model: 'LaserJet' }, {}).value.ok);
  assert.ok(app.call('deleteDevice', gone.serial, 'other: test', { warrantyOk: true }).value.ok);
  const before = app.call('exportLog', 'ai').value.csv;
  assert.ok(before.includes(',' + gone.serial + ','), 'while the Deleted tab holds it, its serial is kept');
  assert.ok(app.call('removeForGood', gone.serial).value.ok);
  const after = app.call('exportLog', 'ai').value.csv;
  assert.ok(!after.includes(gone.serial), 'once nothing holds it, the serial is only a shape');
});

test('an OU is kept when the district\u2019s settings name it (any class year), not when Google has one made for a person', () => {
  const app = fresh(), { Plan, Views } = app.ctx;
  app.schools(); // the district's own role OUs, as Management \u2192 Schools holds them
  app.newExecution();
  const ous = app.rows('OU_Copy').map((o) => o.path);
  app.ctx.Store.commit({ appends: [{ tab: 'OU_Copy', record: { path: '/NPS/Staff/Mrs Albon', name: 'Mrs Albon' } }] });
  const ctx = Views.aiContext();
  assert.ok(ous.length, 'Google has OUs in the fixtures');
  ['/NPS/Students/2034', '/NPS/Students/2031', '/NPS/Students/Spares', '/NPS/Students/Transition'].forEach((o) => assert.strictEqual(Plan.aiValue('ou', o, ctx), o, o));
  ['/NPS/Staff/Mrs Albon', '/NPS/Students/Albon', '/NPS/Students/20345', '/ALBON'].forEach((o) => assert.match(Plan.aiValue('ou', o, ctx), SHAPE, o));
});

test('a person has one hash: no first-name or surname column or hash in an AI-safe People or Former users file, and each hash that is there can be looked up', () => {
  const app = fresh();
  ['People', 'Former_People'].forEach((t) => {
    const head = app.call('exportTable', t, 'ai').value.csv.split('\r\n')[0].split(',');
    assert.ok(!head.some((h) => /First_Name|Last_Name/.test(h)), t + ' has no name column: ' + head.join('|'));
    assert.ok(head.includes('Email hash'), t + ' has the person\u2019s hash');
    const full = app.call('exportTable', t, 'full').value.csv.split('\r\n')[0];
    assert.ok(/First_Name/.test(full) && !/(First|Last)_Name hash/.test(full), t + ': a full file keeps the names and has no name-part hash');
  });
  const people = app.call('exportTable', 'People', 'ai').value.csv.trim().split('\r\n').map((l) => l.split(','));
  const at = (n) => people[0].indexOf(n);
  const hash = people[1][at('Email hash')], hits = app.call('lookupHash', hash).value;
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].kind, 'email');
  assert.strictEqual(app.call('lookupHash', people[1][at('Second_ID hash')]).value[0].kind, 'student number');
});
