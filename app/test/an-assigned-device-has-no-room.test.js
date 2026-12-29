// Owner decision 2026-12-28 (Jake): "explicitly disable room field for user-assigned devices". A device with the role "assigned" has no room, a desktop
// too; the other roles keep their rules (a kiosk, equipment and a desktop need one, the rest may have one). Edit, Fill in, Add and the imports refuse a
// typed room on an assigned device; Bulk "Change room" skips it; giving a device to a person clears its room in the same transaction, after saying
// so; unassigning a desktop asks for a room again; Undo keeps the room with the person, role and number; Audit never names an assigned device for a
// room.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const SENTENCE = 'An assigned device has no room.';
const plain = (x) => JSON.parse(JSON.stringify(x));

const fresh = () => runCopies(makeApp({ as: ADMIN }));
const device = (app, serial) => app.rows('Devices').find((d) => d.serial === serial);
const assignedAt = (app, school) => app.rows('Devices').find((d) => d.school === school && d.role === 'assigned' && d.person);
const spareAt = (app, school) => app.rows('Devices').find((d) => d.school === school && d.role === 'spare');
const staffAt = (app, school) => app.rows('People').find((p) => p.school === school && p.role === 'staff' && !p.suspended);
// A lab station at NHS that PDQ reports as a desktop: it needs a room, and an assigned device does not.
const desktop = (app) => {
  const chassis = new Set(app.rows('PDQ_Copy').filter((w) => /desktop|tower|space-saving|all in one/i.test(w.chassis)).map((w) => w.serial));
  return app.rows('Devices').find((d) => d.school === 'NHS' && d.role === 'lab station' && chassis.has(d.serial));
};
const give = (app, serial, email, extra) => app.call('assignDevice', serial, email, Object.assign({ personalOk: true, roomOk: true, others: 'keep' }, extra || {})).value;

test('an assigned device never needs a room, a desktop too; unassigned, a desktop needs one again', () => {
  const app = fresh();
  const core = app.ctx.Core;
  assert.strictEqual(core.roomWhy({ role: 'assigned' }, { chassis: 'Desktop' }), '');
  assert.strictEqual(core.roomWhy({ role: 'assigned' }, null), '');
  assert.strictEqual(core.roomWhy({ role: 'spare' }, { chassis: 'Desktop' }), 'desktop');
  assert.strictEqual(core.roomWhy({ role: 'kiosk' }, null), 'kiosk');
  assert.strictEqual(core.roomWhy({ role: 'equipment' }, null), 'equipment');
  assert.strictEqual(core.roomWhy({ role: 'spare' }, { chassis: 'Notebook' }), '');
});

test('Edit refuses a typed room on an assigned device with the sentence; a blank or an unrelated edit goes through', () => {
  const app = fresh();
  const d = assignedAt(app, 'NPS');
  const r = app.call('editDevice', d.serial, { room: 'Room 12' }).value;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.noRoom, true);
  assert.match(r.message, new RegExp('^' + SENTENCE.replace(/\./g, '\\.')));
  assert.strictEqual(device(app, d.serial).room, '', 'nothing was written');
  assert.ok(app.call('editDevice', d.serial, { notes: 'new case' }).value.ok);
  assert.ok(app.call('editDevice', d.serial, { room: '' }).value.ok, 'clearing is allowed: it leaves a device with no room');
});

test('Fill in refuses a typed room on an assigned device', () => {
  const app = fresh();
  const bare = assignedAt(app, 'NPS');
  app.byHand('Devices', bare.serial, { school: '' }); // a device with no school exists only by an edit in the Sheet (rule 6)
  assert.ok(device(app, bare.serial).school === '' && device(app, bare.serial).role === 'assigned', 'a device with no school');
  const r = app.call('fillDevice', bare.serial, { school: 'NPS', room: 'Room 12' }, {}).value;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.noRoom, true);
  assert.ok(app.call('fillDevice', bare.serial, { school: 'NPS' }, {}).value.ok, 'the same fill without a room goes through');
});

test('Add refuses a typed room when the device is added assigned to a person', () => {
  const app = fresh();
  const p = staffAt(app, 'NPS');
  const r = app.call('addDevice', { serial: 'FXNOROOM1', school: 'NPS', person: p.email, model: 'Dell 3120', room: 'Room 12' }, { suspendedOk: true, personalOk: true, roomOk: true }).value;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.noRoom, true);
  assert.ok(!device(app, 'FXNOROOM1'));
  const ok = app.call('addDevice', { serial: 'FXNOROOM1', school: 'NPS', person: p.email, model: 'Dell 3120' }, { suspendedOk: true, personalOk: true }).value;
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.strictEqual(device(app, 'FXNOROOM1').room, '');
});

test('a Devices import row that names a user and a room is a problem on the row, and importing it without the room goes through', () => {
  const app = fresh();
  const p = staffAt(app, 'NPS');
  const csv = 'Service Tag,Model,School,Email,Room\n5CDNOROOM1,Dell 3120,NPS,' + p.email + ',Room 12\n5CDNOROOM2,Dell 3120,NPS,,';
  const row = app.call('previewImport', csv, 'devices', {}).value.rows[0];
  assert.strictEqual(row.status, 'problem');
  assert.strictEqual(row.problem, SENTENCE);
  assert.strictEqual(row.asks[0].kind, 'noRoom');
  const fixed = app.call('previewImport', csv, 'devices', { 2: { room: '' } }).value.rows[0];
  assert.notStrictEqual(fixed.status, 'problem', fixed.problem);
});

test('an assignments import refuses a typed room on a new device and says a held room is cleared on an existing one', () => {
  const app = fresh();
  const p = staffAt(app, 'NPS');
  const sp = spareAt(app, 'NPS');
  assert.ok(app.call('editDevice', sp.serial, { room: 'Store room' }).value.ok);
  const csv = 'Action,Serial,Email,School,Room\nadd,FXNOROOM9,' + p.email + ',NPS,Room 12\nadd,' + sp.serial + ',' + p.email + ',NPS,';
  const rows = app.call('previewImport', csv, 'assignments', {}).value.rows;
  assert.strictEqual(rows[0].status, 'problem');
  assert.ok(rows[0].asks.some((a) => a.kind === 'noRoom' && a.text === SENTENCE), JSON.stringify(rows[0].asks));
  assert.match(rows[1].text, /Its room .Store room. is cleared: an assigned device has no room\./);
  const run = app.call('runImport', csv, 'assignments', { 2: { skip: true } }).value;
  assert.ok(run.ok, JSON.stringify(run).slice(0, 300));
  assert.strictEqual(device(app, sp.serial).room, '');
  assert.strictEqual(device(app, sp.serial).role, 'assigned');
  assert.ok(app.rows('Log').some((l) => l.serial === sp.serial && l.field === 'room' && l.old === 'Store room' && l.new === ''), 'the Log line');
});

test('Bulk Change room skips an assigned device with that reason, changes the others, and still lets a blank clear a room', () => {
  const app = fresh();
  const a = assignedAt(app, 'NPS'), lab = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'lab station');
  const p = app.call('previewBulk', 'room', 'Room 12', [a.serial, lab.serial].join('\n')).value;
  const by = Object.fromEntries(p.rows.map((r) => [r.serial, r]));
  assert.strictEqual(by[a.serial].status, 'problem');
  assert.strictEqual(by[a.serial].text, SENTENCE);
  assert.strictEqual(by[lab.serial].status, 'change');
  const r = app.call('runBulk', 'room', 'Room 12', [a.serial, lab.serial].join('\n')).value;
  assert.ok(r.ok);
  assert.strictEqual(device(app, a.serial).room, '');
  assert.strictEqual(device(app, lab.serial).room, 'Room 12');
});

test('giving a device that has a room to a person asks first, then clears the room in the same transaction with its Log line', () => {
  const app = fresh();
  const p = staffAt(app, 'NPS'), sp = spareAt(app, 'NPS');
  assert.ok(app.call('editDevice', sp.serial, { room: 'Store room' }).value.ok);
  const ask = app.call('assignDevice', sp.serial, p.email, { others: 'keep' }).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual(plain(ask.roomClear), { serial: sp.serial, room: 'Store room' });
  assert.strictEqual(device(app, sp.serial).room, 'Store room', 'asking writes nothing');
  const first = app.call('askFirst', 'assignDevice', [sp.serial, p.email, { others: 'keep' }]).value;
  assert.ok(first.roomClear, 'the page asks it before its wait (rule 91)');
  const r = give(app, sp.serial, p.email);
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.message, /Room .Store room. was cleared on /);
  assert.strictEqual(device(app, sp.serial).room, '');
  const own = app.rows('Log').filter((l) => l.txId === r.txId && l.serial === sp.serial && l.field === 'room');
  assert.deepStrictEqual(own.map((l) => [l.old, l.new]), [['Store room', '']], 'one transaction, with its Log line');
});

test('a device with no room is given with no room question', () => {
  const app = fresh();
  const p = staffAt(app, 'NPS'), sp = spareAt(app, 'NPS');
  const r = app.call('assignDevice', sp.serial, p.email, { others: 'keep' }).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(!r.message.includes('cleared'));
});

test('Swap out and the replacement on Delete ask the same room question', () => {
  const app = fresh();
  const a = assignedAt(app, 'NPS'), sp = spareAt(app, 'NPS');
  assert.ok(app.call('editDevice', sp.serial, { room: 'Store room' }).value.ok);
  const so = app.call('swapOut', a.person, a.serial, sp.serial, { trade: false }).value;
  assert.ok(so.roomClear && so.roomClear.serial === sp.serial, JSON.stringify(so).slice(0, 300));
  const done = app.call('swapOut', a.person, a.serial, sp.serial, { trade: false, roomOk: true }).value;
  assert.ok(done.ok, JSON.stringify(done).slice(0, 300));
  assert.strictEqual(device(app, sp.serial).room, '');
});

test('an Undo of an assign brings the old room back, and an Undo of an unassign leaves the device assigned with no room', () => {
  const app = fresh();
  const p = staffAt(app, 'NPS'), sp = spareAt(app, 'NPS');
  assert.ok(app.call('editDevice', sp.serial, { room: 'Store room' }).value.ok);
  const as = give(app, sp.serial, p.email);
  assert.strictEqual(device(app, sp.serial).room, '');
  const pv = app.call('undoPreview', as.txId, '').value;
  assert.ok(pv.devices[0].back.some((b) => b.field === 'room' && b.to === 'Store room'), JSON.stringify(pv.devices[0].back));
  assert.ok(app.call('undoTransaction', as.txId, '', {}).value.ok);
  assert.deepStrictEqual([device(app, sp.serial).room, device(app, sp.serial).role, device(app, sp.serial).person], ['Store room', 'spare', '']);
  // The other way: an assigned device is unassigned and the Undo puts it back assigned, with no room.
  const a = assignedAt(app, 'NPS');
  const un = app.call('unassignDevice', a.serial, {}).value;
  assert.ok(un.ok, JSON.stringify(un));
  assert.ok(app.call('undoTransaction', un.txId, '', {}).value.ok);
  assert.deepStrictEqual([device(app, a.serial).role, device(app, a.serial).room], ['assigned', '']);
});

test('the room goes back with the person and role or not at all: given to someone else since, the old assign puts back nothing', () => {
  const app = fresh();
  const p = staffAt(app, 'NPS'), sp = spareAt(app, 'NPS');
  const other = app.rows('People').find((x) => x.school === 'NPS' && x.role === 'staff' && !x.suspended && x.email !== p.email);
  assert.ok(app.call('editDevice', sp.serial, { room: 'Store room' }).value.ok);
  const as = give(app, sp.serial, p.email);
  assert.ok(app.call('unassignDevice', sp.serial, {}).value.ok);
  assert.ok(give(app, sp.serial, other.email).ok);
  const pv = app.call('undoPreview', as.txId, '').value.devices[0];
  assert.deepStrictEqual(plain(pv.back.map((b) => b.field)), [], 'nothing goes back piece by piece');
  assert.ok(['person', 'role', 'room'].every((f) => pv.skipped.some((s) => s.field === f)), JSON.stringify(pv.skipped));
  assert.strictEqual(device(app, sp.serial).room, '');
});

test('an assign undone after the device was unassigned since moves nothing, the room included', () => {
  const app = fresh();
  const p = staffAt(app, 'NPS'), sp = spareAt(app, 'NPS');
  assert.ok(app.call('editDevice', sp.serial, { room: 'Store room' }).value.ok);
  const as = give(app, sp.serial, p.email);
  assert.ok(app.call('unassignDevice', sp.serial, {}).value.ok);
  const u = app.call('undoTransaction', as.txId, '', {}).value;
  assert.strictEqual(u.ok, false, 'the person and role already changed since (rule 17), so the room does not go back alone');
  assert.deepStrictEqual([device(app, sp.serial).role, device(app, sp.serial).person, device(app, sp.serial).room], ['spare', '', '']);
});

test('a room edit on its own is still undone on its own', () => {
  const app = fresh();
  const lab = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'lab station');
  const r = app.call('editDevice', lab.serial, { room: 'Room 12' }).value;
  assert.ok(app.call('editDevice', lab.serial, { notes: 'x' }).value.ok);
  assert.ok(app.call('undoTransaction', r.txId, '', {}).value.ok);
  assert.strictEqual(device(app, lab.serial).room, '');
});

test('unassigning a desktop asks for a room before anything is written, and takes the room typed; a laptop asks nothing', () => {
  const app = fresh();
  const d = desktop(app), p = staffAt(app, 'NHS');
  assert.ok(d, 'a desktop at NHS');
  assert.ok(app.call('editDevice', d.serial, { room: 'Lab 4' }).value.ok);
  assert.ok(give(app, d.serial, p.email).ok);
  assert.strictEqual(device(app, d.serial).room, '');
  const ask = app.call('askFirst', 'unassignDevice', [d.serial, {}]).value;
  assert.strictEqual(ask.needRoom, true);
  assert.strictEqual(ask.why, 'desktop');
  assert.strictEqual(ask.school, 'NHS');
  assert.strictEqual(device(app, d.serial).person, p.email, 'asking writes nothing');
  const real = app.call('unassignDevice', d.serial, {}).value;
  assert.strictEqual(real.needRoom, true);
  const ok = app.call('unassignDevice', d.serial, { room: 'Lab 4' }).value;
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.deepStrictEqual([device(app, d.serial).person, device(app, d.serial).room, device(app, d.serial).role], ['', 'Lab 4', 'spare']);
  const a = assignedAt(app, 'NPS'); // a laptop: no question
  assert.ok(app.call('unassignDevice', a.serial, {}).value.ok);
});

test('a swap, a bulk run and an Audit finding do not stop for the room: Audit asks for it afterwards', () => {
  const app = fresh();
  const d = desktop(app), p = staffAt(app, 'NHS');
  assert.ok(give(app, d.serial, p.email).ok);
  const bulk = app.call('runBulk', 'unassign', '', d.serial).value;
  assert.ok(bulk.ok, JSON.stringify(bulk).slice(0, 300));
  assert.strictEqual(device(app, d.serial).person, '');
  const f = app.call('auditList', 'NHS').value.findings.find((x) => x.check === 'incomplete' && x.serial === d.serial);
  assert.ok(f && /room \(a desktop needs one\)/.test(f.text), 'the Incomplete device finding asks for the room');
});

test('Audit never names an assigned device for a room: not as missing, not as off the list', () => {
  const app = fresh();
  const a = assignedAt(app, 'NPS'), lab = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'lab station');
  assert.ok(app.call('editDevice', lab.serial, { room: 'Old lab' }).value.ok);
  // A room an older version let an assigned device hold.
  const sheet = app.gas.book.getSheetByName('Devices');
  const head = sheet.rows[0], row = sheet.rows.find((r, i) => i > 0 && r[head.indexOf('Serial')] === a.serial);
  row[head.indexOf('Room')] = 'Old room';
  app.call('saveRooms', 'NPS', { add: ['Room 101'] });
  const f = app.call('auditList', 'NPS').value.findings;
  const off = f.find((x) => x.check === 'roomOffList');
  assert.deepStrictEqual(plain(off.devices), [lab.serial], 'only the lab station is named: the assigned device holds no room');
  assert.ok(!/Old room/.test(off.text));
  assert.ok(!f.some((x) => x.check === 'incomplete' && x.serial === a.serial), 'not missing a room');
  assert.deepStrictEqual(plain(app.call('roomsFromDevices', 'NPS').value.candidates.map((c) => c.room)), ['Old lab'], 'the room of an assigned device does not seed the list');
  assert.strictEqual(app.call('roomsState', 'NPS').value.schools.find((s) => s.code === 'NPS').offList, 1);
});

test('renaming a room does not touch an assigned device that still holds an old one', () => {
  const app = fresh();
  const a = assignedAt(app, 'NPS');
  const sheet = app.gas.book.getSheetByName('Devices');
  const head = sheet.rows[0], row = sheet.rows.find((r, i) => i > 0 && r[head.indexOf('Serial')] === a.serial);
  row[head.indexOf('Room')] = 'Rm 5';
  app.call('saveRooms', 'NPS', { add: ['Rm 5'] });
  const pv = app.call('previewRooms', 'NPS', { rename: [{ from: 'Rm 5', to: 'Room 5', devices: true }] }).value;
  assert.strictEqual(pv.renames[0].devices, 0);
});

test('a technician who is not an admin gets the same answers', () => {
  const app = fresh();
  app.as(TECH);
  const a = assignedAt(app, 'NPS');
  const r = app.call('editDevice', a.serial, { room: 'Room 12' }).value;
  assert.strictEqual(r.noRoom, true);
});

test('Audit\'s Fill in for an assigned device marks it assigned and never asks for a room, so the page draws the room field disabled with the note', () => {
  const app = fresh();
  const bare = assignedAt(app, 'NPS');
  app.byHand('Devices', bare.serial, { school: '' }); // by hand in the Sheet: the only way a device has no school (rule 6)
  assert.ok(device(app, bare.serial).school === '' && device(app, bare.serial).role === 'assigned', 'an assigned device with no school');
  const f = app.call('auditList', '').value.findings.find((x) => x.check === 'incomplete' && x.serial === bare.serial);
  assert.ok(f, 'the Incomplete device finding');
  assert.strictEqual(f.fixes[0].assigned, true);
  assert.deepStrictEqual(plain(f.fixes[0].need), ['school']);
  assert.strictEqual(f.fixes[0].roomNeeded, false);
});
