// T55 (ADR-0005 rules 28 to 32): Management → Import → device assignments. Each row may start with an
// action; a user is matched by email and/or ID; every conflict is a problem row the review fixes or skips;
// nothing runs until none is left; one transaction, one Undo; People is never changed.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh() {
  const app = makeApp({ as: ADMIN });
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').filter((d) => d.serial === s);
  app.person = (e) => app.rows('People').find((p) => p.email === e);
  const have = new Set(app.rows('Devices').map((d) => d.person));
  // students with no device, and spare devices at NPS. T69: a student at another school is asked "move the device?", so the
  // first few idle students (the ones these tests use) are put at NPS in People; the school question has its own tests.
  app.idleAt = (school) => app.rows('People').filter((p) => p.role === 'student' && p.transition !== 'yes' && p.school === school && !have.has(p.email));
  app.rows('People').filter((p) => p.role === 'student' && p.transition !== 'yes' && !have.has(p.email)).slice(0, 8).forEach((p) => {
    const row = app.ctx.Store.read('People').find((r) => r.email === p.email);
    if (row.school !== 'NPS') app.ctx.Store.commit({ updates: [{ tab: 'People', row: row._row, record: Object.assign({}, row, { school: 'NPS' }) }] });
  });
  app.idle = app.idleAt('NPS');
  app.spares = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare').map((d) => d.serial);
  app.preview = (text, choices) => app.call('previewImport', text, 'assignments', choices || {}).value;
  app.run = (text, choices, source) => app.call('runImport', text, 'assignments', choices || {}, source).value;
  return app;
}
const csv = (...lines) => lines.join('\n');
const HEAD = 'Action,Serial,Email,ID,Name,Grade';
const full = (p) => (p.firstName + ' ' + p.lastName).trim();
// a People row changed directly in the sheet (the nightly copy is the only real writer)
function edit(app, tab, key, value, patch) {
  const row = app.ctx.Store.read(tab).find((r) => r[key] === value);
  app.ctx.Store.commit({ updates: [{ tab, row: row._row, record: Object.assign({}, row, patch) }] });
}

// --- the actions ------------------------------------------------------------------------------------

test('a blank action is assign: a free device and a user with no device, matched by email, ID, or both', () => {
  const app = fresh();
  const [a, b, c] = app.idle;
  const text = csv(HEAD,
    ',' + app.spares[0] + ',' + a.email + ',,,',                       // email only
    'assign,' + app.spares[1] + ',,' + b.secondId + ',,',              // ID only
    ',' + app.spares[2] + ',' + c.email + ',' + c.secondId + ',' + full(c) + ',' + c.grade);   // all of it, agreeing
  const p = app.preview(text);
  assert.strictEqual(p.ok, true, p.message);
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['change', 'change', 'change']);
  assert.strictEqual(p.blocking, 0);
  assert.deepStrictEqual(p.rows.map((r) => r.person.email), [a.email, b.email, c.email]);
  const before = plain(app.rows('People'));
  const r = app.run(text);
  assert.ok(r.ok, r.message);
  assert.match(r.message, /Imported 3 assignment rows/);
  [[0, a], [1, b], [2, c]].forEach(([i, x]) => {
    const d = app.dev(app.spares[i]);
    assert.deepStrictEqual([d.person, d.role, d.number], [x.email, 'assigned', '']);
  });
  assert.deepStrictEqual(plain(app.rows('People')), before, 'People is never changed by an import (ADR-0005 rule 3)');
  const txs = new Set(app.rows('Log').filter((l) => app.spares.slice(0, 3).includes(l.serial)).map((l) => l.txId));
  assert.strictEqual(txs.size, 1, 'one transaction');
  assert.strictEqual(app.rows('Log').find((l) => l.txId === r.txId).action, 'Import assignments');
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, JSON.stringify(u));
  assert.deepStrictEqual(app.spares.slice(0, 3).map((s) => app.dev(s).person), ['', '', ''], 'one Undo takes it all back');
});

test('assign with a conflict asks: the device has another user, or the user already has a device', () => {
  const app = fresh();
  const [a] = app.idle;
  const taken = app.rows('Devices').find((d) => d.role === 'assigned' && d.school === 'NPS');
  const owner = app.person(taken.person);
  const haver = app.rows('Devices').find((d) => d.role === 'assigned' && d.school === 'NPS' && d.person !== taken.person);
  const text = csv(HEAD,
    ',' + taken.serial + ',' + a.email + ',,,',             // line 2: device has a user
    ',' + app.spares[0] + ',' + haver.person + ',,,');      // line 3: user has a device
  const p = app.preview(text);
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['problem', 'problem']);
  assert.deepStrictEqual(p.rows.map((r) => r.asks[0].kind), ['conflict', 'conflict']);
  assert.match(p.rows[0].asks[0].text, new RegExp(full(owner)));
  assert.deepStrictEqual(plain(p.rows[1].asks[0].has), [haver.serial]);
  assert.strictEqual(p.blocking, 2);
  const held = app.run(text);
  assert.strictEqual(held.ok, false);
  assert.match(held.message, /2 rows still need a decision/);
  assert.strictEqual(app.dev(taken.serial).person, taken.person, 'nothing was written');
  // replace: their other device becomes a spare; add: they keep it
  const both = app.preview(text, { 2: { action: 'add' }, 3: { action: 'replace' } });
  assert.deepStrictEqual(both.rows.map((r) => r.status), ['change', 'change']);
  assert.deepStrictEqual(plain(both.rows[1].others), [haver.serial]);
  assert.strictEqual(both.others, 1);
  assert.ok(app.run(text, { 2: { action: 'add' }, 3: { action: 'replace' } }).ok);
  assert.strictEqual(app.dev(taken.serial).person, a.email, 'taken from its old user');
  assert.strictEqual(app.dev(app.spares[0]).person, haver.person);
  assert.deepStrictEqual([app.dev(haver.serial).person, app.dev(haver.serial).role], ['', 'spare'], 'replace made their other device a spare');
});

test('an explicit replace or add answers the conflict in the file, with no question', () => {
  const app = fresh();
  const [a, b] = app.idle;
  const mine = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS').slice(0, 2);
  const p = app.preview(csv(HEAD,
    'replace,' + app.spares[0] + ',' + mine[0].person + ',,,',
    'add,' + app.spares[1] + ',' + mine[1].person + ',,,',
    'replace,' + app.spares[2] + ',' + a.email + ',,,'));    // replace for a user with nothing to replace
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['change', 'change', 'change']);
  assert.strictEqual(p.blocking, 0);
  assert.deepStrictEqual(plain(p.rows[0].others), [mine[0].serial]);
  assert.deepStrictEqual(plain(p.rows[1].others), []);
  assert.ok(b);
});

test('unassign makes the device a spare; the user may be blank; a different user in the file asks first', () => {
  const app = fresh();
  const [x, y] = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS');
  const text = csv(HEAD,
    'unassign,' + x.serial + ',,,,',                                   // blank user: fine
    'unassign,' + y.serial + ',' + x.person + ',,,',                   // names someone else
    'unassign,' + app.spares[0] + ',,,,');                             // already has no user
  const p = app.preview(text);
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['change', 'problem', 'same']);
  assert.strictEqual(p.rows[1].asks[0].key, 'wrong');
  assert.strictEqual(p.rows[1].asks[0].kind, 'confirm');
  const ok = { 3: { ok: { wrong: true } } };
  assert.strictEqual(app.preview(text, ok).blocking, 0);
  assert.ok(app.run(text, ok).ok);
  assert.deepStrictEqual([app.dev(x.serial).person, app.dev(x.serial).role], ['', 'spare']);
  assert.deepStrictEqual([app.dev(y.serial).person, app.dev(y.serial).role], ['', 'spare']);
});

test('skip does nothing and says so; unassign of a serial not in the record has nothing to do', () => {
  const app = fresh();
  const [a] = app.idle;
  const p = app.preview(csv(HEAD, 'skip,' + app.spares[0] + ',' + a.email + ',,,', 'unassign,NOTHERE001,,,,'));
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['skipped', 'same']);
  assert.strictEqual(p.importable, 0);
  assert.strictEqual(app.run(csv(HEAD, 'skip,' + app.spares[0] + ',' + a.email + ',,,')).ok, false, 'nothing to import');
});

test('an unknown action word is a problem fixed by picking one of the five', () => {
  const app = fresh();
  const [a] = app.idle;
  const text = csv(HEAD, 'update,' + app.spares[0] + ',' + a.email + ',,,');
  const p = app.preview(text);
  assert.strictEqual(p.rows[0].asks[0].kind, 'action');
  assert.match(p.rows[0].problem, /assign, replace, add, unassign, skip/);
  assert.strictEqual(app.preview(text, { 2: { action: 'replace' } }).rows[0].status, 'change');
  assert.strictEqual(app.preview(text, { 2: { action: 'wizard' } }).rows[0].status, 'problem', 'a made-up action is still a problem');
});

// --- who the row means ---------------------------------------------------------------------------------

test('an email and an ID that point to different people show both side by side; the admin picks one or skips', () => {
  const app = fresh();
  const [a, b] = app.idle;
  const text = csv(HEAD, ',' + app.spares[0] + ',' + a.email + ',' + b.secondId + ',,');
  const p = app.preview(text);
  const ask = p.rows[0].asks[0];
  assert.strictEqual(ask.kind, 'mismatch');
  assert.deepStrictEqual(plain(ask.candidates.map((c) => [c.email, c.how])), [[a.email, 'email'], [b.email, 'ID']]);
  assert.deepStrictEqual(plain(p.rows[0].file), { email: a.email, id: b.secondId, name: '', grade: '' });
  assert.strictEqual(app.run(text).ok, false);
  const pick = { 2: { person: b.email } };
  const done = app.preview(text, pick);
  assert.strictEqual(done.rows[0].status, 'change');
  assert.strictEqual(done.rows[0].person.email, b.email);
  assert.ok(app.run(text, pick).ok);
  assert.strictEqual(app.dev(app.spares[0]).person, b.email);
  assert.strictEqual(app.preview(text, { 2: { skip: true } }).rows[0].status, 'skipped');
});

test('a name or grade in the file that differs from People is shown beside People; People is not changed', () => {
  const app = fresh();
  const [a, b, c] = app.idle;
  const wrongGrade = String(Number(a.grade) % 12 + 1);
  const text = csv(HEAD,
    ',' + app.spares[0] + ',' + a.email + ',' + a.secondId + ',' + full(a) + ',' + wrongGrade,     // grade differs
    ',' + app.spares[1] + ',' + b.email + ',' + b.secondId + ',Somebody Else,' + b.grade,         // name differs
    ',' + app.spares[2] + ',' + c.email + ',' + c.secondId + ',' + '"' + c.lastName + ', ' + c.firstName + '",');   // "Last, First" is the same name
  const before = plain(app.rows('People'));
  const p = app.preview(text);
  assert.strictEqual(p.rows[0].asks[0].kind, 'mismatch');
  assert.match(p.rows[0].asks[0].text, /grade/);
  assert.match(p.rows[1].asks[0].text, /name/);
  assert.strictEqual(p.rows[0].asks[0].candidates[0].grade, a.grade, 'People\'s grade is shown beside the file\'s');
  assert.strictEqual(p.rows[2].status, 'change', 'the same name written Last, First agrees');
  const ok = app.preview(text, { 2: { person: a.email }, 3: { person: b.email } });
  assert.strictEqual(ok.blocking, 0);
  assert.deepStrictEqual(plain(app.rows('People')), before);
});

test('an unknown user, a former user and a suspended account each block until answered', () => {
  const app = fresh();
  const [a, b, c] = app.idle;
  edit(app, 'People', 'email', c.email, { suspended: 'yes' });
  app.ctx.Store.commit({ appends: [{ tab: 'Former_People', record: { email: 'gone99@nssk12.org', firstName: 'Gone', lastName: 'Away', role: 'student', school: 'NPS', grade: '8', removed: '2026-12-01' } }] });
  const text = csv(HEAD,
    ',' + app.spares[0] + ',nobody@nssk12.org,,,',     // unknown
    ',' + app.spares[1] + ',gone99@nssk12.org,,,',     // former
    ',' + app.spares[2] + ',' + c.email + ',,,',       // suspended
    ',' + app.spares[3] + ',,,,');                     // no user at all
  const p = app.preview(text);
  assert.deepStrictEqual(p.rows.map((r) => r.asks[0].kind), ['user', 'former', 'confirm', 'user']);
  assert.strictEqual(p.rows[2].asks[0].key, 'suspended');
  assert.match(p.rows[1].problem, /Gone Away has left the user list and cannot be assigned/);
  // a former user can never be picked: only someone in People can be assigned (rule 5)
  const stillFormer = app.preview(text, { 3: { person: 'gone99@nssk12.org' } });
  assert.strictEqual(stillFormer.rows[1].status, 'problem');
  assert.strictEqual(stillFormer.rows[1].asks[0].kind, 'user');
  // picked another person, assigned the suspended one anyway, skipped the rest
  const fix = { 2: { person: a.email }, 3: { person: b.email }, 4: { ok: { suspended: true } }, 5: { skip: true } };
  const done = app.preview(text, fix);
  assert.strictEqual(done.blocking, 0, JSON.stringify(done.rows.filter((r) => r.status === 'problem')));
  assert.deepStrictEqual(done.rows.map((r) => r.status), ['change', 'change', 'change', 'skipped']);
  assert.ok(app.run(text, fix).ok);
  assert.strictEqual(app.dev(app.spares[2]).person, c.email, 'the suspended account was assigned on purpose');
});

test('a student number and a staff ID both work for matching', () => {
  const app = fresh();
  const staff = app.rows('People').find((p) => p.role === 'staff' && !app.rows('Devices').some((d) => d.person === p.email));
  const p = app.preview(csv(HEAD, ',' + app.spares[0] + ',,' + staff.secondId + ',,'));
  assert.strictEqual(p.rows[0].status, 'change');
  assert.strictEqual(p.rows[0].person.email, staff.email);
});

// --- the device ----------------------------------------------------------------------------------------

test('a loaner, lab station or kiosk is confirmed before it becomes a personal device, and its number is freed', () => {
  const app = fresh();
  const [a, b, c] = app.idle;
  const loaner = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'library loaner');
  const station = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'lab station');
  const kiosk = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'kiosk');
  const text = csv(HEAD, ',' + loaner.serial + ',' + a.email + ',,,', ',' + station.serial + ',' + b.email + ',,,', ',' + kiosk.serial + ',' + c.email + ',,,');
  const p = app.preview(text);
  assert.deepStrictEqual(p.rows.map((r) => r.asks[0].key), ['personal', 'personal', 'personal']);
  assert.match(p.rows[0].asks[0].text, new RegExp('frees ' + loaner.number));
  const ok = { 2: { ok: { personal: true } }, 3: { ok: { personal: true } }, 4: { skip: true } };
  assert.ok(app.run(text, ok).ok);
  const d = app.dev(loaner.serial);
  assert.deepStrictEqual([d.person, d.role, d.number], [a.email, 'assigned', ''], 'the loaner number is free again');
  assert.strictEqual(app.dev(kiosk.serial).role, 'kiosk', 'the skipped kiosk is untouched');
});

test('a serial not in the record is added when the school is given, or skipped; the file may carry the school', () => {
  const app = fresh();
  const a = app.idle[0], b = app.idleAt('NES')[0];
  const text = csv('Action,Serial,Email,School,Model', 'assign,NEWSER0001,' + a.email + ',,Dell 3120', 'assign,NEWSER0002,' + b.email + ',NES,Dell 3120');
  const p = app.preview(text);
  assert.strictEqual(p.rows[0].asks[0].kind, 'school');
  assert.strictEqual(p.rows[1].status, 'new', 'the file said NES');
  assert.strictEqual(app.run(text).ok, false);
  const fix = { 2: { school: 'NPS' } };
  assert.deepStrictEqual(app.preview(text, fix).rows.map((r) => r.status), ['new', 'new']);
  assert.ok(app.run(text, fix).ok);
  assert.deepStrictEqual([app.dev('NEWSER0001').school, app.dev('NEWSER0001').role, app.dev('NEWSER0001').person], ['NPS', 'assigned', a.email]);
  assert.deepStrictEqual([app.dev('NEWSER0002').school, app.dev('NEWSER0002').model], ['NES', 'Dell 3120']);
  assert.strictEqual(app.preview(text, { 2: { skip: true } }).rows[0].status, 'skipped');
});

test('a deleted serial is one group: unticked it stays deleted and is never assigned; ticked it comes back, then gets its user', () => {
  const app = fresh();
  const [a, b] = app.idle;
  const s1 = app.spares[0], s2 = app.spares[1];
  assert.ok(app.call('deleteDevice', s1, 'lost: left on a bus').value.ok);
  assert.ok(app.call('deleteDevice', s2, 'e-waste: cracked').value.ok);
  const text = csv(HEAD, ',' + s1 + ',' + a.email + ',,,', ',' + s2 + ',' + b.email + ',,,', ',' + app.spares[2] + ',' + a.email + ',,,');
  const p = app.preview(text);
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['deleted', 'deleted', 'change']);
  assert.strictEqual(p.blocking, 0);
  assert.strictEqual(p.rows[0].deleted.reason, 'lost: left on a bus');
  // unticked by default: nothing assigns a deleted device (rule 8)
  const r1 = app.run(text);
  assert.ok(r1.ok, r1.message);
  assert.strictEqual(app.dev(s1), undefined);
  assert.strictEqual(app.gone(s1).length, 1);
  assert.strictEqual(app.gone(s1)[0].person, '');
  // tick the first: it comes back bare and is assigned in the same transaction
  const text2 = csv(HEAD, ',' + s1 + ',' + b.email + ',,,');
  const ticked = app.preview(text2, { 2: { undelete: true } });
  assert.strictEqual(ticked.rows[0].status, 'undelete');
  const r2 = app.run(text2, { 2: { undelete: true } });
  assert.ok(r2.ok, r2.message);
  assert.deepStrictEqual([app.dev(s1).person, app.dev(s1).role, app.dev(s1).school], [b.email, 'assigned', 'NPS']);
  assert.strictEqual(app.gone(s1).length, 0);
  assert.ok(app.call('undoTransaction', r2.txId).value.ok);
  assert.strictEqual(app.dev(s1), undefined, 'Undo puts it back in Deleted devices');
  assert.strictEqual(app.gone(s1).length, 1);
});

// --- several rows -----------------------------------------------------------------------------------------

test('one user on several rows is allowed: each extra device asks unless its action is add', () => {
  const app = fresh();
  const [a] = app.idle;
  const text = csv(HEAD, ',' + app.spares[0] + ',' + a.email + ',,,', ',' + app.spares[1] + ',' + a.email + ',,,', 'add,' + app.spares[2] + ',' + a.email + ',,,');
  const p = app.preview(text);
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['change', 'problem', 'change']);
  assert.match(p.rows[1].asks[0].text, new RegExp(app.spares[0]), 'it names the device the first row gave');
  assert.ok(app.run(text, { 3: { action: 'add' } }).ok);
  assert.deepStrictEqual(app.spares.slice(0, 3).map((s) => app.dev(s).person), [a.email, a.email, a.email]);
  // skipping the first row frees the second from the question
  const app2 = fresh();
  const p2 = app2.preview(text, { 2: { skip: true } });
  assert.deepStrictEqual(p2.rows.map((r) => r.status), ['skipped', 'change', 'change']);
});

test('a later row sees what an earlier one did: replace takes the device an earlier row gave away', () => {
  const app = fresh();
  const [a] = app.idle;
  const p = app.preview(csv(HEAD, 'assign,' + app.spares[0] + ',' + a.email + ',,,', 'replace,' + app.spares[1] + ',' + a.email + ',,,'));
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['change', 'change']);
  assert.deepStrictEqual(plain(p.rows[1].others), [app.spares[0]]);
  assert.ok(app.run(csv(HEAD, 'assign,' + app.spares[0] + ',' + a.email + ',,,', 'replace,' + app.spares[1] + ',' + a.email + ',,,')).ok);
  assert.deepStrictEqual([app.dev(app.spares[0]).person, app.dev(app.spares[1]).person], ['', a.email]);
});

test('one serial on two rows: the first is kept; the later row is skipped or takes over', () => {
  const app = fresh();
  const [a, b] = app.idle;
  const text = csv(HEAD, ',' + app.spares[0] + ',' + a.email + ',,,', ',' + app.spares[0] + ',' + b.email + ',,,');
  const p = app.preview(text);
  assert.deepStrictEqual(p.rows.map((r) => r.status), ['change', 'problem']);
  assert.strictEqual(p.rows[1].asks[0].kind, 'dupe');
  assert.match(p.rows[1].problem, /Also on line 2/);
  assert.deepStrictEqual(app.preview(text, { 3: { skip: true } }).rows.map((r) => r.status), ['change', 'skipped']);
  assert.deepStrictEqual(app.preview(text, { 3: { keep: true } }).rows.map((r) => r.status), ['skipped', 'change']);
  assert.ok(app.run(text, { 3: { keep: true } }).ok);
  assert.strictEqual(app.dev(app.spares[0]).person, b.email);
});

test('a serial that is not valid or a file without the needed columns is refused; over 300 rows is refused whole', () => {
  const app = fresh();
  const [a] = app.idle;
  assert.strictEqual(app.preview(csv(HEAD, ',x,' + a.email + ',,,')).rows[0].asks[0].kind, 'skip');
  // No Email or ID column is not a refusal: a row with no user is asked about, and an unassign needs none.
  const noUser = app.preview('Serial,Name\n' + app.spares[0] + ',x\n');
  assert.strictEqual(noUser.ok, true);
  assert.strictEqual(noUser.rows[0].asks[0].kind, 'user');
  assert.strictEqual(app.preview('Action,Serial\nunassign,' + app.spares[0] + '\n').ok, true);
  assert.match(app.preview('Email\nx@y.org').message, /needs a serial column/);
  const big = [HEAD].concat(Array.from({ length: 301 }, (_, i) => ',FXBIG' + String(i).padStart(4, '0') + ',' + a.email + ',,,'));
  assert.match(app.preview(big.join('\n')).message, /At most 300 rows/);
});

test('an import of assignments is a bulk action: copied before and after, one Log entry, admins only', () => {
  const app = fresh();
  const [a] = app.idle;
  const r = app.run(csv(HEAD, ',' + app.spares[0] + ',' + a.email + ',,,'));
  assert.ok(r.ok, r.message);
  assert.deepStrictEqual(plain(r.copies.map((c) => c.kind)), ['before', 'after']);
  assert.match(r.copies[0].name, / before Import assignments$/);
  app.as('astella@nssk12.org');
  assert.match(app.call('previewImport', 'x', 'assignments', {}).error, /Only admins/);
});

test('a conflict nobody answers still blocks even when the choices come from an older preview', () => {
  const app = fresh();
  const [a] = app.idle;
  const taken = app.rows('Devices').find((d) => d.role === 'assigned' && d.school === 'NPS');
  const text = csv(HEAD, ',' + taken.serial + ',' + a.email + ',,,');
  // a decision for another line does nothing here
  assert.strictEqual(app.run(text, { 9: { action: 'add' } }).ok, false);
  assert.strictEqual(app.dev(taken.serial).person, taken.person);
});
