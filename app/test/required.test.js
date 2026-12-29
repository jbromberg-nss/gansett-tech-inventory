// T46: school and role are required everywhere a device is entered or changed; a room is
// required for kiosks, equipment and desktops; Audit flags a spare that is not a Chromebook
// and is still in PDQ, and devices already in the record that lack what is required.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';
const find = (list, id) => list.findings.find((f) => f.id === id);

function app() { return makeApp({ as: ADMIN }); }
function dev(a, serial) { return a.rows('Devices').find((d) => d.serial === serial); }
// A record straight into the Devices tab (a device from before the rule, or an edit made elsewhere).
function put(a, rec) {
  const row = a.ctx.Schema.toRow('Devices', Object.assign({ updated: '' }, rec));
  a.gas.book.getSheetByName('Devices').rows.push(row);
}
function pdq(a, serial, chassis, extra) {
  a.ctx.Store.commit({ appends: [{ tab: 'PDQ_Copy', record: Object.assign({ serial, hostname: 'NPS-' + serial, model: 'OptiPlex', lastUser: '', lastSeen: '2026-12-08T10:00:00Z', mac: '', chassis, copied: 'x' }, extra || {}) }] });
}

// --- the rule itself -------------------------------------------------------------

test('a desktop is a PDQ desktop chassis; a laptop value wins; kiosks and equipment always need a room', () => {
  const { Core } = app().ctx;
  ['Desktop', 'Tower', 'Mini Tower', 'Small Form Factor', 'Space-Saving', 'All in One', 'Mini PC', 'Lunch Box', 'Space-Saving, Desktop']
    .forEach((c) => assert.strictEqual(Core.isDesktopChassis(c), true, c));
  ['Notebook', 'Convertible', 'Convertible, Docking Station', 'Laptop', 'Other', '', null, undefined]
    .forEach((c) => assert.strictEqual(Core.isDesktopChassis(c), false, String(c)));
  assert.strictEqual(Core.roomWhy({ role: 'kiosk' }, null), 'kiosk');
  assert.strictEqual(Core.roomWhy({ role: 'equipment' }, { chassis: 'Notebook' }), 'equipment');
  assert.strictEqual(Core.roomWhy({ role: 'spare' }, { chassis: 'Tower' }), 'desktop');
  assert.strictEqual(Core.roomWhy({ role: 'spare' }, { chassis: 'Notebook' }), '');
  assert.strictEqual(Core.roomWhy({ role: 'spare' }, null), '');
  assert.strictEqual(Core.roomRequired({ role: 'lab station' }, null), false);
  assert.strictEqual(Core.cleanRoom('  104  '), '104');
  assert.strictEqual(Core.cleanRoom('   '), '');
  assert.strictEqual(Core.cleanRoom('x'.repeat(80)).length, 60);
});

test('the nightly PDQ copy keeps the chassis; the device page says when a room is needed', () => {
  const a = runCopies(app());
  const rows = a.rows('PDQ_Copy');
  assert.ok(rows.some((r) => r.chassis === 'Notebook') && rows.some((r) => /^(Tower|Desktop)$/.test(r.chassis)), 'both kinds are in the fixtures');
  const tower = rows.find((r) => r.chassis === 'Tower' && dev(a, r.serial));
  assert.strictEqual(a.call('devicePage', tower.serial).value.roomRequired, dev(a, tower.serial).role === 'kiosk' ? 'kiosk' : 'desktop');
  const laptop = rows.find((r) => r.chassis === 'Notebook' && dev(a, r.serial) && !['kiosk', 'equipment'].includes(dev(a, r.serial).role));
  assert.strictEqual(a.call('devicePage', laptop.serial).value.roomRequired, '');
});

test('setup adds the Chassis column to a PDQ copy made before it, keeping its rows', () => {
  const a = app();
  const sh = a.gas.book.getSheetByName('PDQ_Copy');
  const old = a.ctx.Schema.tabs.PDQ_Copy.slice(0, -1);
  sh.rows = [old, ['5CDOLD1', 'NPS-X', 'Latitude', '', '', '', '', '', 'x']];
  sh.maxCols = old.length;
  a.gas.state.active = a.gas.state.owner;
  const r = a.call('setupSheet');
  assert.ok(r.value || !r.error, r.error);
  assert.strictEqual(sh.rows[0].join('|'), a.ctx.Schema.tabs.PDQ_Copy.join('|'));
  assert.strictEqual(sh.getMaxColumns(), a.ctx.Schema.tabs.PDQ_Copy.length);
  assert.strictEqual(a.rows('PDQ_Copy')[0].serial, '5CDOLD1');
  assert.strictEqual(a.rows('PDQ_Copy')[0].chassis, '');
});

test('setup still refuses a tab whose header differs from the schema', () => {
  const a = app();
  a.gas.book.getSheetByName('PDQ_Copy').rows[0][1] = 'Name';
  a.gas.state.active = a.gas.state.owner;
  assert.match(a.call('setupSheet').error, /header does not match the schema/);
});

// --- school and role -----------------------------------------------------------------

test('Edit refuses a blank or unknown school; other edits on the device still work', () => {
  const a = app();
  const serial = a.rows('Devices').find((d) => d.role === 'spare').serial;
  ['', '  ', 'Mars'].forEach((s) => assert.match(a.call('editDevice', serial, { school: s }).error, /^Pick a school\.$/));
  assert.strictEqual(a.call('editDevice', serial, { school: 'NHS' }).value.ok, true);
  assert.strictEqual(dev(a, serial).school, 'NHS');
  assert.strictEqual(a.call('editDevice', serial, { notes: 'shelf 3' }).value.ok, true);
});

test('Add device refuses a blank school or role', () => {
  const a = app();
  assert.match(a.call('addDevice', { serial: 'REQ00001', school: '', role: 'spare' }).error, /Pick a school/);
  assert.match(a.call('addDevice', { serial: 'REQ00001', school: 'NPS', role: '' }).error, /Pick a role/);
  assert.match(a.call('addDevice', { serial: 'REQ00001', school: 'NPS' }).error, /Pick a role/);
  assert.strictEqual(a.rows('Devices').some((d) => d.serial === 'REQ00001'), false);
});

test('Change role refuses a blank role; Fill in refuses a blank school or role and any other field', () => {
  const a = app();
  const serial = a.rows('Devices').find((d) => d.role === 'spare').serial;
  assert.match(a.call('setRole', serial, '', '').error, /Pick a role/);
  assert.match(a.call('fillDevice', serial, { school: '' }).error, /Pick a school/);
  assert.match(a.call('fillDevice', serial, { role: '' }).error, /Pick a role/);
  assert.match(a.call('fillDevice', serial, { notes: 'x' }).error, /cannot be filled in/);
});

test('Import: a blank role is a problem row (no longer a spare); an email makes it assigned; a blank school is a problem', () => {
  const a = app();
  const person = a.rows('People').find((p) => p.role === 'student').email;
  const p = a.call('previewImport', ['Serial,School,Role,Email',
    'IMP00001,NPS,,', 'IMP00002,NPS,Spare,', 'IMP00003,NPS,,' + person, 'IMP00004,,spare,', 'IMP00005,NPS,assigned,'].join('\n')).value;
  const by = (n) => p.rows.find((r) => r.serial === 'IMP0000' + n);
  assert.strictEqual(by(1).status, 'problem');
  assert.match(by(1).problem, /^Role is required: spare, library loaner/);
  assert.strictEqual(by(2).status, 'new');
  assert.deepStrictEqual([by(3).status, by(3).role], ['new', 'assigned']);
  assert.match(by(4).problem, /School must be one of/);
  assert.match(by(5).problem, /^Role must be one of/);
  assert.deepStrictEqual(p.counts, { 'new': 2, already: 0, problem: 3, skipped: 0, deleted: 0, undelete: 0 });
});

// --- room ------------------------------------------------------------------------------------

test('Add device: a kiosk or equipment needs a room; typed rooms are trimmed; a spare needs none', () => {
  const a = app();
  ['kiosk', 'equipment'].forEach((role, i) => {
    const r = a.call('addDevice', { serial: 'ROOM000' + i, school: 'NPS', role, room: '   ' }).value;
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.needRoom, true);
    assert.match(r.message, /^Type the room\. A (kiosk|equipment) needs one\.$/);
  });
  assert.strictEqual(a.rows('Devices').some((d) => /^ROOM000/.test(d.serial)), false, 'nothing was written');
  assert.strictEqual(a.call('addDevice', { serial: 'ROOM0001', school: 'NPS', role: 'kiosk', room: '  Cafeteria ' }).value.ok, true);
  assert.strictEqual(dev(a, 'ROOM0001').room, 'Cafeteria');
  assert.strictEqual(a.call('addDevice', { serial: 'ROOM0002', school: 'NPS', role: 'equipment', room: '104' }).value.ok, true);
  assert.strictEqual(a.call('addDevice', { serial: 'ROOM0003', school: 'NPS', role: 'spare' }).value.ok, true);
});

test('Add device: a desktop (PDQ chassis) needs a room whatever its role', () => {
  const a = app();
  pdq(a, 'DESK0001', 'Desktop');
  pdq(a, 'LAPT0001', 'Notebook');
  const r = a.call('addDevice', { serial: 'DESK0001', school: 'NPS', role: 'lab station' }).value;
  assert.deepStrictEqual([r.ok, r.needRoom, r.why], [false, true, 'desktop']);
  assert.strictEqual(a.call('addDevice', { serial: 'DESK0001', school: 'NPS', role: 'lab station', room: 'Lab 2' }).value.ok, true);
  assert.strictEqual(a.call('addDevice', { serial: 'LAPT0001', school: 'NPS', role: 'lab station' }).value.ok, true);
});

test('Edit room: a kiosk, equipment or desktop cannot lose its room; a laptop spare can; spaces count as blank', () => {
  const a = app();
  put(a, { serial: 'KIOSK001', school: 'NPS', role: 'kiosk', room: 'Library' });
  put(a, { serial: 'SPARE001', school: 'NPS', role: 'spare', room: 'Closet' });
  put(a, { serial: 'DESK0002', school: 'NPS', role: 'spare', room: 'Lab' });
  pdq(a, 'DESK0002', 'Tower');
  ['', '   '].forEach((v) => {
    assert.strictEqual(a.call('editDevice', 'KIOSK001', { room: v }).value.needRoom, true);
    assert.strictEqual(a.call('editDevice', 'DESK0002', { room: v }).value.why, 'desktop');
  });
  assert.strictEqual(dev(a, 'KIOSK001').room, 'Library');
  assert.strictEqual(a.call('editDevice', 'KIOSK001', { room: ' Gym ' }).value.ok, true);
  assert.strictEqual(dev(a, 'KIOSK001').room, 'Gym');
  assert.strictEqual(a.call('editDevice', 'SPARE001', { room: '  ' }).value.ok, true);
  assert.strictEqual(dev(a, 'SPARE001').room, '');
});

test('Change role to kiosk or equipment needs a room: refused without, saved with opts.room, or with a room already there', () => {
  const a = app();
  put(a, { serial: 'SPARE002', school: 'NPS', role: 'spare' });
  put(a, { serial: 'SPARE003', school: 'NPS', role: 'spare', room: 'Rm 12' });
  const no = a.call('setRole', 'SPARE002', 'equipment', '').value;
  assert.deepStrictEqual([no.ok, no.needRoom, no.why], [false, true, 'equipment']);
  assert.strictEqual(dev(a, 'SPARE002').role, 'spare');
  const yes = a.call('setRole', 'SPARE002', 'equipment', '', { room: ' Room 7 ' }).value;
  assert.strictEqual(yes.ok, true, JSON.stringify(yes));
  assert.deepStrictEqual([dev(a, 'SPARE002').role, dev(a, 'SPARE002').room], ['equipment', 'Room 7']);
  assert.strictEqual(a.call('setRole', 'SPARE003', 'kiosk', '').value.ok, true, 'it already has a room');
  assert.strictEqual(a.call('setRole', 'SPARE003', 'library loaner', '').value.ok, true, 'a role that needs none');
});

test('Fill in sets school, role and room in one transaction and refuses a result that is still incomplete', () => {
  const a = app();
  put(a, { serial: 'HOLE0001', school: '', role: '', room: '' });
  const no = a.call('fillDevice', 'HOLE0001', { school: 'NHS' }).value;
  assert.deepStrictEqual([no.ok, no.message], [false, 'Pick a role.']);
  const noRoom = a.call('fillDevice', 'HOLE0001', { school: 'NHS', role: 'kiosk' }).value;
  assert.strictEqual(noRoom.needRoom, true);
  assert.strictEqual(dev(a, 'HOLE0001').school, '', 'refused whole');
  const ok = a.call('fillDevice', 'HOLE0001', { school: 'NHS', role: 'kiosk', room: 'Cafe' }).value;
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.deepStrictEqual([dev(a, 'HOLE0001').school, dev(a, 'HOLE0001').role, dev(a, 'HOLE0001').room], ['NHS', 'kiosk', 'Cafe']);
  const tx = new Set(a.rows('Log').filter((l) => l.serial === 'HOLE0001').map((l) => l.txId));
  assert.strictEqual(tx.size, 1, 'one transaction, one Undo');
  assert.strictEqual(a.rows('Log').filter((l) => l.serial === 'HOLE0001' && l.system === 'Record').length >= 3, true);
});

test('Import: a kiosk or equipment row with no room is a problem; with a room it is new; a desktop row too', () => {
  const a = app();
  pdq(a, 'IMPD0001', 'Desktop');
  const p = a.call('previewImport', ['Serial,School,Role,Room',
    'IMPK0001,NPS,kiosk,', 'IMPK0002,NPS,kiosk,Front desk', 'IMPE0001,NPS,equipment,  ', 'IMPE0002,NPS,Equipment,Rm 3', 'IMPD0001,NPS,spare,', 'IMPS0001,NPS,spare,'].join('\n')).value;
  const by = (s) => p.rows.find((r) => r.serial === s);
  assert.match(by('IMPK0001').problem, /^Room is required: a kiosk needs one\.$/);
  assert.match(by('IMPE0001').problem, /^Room is required: a equipment needs one\.$|^Room is required: a equipment/);
  assert.match(by('IMPD0001').problem, /a desktop needs one/);
  ['IMPK0002', 'IMPE0002', 'IMPS0001'].forEach((s) => assert.strictEqual(by(s).status, 'new', s));
  assert.strictEqual(by('IMPK0002').number.startsWith('K-') || by('IMPK0002').number === '', true);
  assert.strictEqual(a.call('runImport', ['Serial,School,Role,Room', 'IMPK0002,NPS,kiosk, Front desk '].join('\n'), 'devices', {}).value.ok, true);
  assert.strictEqual(dev(a, 'IMPK0002').room, 'Front desk');
});

test('Bulk: change role to kiosk or equipment skips devices with no room; blank room is refused for devices that need one', () => {
  const a = app();
  put(a, { serial: 'BULK0001', school: 'NPS', role: 'spare', room: '' });
  put(a, { serial: 'BULK0002', school: 'NPS', role: 'spare', room: 'Rm 5' });
  put(a, { serial: 'BULK0003', school: 'NPS', role: 'kiosk', room: 'Hall' });
  put(a, { serial: 'BULK0004', school: 'NPS', role: 'spare', room: 'Closet' });
  const list = 'BULK0001 BULK0002';
  const p = a.call('previewBulk', 'role', 'equipment', list).value;
  assert.strictEqual(p.rows.find((r) => r.serial === 'BULK0001').status, 'problem');
  assert.match(p.rows.find((r) => r.serial === 'BULK0001').text, /^Give it a room first/);
  assert.strictEqual(p.rows.find((r) => r.serial === 'BULK0002').status, 'change');
  const run = a.call('runBulk', 'role', 'equipment', list).value;
  assert.strictEqual(run.ok, true, JSON.stringify(run));
  assert.deepStrictEqual([dev(a, 'BULK0001').role, dev(a, 'BULK0002').role], ['spare', 'equipment']);
  // Room blank: a kiosk is refused, a spare may lose its room.
  const r = a.call('previewBulk', 'room', '', 'BULK0003 BULK0004').value;
  assert.strictEqual(r.rows.find((x) => x.serial === 'BULK0003').status, 'problem');
  assert.match(r.rows.find((x) => x.serial === 'BULK0003').text, /^A kiosk needs a room/);
  assert.strictEqual(r.rows.find((x) => x.serial === 'BULK0004').status, 'change');
  assert.match(a.call('previewBulk', 'room', '', 'BULK0003').value.rows[0].text, /cannot be blank/);
});

test('a desktop that is unassigned needs a room again: the single Unassign asks, a bulk run does not stop (Audit asks afterwards)', () => {
  const a = app();
  const person = a.rows('People').find((p) => p.role === 'student').email;
  put(a, { serial: 'DESK0009', school: 'NPS', role: 'assigned', person });
  put(a, { serial: 'DESK0010', school: 'NPS', role: 'assigned', person: a.rows('People').filter((p) => p.role === 'student')[1].email });
  pdq(a, 'DESK0009', 'Desktop');
  pdq(a, 'DESK0010', 'Desktop');
  const ask = a.call('unassignDevice', 'DESK0009', {}).value; // owner decision 2026-12-28: an assigned device has no room, a desktop needs one once it has no user
  assert.strictEqual(ask.needRoom, true);
  assert.strictEqual(ask.why, 'desktop');
  assert.strictEqual(dev(a, 'DESK0009').person, person, 'asking wrote nothing');
  assert.strictEqual(a.call('unassignDevice', 'DESK0009', { room: 'Lab 1' }).value.ok, true);
  assert.strictEqual(dev(a, 'DESK0009').room, 'Lab 1');
  assert.strictEqual(a.call('runBulk', 'unassign', '', 'DESK0010').value.ok, true, 'a bulk run does not stop for the room');
  const f = find(a.call('auditList', '').value, 'incomplete:DESK0010');
  assert.ok(f && /room \(a desktop needs one\)/.test(f.text), 'the Incomplete device finding asks for it afterwards');
});

// --- Audit -----------------------------------------------------------------------------------------

test('Audit: a spare that is not a Chromebook and is still in PDQ is flagged (T73: a quiet Check, with a role change only; t73 tests the Chromebook Fix)', () => {
  const a = runCopies(app());
  a.as(TECH);
  const list = a.call('auditList', '').value;
  const flagged = list.findings.filter((f) => f.check === 'spareInPdq');
  const g = new Set(a.rows('GAdmin_Copy').map((r) => r.serial)), inPdq = new Set(a.rows('PDQ_Copy').map((r) => r.serial));
  const expected = a.rows('Devices').filter((d) => d.role === 'spare' && inPdq.has(d.serial) && !g.has(d.serial)).map((d) => 'spareInPdq:' + d.serial).sort();
  assert.ok(expected.length >= 2, 'the fixtures have Windows spares in PDQ');
  assert.deepStrictEqual(flagged.map((f) => f.id).sort(), expected);
  const f = flagged[0];
  assert.strictEqual(f.level, 'check');
  assert.match(f.text, /is not a Chromebook, and PDQ still lists it as /);
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Deliberately a spare', 'Change role…'], 'the answer (rule 88) and a role change');
  const change = f.fixes[1];
  assert.deepStrictEqual([change.fn, change.ask, change.noRoles, change.args], ['fillDevice', 'fill', ['spare', 'assigned'], [f.serial, {}, {}]]);
  // Chromebook spares and spares not in PDQ are not flagged.
  a.rows('Devices').filter((d) => d.role === 'spare' && g.has(d.serial)).forEach((d) => assert.ok(!find(list, 'spareInPdq:' + d.serial), d.serial));
});

test('Audit: Change role clears the finding at once; so does a nightly PDQ copy that no longer lists the device', () => {
  const a = runCopies(app());
  a.as(TECH);
  const f = a.call('auditList', '').value.findings.find((x) => x.check === 'spareInPdq');
  const r = a.call('fillDevice', f.serial, { role: 'staff loaner' }, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(!find(a.call('auditList', '').value, f.id), 'role changed');
  const g = a.call('auditList', '').value.findings.find((x) => x.check === 'spareInPdq');
  assert.ok(g, 'another spare is still flagged');
  const row = a.ctx.Store.read('PDQ_Copy').find((x) => x.serial === g.serial);
  a.ctx.Store.commit({ deletes: [{ tab: 'PDQ_Copy', row: row._row }] }); // what the copy does when PDQ drops it
  assert.ok(!find(a.call('auditList', '').value, g.id), 'gone from PDQ');
});

test('Audit: Change role to a kiosk asks for a room, and a desktop spare says a room is needed', () => {
  const a = app();
  put(a, { serial: 'SPD00001', school: 'NPS', role: 'spare', room: '' });
  pdq(a, 'SPD00001', 'Desktop');
  put(a, { serial: 'SPL00001', school: 'NPS', role: 'spare', room: '' });
  pdq(a, 'SPL00001', 'Notebook');
  a.as(TECH);
  const list = a.call('auditList', '').value;
  const changeRole = (id) => find(list, id).fixes.find((x) => x.label === 'Change role…');
  assert.strictEqual(changeRole('spareInPdq:SPD00001').roomNeeded, true);
  assert.strictEqual(changeRole('spareInPdq:SPL00001').roomNeeded, false);
  assert.strictEqual(a.call('fillDevice', 'SPL00001', { role: 'kiosk' }, {}).value.needRoom, true);
  assert.strictEqual(a.call('fillDevice', 'SPL00001', { role: 'kiosk', room: 'Front office' }, {}).value.ok, true);
});

test('Audit: a device in the record without a school, a role or a required room is flagged, with Fill in…', () => {
  const a = app();
  put(a, { serial: 'INC00001', school: '', role: 'spare', room: '' });
  put(a, { serial: 'INC00002', school: 'NPS', role: '', room: '' });
  put(a, { serial: 'INC00003', school: 'NPS', role: 'kiosk', room: '' });
  put(a, { serial: 'INC00004', school: 'NPS', role: 'lab station', room: '' });
  pdq(a, 'INC00004', 'Desktop');
  put(a, { serial: 'INC00005', school: 'NPS', role: 'kiosk', room: 'Hall' });
  put(a, { serial: 'INC00006', school: '', role: '', room: '' });
  a.as(TECH);
  const list = a.call('auditList', '').value;
  const text = (n) => find(list, 'incomplete:INC0000' + n).text;
  assert.match(text(1), /has no school\.$/);
  assert.match(text(2), /has no role\.$/);
  assert.match(text(3), /has no room \(a kiosk needs one\)\.$/);
  assert.match(text(4), /has no room \(a desktop needs one\)\.$/);
  assert.match(text(6), /has no school, no role\.$/);
  assert.ok(!find(list, 'incomplete:INC00005'));
  const fix = find(list, 'incomplete:INC00006').fixes[0];
  assert.deepStrictEqual([fix.fn, fix.ask, fix.need, fix.args], ['fillDevice', 'fill', ['school', 'role'], ['INC00006', {}, {}]]);
  assert.deepStrictEqual(find(list, 'incomplete:INC00003').fixes[0].need, ['room']);
  assert.strictEqual(find(list, 'incomplete:INC00001').level, 'check');
  assert.strictEqual(a.call('fillDevice', 'INC00006', { school: 'NES', role: 'spare' }, {}).value.ok, true);
  assert.ok(!find(a.call('auditList', '').value, 'incomplete:INC00006'), 'filled in');
});

test('Audit flags: both checks are in Management → Audit flags, on by default, and can be switched off', () => {
  const a = app();
  const flags = a.call('auditList', '').value.flags;
  ['spareInPdq', 'incomplete'].forEach((id) => assert.strictEqual(flags.find((f) => f.id === id).on, true, id));
  assert.strictEqual(flags.find((f) => f.id === 'spareInPdq').level, 'check');
  assert.strictEqual(flags.find((f) => f.id === 'incomplete').level, 'check');
  put(a, { serial: 'INC00007', school: '', role: 'spare', room: '' });
  assert.ok(find(a.call('auditList', '').value, 'incomplete:INC00007'));
  const list = flags.map((f) => ({ id: f.id, on: f.id === 'incomplete' ? false : f.on }));
  assert.ok(a.call('saveAuditFlags', list).value, 'saved');
  assert.ok(!find(a.call('auditList', '').value, 'incomplete:INC00007'), 'off');
});

test('Audit: hiding works on both new findings', () => {
  const a = app();
  put(a, { serial: 'INC00008', school: '', role: 'spare', room: '' });
  a.as(TECH);
  assert.strictEqual(a.call('hideFinding', 'incomplete:INC00008', 'known', 30).value.ok, true);
  assert.ok(find(a.call('auditList', '').value, 'incomplete:INC00008').hidden);
});
