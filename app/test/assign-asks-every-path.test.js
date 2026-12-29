// ADR-0005 rule 69 (with rules 5, 32, 46, 55, 56 and 63): every path that gives a device to a person asks the same
// questions, from the one helper Actions.assignAsks: is the account suspended, is the student at another school than
// the device (move it?), is a loaner, lab station or kiosk becoming personal. The paths: Assign (device page and Audit),
// Swap, Swap out (with and without trade), Triangle swap, the replacement picked on Delete, Add and assign, and both
// imports. A path that would give a device to someone who is not in the user list refuses (rule 5).
// The school asked about is the one Core.studentPlace names (the Google OU decides, rules 46 and 63), never IIQ's school alone.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').find((d) => d.serial === s);
  app.people = () => Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  return app;
}
const plain = (x) => JSON.parse(JSON.stringify(x));
// Everything a refused question must leave alone.
const snapshot = (app) => JSON.stringify([app.rows('Devices'), app.rows('Deleted_Devices'), app.rows('Log').length]);
const students = (app, school) => {
  const P = app.people(), busy = new Set(app.rows('Devices').map((d) => d.person));
  return Object.values(P).filter((p) => p.role === 'student' && p.school === school && p.suspended !== 'yes' && !busy.has(p.email));
};
// An assigned device whose user is not in People (the fixtures have one: a leaver), and another assigned student's device at its school.
function pickFormer(app) {
  const P = app.people();
  const former = app.rows('Devices').find((d) => d.person && !P[d.person]);
  const other = app.rows('Devices').find((d) => d.school === former.school && d.role === 'assigned' && d.person && P[d.person] && P[d.person].role === 'student' && d.serial !== former.serial);
  return { P, former, other };
}
const suspendedDevice = (app) => { const P = app.people(); return app.rows('Devices').find((d) => d.person && P[d.person] && P[d.person].suspended === 'yes'); };
const assignedStudent = (app, school, not) => {
  const P = app.people();
  return app.rows('Devices').find((d) => d.school === school && d.role === 'assigned' && d.person && P[d.person] && P[d.person].role === 'student' && P[d.person].school === school &&
    P[d.person].suspended !== 'yes' && d.serial !== not && !String(d.warrantyEnd || ''));
};
// A student at the school who holds no device: the first one's device is unassigned (it becomes a spare there).
function freeStudent(app, school) {
  const free = students(app, school)[0];
  if (free) return free;
  const P = app.people();
  const d = app.rows('Devices').find((x) => x.school === school && x.role === 'assigned' && x.person && P[x.person] && P[x.person].role === 'student' && P[x.person].suspended !== 'yes');
  assert.strictEqual(app.call('unassignDevice', d.serial).value.ok, true);
  return app.people()[d.person];
}
const spare = (app, school) => app.rows('Devices').find((d) => d.school === school && d.role === 'spare' && !d.person);
// Gives a People row other values (the nightly copy's job), for the tests that need a student in a particular OU.
function setPerson(app, email, fields) {
  const S = app.ctx.Store, p = S.read('People').find((x) => x.email === email);
  S.commit({ updates: [{ tab: 'People', row: p._row, record: Object.assign({}, p, fields) }] });
}

// --- rule 5: a person who is not in the user list is never given a device ------------------------

test('Swap refuses to give a device to someone who is not in the user list, and says which device, not who (rule 5)', () => {
  const app = fresh();
  const { former, other } = pickFormer(app);
  const before = snapshot(app);
  const r = app.call('swapDevices', former.serial, other.serial).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, new RegExp(former.serial));
  assert.match(r.message, /no longer in the user list/);
  assert.doesNotMatch(r.message, /@/, 'a refusal names no person');
  assert.strictEqual(snapshot(app), before, 'nothing was written');
});

test('Swap out with trade refuses when the new device\'s user is not in the user list, because they would get the old one (rule 5)', () => {
  const app = fresh();
  const { former, other } = pickFormer(app);
  const before = snapshot(app);
  const r = app.call('swapOut', other.person, other.serial, former.serial, { trade: true }).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /no longer in the user list/);
  assert.strictEqual(snapshot(app), before);
  // without a trade the old user simply loses the device, which is allowed
  assert.strictEqual(app.call('swapOut', other.person, other.serial, former.serial).value.ok, true);
});

test('Triangle swap refuses when one of the three is not in the user list (rule 5)', () => {
  const app = fresh();
  const P = app.people();
  const three = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && P[d.person]).slice(0, 3);
  assert.strictEqual(three.length, 3);
  const S = app.ctx.Store, rowOf = S.read('Devices').find((d) => d.serial === three[2].serial);
  S.commit({ updates: [{ tab: 'Devices', row: rowOf._row, record: Object.assign({}, rowOf, { person: 'a.leaver@nssk12.org' }) }] });
  const now = three.map((d) => app.dev(d.serial));
  const moves = [{ serial: now[0].serial, person: now[1].person }, { serial: now[1].serial, person: now[2].person }, { serial: now[2].serial, person: now[0].person }];
  const before = snapshot(app);
  const r = app.call('triangleSwap', moves).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /no longer in the user list/);
  assert.strictEqual(snapshot(app), before);
});

// --- Swap -------------------------------------------------------------------------------------------

test('Swap with a free loaner asks "becomes a personal device"; after the answer the loaner is the user\'s own, with no number (rules 55, 69)', () => {
  const app = fresh();
  const P = app.people();
  const a = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && P[d.person] && P[d.person].role === 'student' && P[d.person].suspended !== 'yes');
  const l = app.dev('FXW6W40'); // NPS library loaner L1, no user
  assert.deepStrictEqual([l.role, l.number, l.person], ['library loaner', 'L1', '']);
  const before = snapshot(app);
  const ask = app.call('swapDevices', a.serial, l.serial).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual(plain(ask.personal), { role: 'library loaner', number: 'L1', serial: l.serial });
  assert.strictEqual(snapshot(app), before, 'a question writes nothing');
  const done = app.call('swapDevices', a.serial, l.serial, { personalOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.deepStrictEqual([app.dev(l.serial).person, app.dev(l.serial).role, app.dev(l.serial).number], [a.person, 'assigned', '']);
  assert.deepStrictEqual([app.dev(a.serial).person, app.dev(a.serial).role], ['', 'spare']);
});

test('Swap that would give a device to a suspended account asks first; "Assign anyway" swaps (rule 69)', () => {
  const app = fresh();
  const s = suspendedDevice(app), o = assignedStudent(app, s.school, s.serial);
  const before = snapshot(app);
  const ask = app.call('swapDevices', s.serial, o.serial).value;
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.suspended.email, s.person);
  assert.strictEqual(snapshot(app), before);
  const done = app.call('swapDevices', s.serial, o.serial, { suspendedOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.deepStrictEqual([app.dev(o.serial).person, app.dev(s.serial).person], [s.person, o.person]);
});

test('Swap between students of two schools asks about both devices at once; Keep leaves them, Move takes each to its new user\'s school', () => {
  const app = fresh();
  const a = assignedStudent(app, 'NPS'), b = assignedStudent(app, 'NHS');
  const before = snapshot(app);
  const ask = app.call('swapDevices', a.serial, b.serial).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual([ask.school.serial, ask.school.from, ask.school.to], [a.serial, 'NPS', 'NHS']);
  assert.deepStrictEqual(plain(ask.school.also.map((x) => [x.serial, x.from, x.to])), [[b.serial, 'NHS', 'NPS']], 'the second device is named in the same question');
  assert.strictEqual(snapshot(app), before);
  assert.strictEqual(app.call('swapDevices', a.serial, b.serial, { schoolMove: 'keep' }).value.ok, true);
  assert.deepStrictEqual([app.dev(a.serial).school, app.dev(b.serial).school], ['NPS', 'NHS']);
  assert.deepStrictEqual([app.dev(a.serial).person, app.dev(b.serial).person], [b.person, a.person]);
  assert.strictEqual(app.call('swapDevices', a.serial, b.serial, { schoolMove: 'move' }).value.ok, true, 'swap them back, moving');
  assert.deepStrictEqual([app.dev(a.serial).school, app.dev(b.serial).school], ['NPS', 'NHS'], 'each person\'s own device is back at their own school');
});

// --- Swap out ---------------------------------------------------------------------------------------

test('Swap out to a suspended account asks "account suspended" first (rule 69)', () => {
  const app = fresh();
  const old = suspendedDevice(app), sp = spare(app, old.school);
  const before = snapshot(app);
  const ask = app.call('swapOut', old.person, old.serial, sp.serial).value;
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.suspended.email, old.person);
  assert.strictEqual(snapshot(app), before);
  const done = app.call('swapOut', old.person, old.serial, sp.serial, { suspendedOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.dev(sp.serial).person, old.person);
});

test('Swap out of an NHS student onto an NPS spare asks "move the device?"; Move takes the spare to NHS, Keep leaves it at NPS', () => {
  const app = fresh();
  const old = assignedStudent(app, 'NHS'), sp = spare(app, 'NPS');
  const before = snapshot(app);
  const ask = app.call('swapOut', old.person, old.serial, sp.serial).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual([ask.school.serial, ask.school.from, ask.school.to], [sp.serial, 'NPS', 'NHS']);
  assert.strictEqual(snapshot(app), before);
  assert.strictEqual(app.call('swapOut', old.person, old.serial, sp.serial, { schoolMove: 'move' }).value.ok, true);
  assert.deepStrictEqual([app.dev(sp.serial).school, app.dev(sp.serial).person], ['NHS', old.person]);
  const app2 = fresh();
  const old2 = assignedStudent(app2, 'NHS'), sp2 = spare(app2, 'NPS');
  assert.strictEqual(app2.call('swapOut', old2.person, old2.serial, sp2.serial, { schoolMove: 'keep' }).value.ok, true);
  assert.deepStrictEqual([app2.dev(sp2.serial).school, app2.dev(sp2.serial).person], ['NPS', old2.person]);
});

test('Swap out with a lab station or kiosk as the new device asks "becomes a personal device" (rules 32, 55)', () => {
  const app = fresh();
  const old = assignedStudent(app, 'NPS'), station = app.rows('Devices').find((d) => d.role === 'lab station' && d.school === 'NPS' && d.number);
  const ask = app.call('swapOut', old.person, old.serial, station.serial).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual(plain(ask.personal), { role: 'lab station', number: station.number, serial: station.serial });
  assert.strictEqual(app.call('swapOut', old.person, old.serial, station.serial, { personalOk: true }).value.ok, true);
  assert.deepStrictEqual([app.dev(station.serial).role, app.dev(station.serial).number, app.dev(station.serial).person], ['assigned', '', old.person]);
});

test('Swap out with trade asks about the person who gets the old device too (a suspended account)', () => {
  const app = fresh();
  const s = suspendedDevice(app), mine = assignedStudent(app, s.school, s.serial);
  const ask = app.call('swapOut', mine.person, mine.serial, s.serial, { trade: true }).value;
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.suspended.email, s.person, 'the suspended account is the one who would get the old device');
  const done = app.call('swapOut', mine.person, mine.serial, s.serial, { trade: true, suspendedOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.deepStrictEqual([app.dev(s.serial).person, app.dev(mine.serial).person], [mine.person, s.person]);
});

// --- Triangle swap ----------------------------------------------------------------------------------

test('Triangle swap asks the same questions for each device that gets a new user (a suspended account)', () => {
  const app = fresh();
  const P = app.people();
  const s = suspendedDevice(app);
  const others = app.rows('Devices').filter((d) => d.school === s.school && d.role === 'assigned' && d.person && P[d.person] && P[d.person].suspended !== 'yes' && d.serial !== s.serial).slice(0, 2);
  const three = [s].concat(others);
  const moves = [{ serial: three[0].serial, person: three[1].person }, { serial: three[1].serial, person: three[2].person }, { serial: three[2].serial, person: three[0].person }];
  const before = snapshot(app);
  const ask = app.call('triangleSwap', moves).value;
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.suspended.email, s.person);
  assert.strictEqual(snapshot(app), before);
  const done = app.call('triangleSwap', moves, { suspendedOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.dev(three[2].serial).person, s.person);
});

// --- the replacement on Delete (rule 56) ---------------------------------------------------------------

test('Delete with a replacement for a suspended student asks "account suspended" first, like Assign (rule 69)', () => {
  const app = fresh();
  const d = suspendedDevice(app), sp = spare(app, d.school);
  const before = snapshot(app);
  const ask = app.call('deleteDevice', d.serial, 'broken: screen', { replacement: sp.serial }).value;
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.suspended.email, d.person);
  assert.strictEqual(snapshot(app), before);
  const done = app.call('deleteDevice', d.serial, 'broken: screen', { replacement: sp.serial, suspendedOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.dev(sp.serial).person, d.person);
  assert.ok(app.gone(d.serial));
});

test('Delete with a replacement for a student whose school is not the device\'s asks "move the replacement?" (rule 69)', () => {
  const app = fresh();
  const nhsKid = freeStudent(app, 'NHS'), dev = spare(app, 'NPS');
  assert.strictEqual(app.call('assignDevice', dev.serial, nhsKid.email, { schoolMove: 'keep' }).value.ok, true, 'an NHS student holding an NPS device');
  const repl = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person);
  const ask = app.call('deleteDevice', dev.serial, 'lost: not returned', { replacement: repl.serial }).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual([ask.school.serial, ask.school.from, ask.school.to], [repl.serial, 'NPS', 'NHS']);
  assert.strictEqual(app.call('deleteDevice', dev.serial, 'lost: not returned', { replacement: repl.serial, schoolMove: 'move' }).value.ok, true);
  assert.deepStrictEqual([app.dev(repl.serial).school, app.dev(repl.serial).person], ['NHS', nhsKid.email]);
});

// --- Assign: a lab station or a kiosk becomes personal too (rules 32, 55, 69) ------------------------------

test('Assign on a lab station asks "becomes a personal device"; after the answer it is the student\'s own and its number is free', () => {
  const app = fresh();
  const st = app.rows('Devices').find((d) => d.role === 'lab station' && d.school === 'NPS' && d.number);
  const p = students(app, 'NPS')[0];
  const before = snapshot(app);
  const ask = app.call('assignDevice', st.serial, p.email).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual(plain(ask.personal), { role: 'lab station', number: st.number, serial: st.serial });
  assert.strictEqual(snapshot(app), before);
  assert.strictEqual(app.call('assignDevice', st.serial, p.email, { personalOk: true }).value.ok, true);
  assert.deepStrictEqual([app.dev(st.serial).role, app.dev(st.serial).number, app.dev(st.serial).person], ['assigned', '', p.email]);
  assert.ok(!app.rows('Devices').some((d) => d.school === 'NPS' && d.number === st.number), 'the number is free');
});

test('Assign on a kiosk asks first too', () => {
  const app = fresh();
  const k = app.rows('Devices').find((d) => d.role === 'kiosk' && d.school === 'NPS');
  const p = students(app, 'NPS')[0];
  const ask = app.call('assignDevice', k.serial, p.email).value;
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.personal.role, 'kiosk');
  assert.strictEqual(app.dev(k.serial).person, '');
  assert.strictEqual(app.call('assignDevice', k.serial, p.email, { personalOk: true }).value.ok, true);
});

test('the assignments import asks the same personal question as Assign does, from the same helper', () => {
  const app = fresh();
  const A = app.ctx.Actions;
  ['library loaner', 'repair loaner', 'sub loaner', 'staff loaner', 'lab station', 'kiosk', 'server', 'equipment'].forEach((role) => {
    assert.ok(A.personalAsk({ serial: 'X', role, number: '' }), role + ' asks');
  });
  ['assigned', 'spare'].forEach((role) => assert.strictEqual(A.personalAsk({ serial: 'X', role, number: '' }), null, role + ' does not ask'));
  assert.strictEqual(app.ctx.ImportAssign.PERSONAL, undefined, 'the import has no list of its own');
});

// --- the school asked about is the one the Google OU names (rules 46, 63) ---------------------------------------

test('Assign asks about the school the student\'s OU names, not IIQ\'s: an NPS class-year OU with IIQ saying NHS asks nothing at NPS', () => {
  const app = fresh();
  const p = students(app, 'NPS').find((x) => /^\/NPS\/Students\/\d{4}$/.test(x.orgUnit));
  assert.ok(p, 'an NPS student in an NPS class-year OU with no device');
  setPerson(app, p.email, { school: 'NHS', schoolSource: 'IIQ' }); // IIQ lags behind Google
  const sp = spare(app, 'NPS');
  const r = app.call('assignDevice', sp.serial, p.email).value;
  assert.strictEqual(r.ok, true, 'no question: the OU says NPS and the device is at NPS ' + JSON.stringify(r.school));
  assert.strictEqual(app.dev(sp.serial).school, 'NPS');
});

test('Assign asks to move the device to the OU\'s school, and Move takes it there, whatever IIQ says', () => {
  const app = fresh();
  const p = students(app, 'NPS').find((x) => /^\/NPS\/Students\/\d{4}$/.test(x.orgUnit));
  setPerson(app, p.email, { school: 'NPS', orgUnit: p.orgUnit.replace('/NPS/', '/NHS/') }); // Google moved the class to NHS; IIQ still says NPS
  const sp = spare(app, 'NPS');
  const ask = app.call('assignDevice', sp.serial, p.email).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual([ask.school.from, ask.school.to], ['NPS', 'NHS']);
  assert.strictEqual(app.call('assignDevice', sp.serial, p.email, { schoolMove: 'move' }).value.ok, true);
  assert.strictEqual(app.dev(sp.serial).school, 'NHS');
  const sp2 = spare(app, 'NHS');
  assert.strictEqual(app.call('assignDevice', sp2.serial, p.email, { others: 'keep' }).value.ok, true, 'a device already at the OU\'s school needs no question');
});

test('A Transition Academy student in the school\'s Transition OU belongs to that school, whatever IIQ says', () => {
  const app = fresh();
  const p = freeStudent(app, 'NHS');
  setPerson(app, p.email, { school: 'NHS', orgUnit: '/NPS/Students/Transition', transition: 'yes' });
  const atNps = spare(app, 'NPS');
  assert.strictEqual(app.call('assignDevice', atNps.serial, p.email).value.ok, true, 'an NPS device needs no question');
  const atNhs = spare(app, 'NHS');
  const ask = app.call('assignDevice', atNhs.serial, p.email).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual([ask.school.from, ask.school.to], ['NHS', 'NPS']);
});

test('there is one function for the school of an OU and one for the school of a student: Actions, Audit and Import use them', () => {
  const fs = require('fs'), path = require('path');
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'apps-script', f), 'utf8');
  assert.doesNotMatch(src('Actions.js'), /split\('\/'\)\[1\]/, 'Actions parses no OU of its own');
  assert.doesNotMatch(src('Actions.js'), /p\.school === d\.school/, 'schoolMoveTo does not compare IIQ\'s school');
  assert.match(src('Actions.js'), /Core\.studentPlace/);
  assert.match(src('Actions.js'), /Core\.schoolOfOu/);
  assert.match(src('Audit.js'), /Core\.schoolOfOu/);
  assert.doesNotMatch(src('Import.js'), /\.school\b[^;\n]*\borgUnit/, 'Import parses no OU');
});

// --- googleHolds ---------------------------------------------------------------------------------------------------

function google(app, fields) { app.g.patchDevice('FXJ4NP1', Object.assign({ annotatedUser: '', annotatedAssetId: '', annotatedLocation: '' }, fields)); }

test('googleHolds finds the school of an OU that names the school instead of its code', () => {
  const app = fresh();
  assert.strictEqual(app.ctx.Core.schoolOfOu('/Middle school/Students/2031'), 'NPS');
  app.g.moveDevices(['FXJ4NP1'], '/Middle school/Students/2031');
  const h = plain(app.call('googleHolds', 'FXJ4NP1').value);
  assert.strictEqual(h.school, 'NPS');
  assert.strictEqual(app.ctx.Core.schoolOfOu('/Nowhere/Students/2031'), '', 'an OU no school owns is no school');
});

test('googleHolds suggests a loaner or station number only from an Asset ID shaped like one: the role\'s letter, then digits', () => {
  const app = fresh();
  const suggest = (asset) => { google(app, { annotatedAssetId: asset }); return plain(app.call('googleHolds', 'FXJ4NP1').value.suggest); };
  assert.deepStrictEqual(suggest('S31'), { kind: 'numbered', role: 'lab station', number: 'S31' });
  assert.deepStrictEqual(suggest('l99'), { kind: 'numbered', role: 'library loaner', number: 'L99' }); // a number no NPS device holds
  assert.deepStrictEqual(suggest('R99'), { kind: 'numbered', role: 'repair loaner', number: 'R99' });
  assert.deepStrictEqual(suggest('K-HALL'), { kind: 'numbered', role: 'kiosk', number: 'K-HALL' });
  ['SURFACE3', 'LIB-CART', 'S', 'S1A', 'L-7', 'RED1', 'KIOSK', 'S12345', 'K-', 'Z9'].forEach((a) => assert.deepStrictEqual(suggest(a), { kind: 'spare' }, a + ' is no loaner or station number'));
});

test('a devices import does not pre-fill a role from an Asset ID that is no loaner or station number', () => {
  const app = fresh(ADMIN);
  const review = (asset) => {
    google(app, { annotatedAssetId: asset });
    app.ctx.Copies && runCopies(app, ['gadminDevices']);
    return app.call('previewImport', 'Service Tag,Model,School,Role,Room,Warranty End,Email\nFXJ4NP1,Chromebook,NPS,,,,\n', 'devices', {}).value.rows[0];
  };
  const odd = review('SURFACE3');
  assert.strictEqual(odd.google.suggest.kind, 'spare', JSON.stringify(odd.google));
  assert.notStrictEqual(odd.role, 'lab station');
  const real = review('S31');
  assert.deepStrictEqual(plain(real.google.suggest), { kind: 'numbered', role: 'lab station', number: 'S31' });
});

test('a Swap between students of two schools can be answered device by device: schoolMoves moves one and keeps the other; a device with no answer is still asked', () => {
  const app = fresh();
  const a = assignedStudent(app, 'NPS'), b = assignedStudent(app, 'NHS');
  const half = app.call('swapDevices', a.serial, b.serial, { schoolMoves: { [a.serial]: 'move' } }).value;
  assert.strictEqual(half.ok, false, 'the second device has no answer yet');
  assert.strictEqual(half.school.serial, b.serial);
  assert.strictEqual(half.school.also, undefined, 'only the open device is named');
  assert.strictEqual(app.dev(a.serial).school, 'NPS', 'nothing was written');
  const done = app.call('swapDevices', a.serial, b.serial, { schoolMoves: { [a.serial]: 'move', [b.serial]: 'keep' } }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.deepStrictEqual([app.dev(a.serial).school, app.dev(b.serial).school], ['NHS', 'NHS'], 'a moved to its new user\'s school, b kept where it was');
  assert.deepStrictEqual([app.dev(a.serial).person, app.dev(b.serial).person], [b.person, a.person]);
});
