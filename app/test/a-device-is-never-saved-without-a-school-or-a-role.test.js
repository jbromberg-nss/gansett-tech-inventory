// ADR-0005 rule 6 (owner decision, 2026-12-28): every device, in inventory and in Deleted devices, has a school that exists in
// Management → Schools and a role. The check is made in the save itself (Store.commit, and Actions.run ahead of every question), so no
// path can skip it. A row that still has no school can only come from a hand edit of the Sheet: it takes no change but the Fill in that
// sets what is missing, and Bulk and the Dell warranty check leave it alone.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, publicFunctions, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const spare = (app) => app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.number);
const dev = (app, s) => app.rows('Devices').find((d) => d.serial === s);
const snapshot = (app) => JSON.stringify(['Devices', 'Deleted_Devices', 'Log', 'Waiting'].map((t) => app.rows(t)));
const complete = (row, schools) => !!row.school && schools.includes(row.school) && !!row.role && ['assigned', 'spare', 'library loaner', 'repair loaner', 'sub loaner', 'staff loaner', 'lab station', 'kiosk', 'equipment', 'server'].includes(row.role);

// --- the save itself -----------------------------------------------------------------------------------------

test('Store.commit refuses a device row with no school, a school that is not in Management → Schools, or no role, in inventory and in Deleted devices, and writes nothing', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  const d = spare(app);
  const before = snapshot(app);
  const row = (tab) => S.read(tab)[0];
  const gone = (() => { app.call('deleteDevice', d.serial, 'other: test', {}); return app.rows('Deleted_Devices').find((x) => x.serial === d.serial); })();
  const after = snapshot(app);
  const bad = [
    ['no school', { school: '' }, /has no school/],
    ['an unknown school', { school: 'ZZZ' }, /the school ZZZ, which is not in Management \u2192 Schools/],
    ['no role', { role: '' }, /has no role/],
    ['an unknown role', { role: 'toaster' }, /the role toaster/]
  ];
  bad.forEach(([name, patch, text]) => {
    const live = row('Devices');
    const asUpdate = { updates: [{ tab: 'Devices', row: live._row, record: Object.assign({}, live, patch) }] };
    const asAppend = { appends: [{ tab: 'Devices', record: Object.assign({}, live, { serial: 'NEWBAD01' }, patch) }] };
    const asDeleted = { appends: [{ tab: 'Deleted_Devices', record: Object.assign({}, gone, { serial: 'NEWBAD02' }, patch) }] };
    const asDeletedUpdate = { updates: [{ tab: 'Deleted_Devices', row: gone._row, record: Object.assign({}, gone, patch) }] };
    [asUpdate, asAppend, asDeleted, asDeletedUpdate].forEach((change, i) => {
      assert.throws(() => S.commit(change), (e) => text.test(e.message) && /^Pick (its|their) (school|role) first: /.test(e.message) && /Nothing was written\./.test(e.message), name + ' #' + i);
    });
  });
  assert.strictEqual(snapshot(app), after, 'nothing was written by any refused save');
  assert.notStrictEqual(before, after, 'the Delete itself did write');
});

test('one bad row refuses the whole save: the good rows in the same save are not written either, and the message names the device', () => {
  const app = makeApp({ as: TECH });
  const S = app.ctx.Store;
  const [a, b] = app.rows('Devices');
  const log = app.rows('Log').length;
  assert.throws(() => S.commit({
    updates: [{ tab: 'Devices', row: a._row, record: Object.assign({}, a, { notes: 'fine' }) }, { tab: 'Devices', row: b._row, record: Object.assign({}, b, { school: '' }) }],
    appends: [{ tab: 'Log', record: { txId: 'tx-x', when: '2026-12-28T10:00:00.000Z', tech: TECH, action: 'x', serial: b.serial, person: '', system: 'Record', field: 'school', old: b.school, 'new': '', result: 'done' } }]
  }), (e) => e.message.indexOf(b.serial + ' has no school') > 0);
  assert.strictEqual(dev(app, a.serial).notes, a.notes, 'the good row was not written');
  assert.strictEqual(app.rows('Log').length, log, 'nor its Log row');
});

test('a retire that moves deleted devices to a school added in the same save passes: the save knows the schools it is saving', () => {
  const app = makeApp({ as: ADMIN });
  app.schools();
  const st = () => app.call('schoolsState').value.schools;
  assert.ok(!app.call('saveSchools', st().concat([{ code: 'TMP', name: 'Temp school' }])).error);
  assert.ok(app.call('addDevice', { serial: 'SCHREQ01', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok);
  assert.ok(app.call('deleteDevice', 'SCHREQ01', 'e-waste: cracked', {}).value.ok);
  const next = st().filter((s) => s.code !== 'TMP').concat([{ code: 'NEW', name: 'New school' }]);
  const out = app.call('saveSchools', next, { deletedTo: 'NEW' });
  assert.ok(!out.error, out.error);
  assert.strictEqual(app.rows('Deleted_Devices').find((x) => x.serial === 'SCHREQ01').school, 'NEW');
});

test('every write of a cell goes through Store.commit: no other module writes a device row (so no module can skip the check)', () => {
  const dir = path.join(__dirname, '..', 'apps-script');
  const raw = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !/^Fake/.test(f)).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);
  const offenders = raw.filter(([f, src]) => f !== 'Store.js' && /\.(setValues|setValue|appendRow|insertRows?After|deleteRows?)\(|Sheets\.Spreadsheets\.(batchUpdate|Values)/.test(src.replace(/\/\/.*$/gm, '')));
  // District.js and LogIndex.js each write their own helper tab (the District settings, the Log's index header) and name no device tab.
  const own = ['District.js', 'LogIndex.js'];
  assert.deepStrictEqual(offenders.map(([f]) => f).filter((f) => !own.includes(f)), []);
  offenders.filter(([f]) => own.includes(f)).forEach(([f, src]) => assert.ok(!/Devices/.test(src.split('\n').filter((l) => /setValues/.test(l)).join('\n')), f + ' writes its own tab only'));
});

// --- a device the Sheet was edited to leave without a school ---------------------------------------------------

function damaged(patch) {
  const app = runCopies(makeApp({ as: TECH }));
  const d = spare(app);
  app.byHand('Devices', d.serial, patch || { school: '' });
  return { app, d };
}
const refusedWithFill = (r, d, what) => {
  assert.strictEqual(r.ok, false, JSON.stringify(plain(r)));
  assert.match(r.message, new RegExp('^Pick its ' + what + ' first: ' + d.serial + ' has no ' + what + ', and a device is never saved without a ' + what + '\\. Nothing was written\\.'));
  assert.ok(r.needFill, 'the page opens its Fill in box: ' + JSON.stringify(plain(r)));
  assert.strictEqual(r.needFill.serial, d.serial);
  assert.deepStrictEqual(plain(r.needFill.need), [what]);
  assert.doesNotMatch(r.needFill.text, /Fill in\u2026/, 'the box does not point at itself');
};

test('every change but Fill in is refused for a device with no school: the message names it, nothing is written, and the page is told to open Fill in', () => {
  const { app, d } = damaged();
  const person = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((x) => x.person === p.email));
  const other = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && x.serial !== d.serial);
  const calls = {
    assign: () => app.call('assignDevice', d.serial, person.email, {}),
    setRole: () => app.call('setRole', d.serial, 'library loaner', '', {}),
    editNotes: () => app.call('editDevice', d.serial, { notes: 'x' }, {}),
    editRoom: () => app.call('editDevice', d.serial, { room: 'Room 5' }, {}),
    setNotes: () => app.call('setDeviceNotes', d.serial, 'x', {}),
    delete: () => app.call('deleteDevice', d.serial, 'other: test', { warrantyOk: true }),
    swap: () => app.call('swapDevices', d.serial, other.serial, {})
  };
  Object.keys(calls).forEach((name) => {
    const before = snapshot(app);
    const r = calls[name]().value || {};
    assert.strictEqual(r.ok, false, name + ': ' + JSON.stringify(plain(r)));
    assert.match(r.message, /Pick (its|their) school first: /, name);
    assert.ok(r.message.indexOf(d.serial + ' has no school') > 0, name + ': ' + r.message);
    assert.strictEqual(snapshot(app), before, name + ' wrote nothing');
  });
  refusedWithFill(app.call('editDevice', d.serial, { notes: 'x' }, {}).value, d, 'school');
  assert.ok(!app.rows('Deleted_Devices').some((x) => x.serial === d.serial), 'Delete is refused too, so it never reaches Deleted devices without a school');
});

test('the Fill in the refusal points to is the one change a device with no school takes: it sets the school, and the same change then works', () => {
  const { app, d } = damaged();
  const refused = app.call('editDevice', d.serial, { notes: 'x' }, {}).value;
  assert.ok(refused.needFill);
  const filled = app.call('fillDevice', d.serial, { school: 'NHS' }, {}).value;
  assert.strictEqual(filled.ok, true, JSON.stringify(plain(filled)));
  assert.strictEqual(dev(app, d.serial).school, 'NHS');
  assert.strictEqual(app.call('editDevice', d.serial, { notes: 'x' }, {}).value.ok, true, 'the change that was refused goes through now');
});

test('a device with no role is refused the same way, naming the role', () => {
  const { app, d } = damaged({ role: '' });
  refusedWithFill(app.call('editDevice', d.serial, { notes: 'x' }, {}).value, d, 'role');
  assert.strictEqual(app.call('fillDevice', d.serial, { role: 'spare' }, {}).value.ok, true);
});

test('a device whose school is not in Management → Schools is refused too, naming that school', () => {
  const { app, d } = damaged({ school: 'ZZZ' });
  const r = app.call('editDevice', d.serial, { notes: 'x' }, {}).value;
  assert.strictEqual(r.ok, false);
  assert.ok(r.message.indexOf(d.serial + ' has the school ZZZ, which is not in Management \u2192 Schools') > 0, r.message);
  assert.deepStrictEqual(plain(r.needFill.need), ['school']);
});

test('the same refusal comes before the wait: asking first (rule 91) is refused too, with nothing written', () => {
  const { app, d } = damaged();
  const before = snapshot(app);
  const r = app.call('askFirst', 'editDevice', [d.serial, { notes: 'x' }, {}]).value;
  assert.strictEqual(r.ok, false, JSON.stringify(plain(r)));
  assert.match(r.message, /^Pick its school first/);
  assert.strictEqual(snapshot(app), before);
});

test('Bulk skips a device with no school, saying why, and still runs the others; a Bulk change of school does not rescue it', () => {
  const { app, d } = damaged();
  app.as(ADMIN);
  const ok = app.rows('Devices').filter((x) => x.school === 'NPS' && x.role === 'library loaner').slice(0, 2).map((x) => x.serial);
  const list = [d.serial].concat(ok).join('\n');
  ['room', 'school', 'delete', 'unassign'].forEach((action) => {
    const value = { room: 'Room 5', school: 'NHS', delete: 'e-waste pickup', unassign: '' }[action];
    const p = app.call('previewBulk', action, value, list).value;
    const row = p.rows.find((x) => x.serial === d.serial);
    assert.strictEqual(row.status, 'problem', action);
    assert.match(row.text, /^Pick its school first: it has no school \(Fill in\u2026 on its page or its Audit finding\)\./, action);
  });
  const run = app.call('runBulk', 'room', 'Room 5', list).value;
  assert.strictEqual(run.ok, true, JSON.stringify(plain(run)));
  ok.forEach((s) => assert.strictEqual(dev(app, s).room, 'Room 5', s));
  assert.strictEqual(dev(app, d.serial).room, '', 'the device with no school was left alone');
  assert.strictEqual(dev(app, d.serial).school, '', 'and was not given one');
});

test('the Dell warranty check leaves a device with no school alone and says so; asked for that device alone it is refused like any change', () => {
  const { app, d } = damaged();
  app.as(ADMIN);
  const solo = app.call('checkWarranty', d.serial).value;
  assert.strictEqual(solo.ok, false, JSON.stringify(plain(solo)));
  assert.match(solo.message, /^Pick its school first: /);
  assert.strictEqual(dev(app, d.serial).warrantyEnd, '', 'nothing written');
});

test('a Deleted_Devices row damaged by hand does not stop the nightly clean-up of the other rows', () => {
  const app = runCopies(makeApp({ as: TECH }));
  const [a, b] = app.rows('Devices').filter((x) => x.school === 'NPS' && x.role === 'spare' && !x.person && !x.number);
  assert.ok(app.call('deleteDevice', a.serial, 'other: test', {}).value.ok);
  assert.ok(app.call('deleteDevice', b.serial, 'other: test', {}).value.ok);
  app.byHand('Deleted_Devices', a.serial, { school: '' });
  assert.doesNotThrow(() => app.ctx.Actions.cleanDeleted());
  assert.doesNotThrow(() => app.ctx.Actions.backfillDeletedBy());
  assert.strictEqual(app.rows('Deleted_Devices').find((x) => x.serial === a.serial).school, '', 'the hand-damaged row is left for a person to correct');
});

// --- one walk over every public function ---------------------------------------------------------------------

// Every public function that can write a device row is named here with two calls: one that acts on a device the Sheet was edited to
// leave without a school (it must refuse or skip it and leave the row exactly as it was), and one that asks to blank a school or a role
// (it must be refused). After each call, no row of Devices or Deleted devices lacks a school that exists and a role, but the ones made
// by hand. A public function that is in neither list fails the first test until someone says which it is, as the gate test does.
const ROLES = ['assigned', 'spare', 'library loaner', 'repair loaner', 'sub loaner', 'staff loaner', 'lab station', 'kiosk', 'equipment', 'server'];
function world() {
  const app = runCopies(makeApp({ as: TECH }));
  const held = new Set(app.rows('Devices').filter((x) => x.person).map((x) => x.person));
  const kids = app.rows('Devices').filter((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && app.rows('People').some((p) => p.email === x.person && p.role === 'student' && p.suspended !== 'yes') &&
    app.rows('Devices').filter((y) => y.person === x.person).length === 1);
  const [e, b, c] = kids;
  const [d, gone] = app.rows('Devices').filter((x) => x.school === 'NPS' && x.role === 'spare' && !x.person && !x.number);
  const loan = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'library loaner');
  const free = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && p.suspended !== 'yes' && !held.has(p.email));
  assert.ok(app.call('deleteDevice', gone.serial, 'other: test', {}).value.ok);
  const filled = app.call('editDevice', e.serial, { notes: 'filled' }, {}).value; // a change to undo later
  const tx = filled.txId;
  [e, d, loan].forEach((x) => app.byHand('Devices', x.serial, { school: '' }));
  app.byHand('Deleted_Devices', gone.serial, { school: '' });
  return { app, e, b, c, d, loan, gone, free, tx, hand: [e.serial, d.serial, loan.serial, gone.serial] };
}
const ON_DAMAGED = {
  assignDevice: (w) => w.app.call('assignDevice', w.d.serial, w.free.email, {}),
  unassignDevice: (w) => w.app.call('unassignDevice', w.e.serial, {}),
  joinPeople: (w) => w.app.call('joinPeople', w.e.person, w.free.email), // refused: the owner has an account of their own; a join also goes through Actions.run's school-and-role check
  triangleSwap: (w) => w.app.call('triangleSwap', [{ serial: w.e.serial, person: w.b.person }, { serial: w.b.serial, person: w.c.person }, { serial: w.c.serial, person: w.e.person }], {}),
  swapDevices: (w) => w.app.call('swapDevices', w.e.serial, w.b.serial, {}),
  swapOut: (w) => w.app.call('swapOut', w.b.person, w.b.serial, w.d.serial, {}),
  setNumber: (w) => w.app.call('setNumber', w.loan.serial, 'L90', {}),
  setRole: (w) => w.app.call('setRole', w.d.serial, 'library loaner', '', {}),
  editDevice: (w) => w.app.call('editDevice', w.d.serial, { notes: 'x' }, {}),
  fillDevice: (w) => w.app.call('fillDevice', w.d.serial, { notes: 'x' }, {}), // a Fill in that leaves the school out is refused too
  setDeviceNotes: (w) => w.app.call('setDeviceNotes', w.d.serial, 'x', {}),
  deleteDevice: (w) => w.app.call('deleteDevice', w.d.serial, 'other: test', { warrantyOk: true }),
  undeleteDevice: (w) => w.app.call('undeleteDevice', w.gone.serial, {}),
  undoTransaction: (w) => w.app.call('undoTransaction', w.tx, '', {}),
  resyncDevice: (w) => w.app.call('resyncDevice', w.d.serial, {}),
  resyncDevices: (w) => w.app.call('resyncDevices', [w.d.serial, w.e.serial], {}),
  runBulk: (w) => w.app.as(ADMIN).call('runBulk', 'room', 'Room 5', [w.d.serial, w.loan.serial].join('\n')),
  checkWarranty: (w) => w.app.as(ADMIN).call('checkWarranty', w.e.serial)
};
const BLANKING = {
  addDevice: (app) => app.call('addDevice', { serial: 'WALKADD01', school: '', role: '', model: 'Dell 3120' }, {}),
  editDevice: (app, x) => app.call('editDevice', x.serial, { school: '', role: '' }, {}),
  fillDevice: (app, x) => app.call('fillDevice', x.serial, { school: '', role: '' }, {}),
  setRole: (app, x) => app.call('setRole', x.serial, '', '', {}),
  runBulk: (app, x) => app.as(ADMIN).call('runBulk', 'school', '', x.serial),
  runImport: (app) => app.as(ADMIN).call('runImport', 'Serial,Model,School,Role\nWALKIMP01,Dell 3120,,', 'devices', {}),
  saveSchools: (app) => app.as(ADMIN).call('saveSchools', [], {}),
  undoTransaction: (app) => app.call('undoTransaction', 'tx-nothing', '', {})
};
// Written by the tool without being asked for one device: the timed jobs and the set-up. Their writes also pass Store.commit.
const BY_THE_TOOL = ['nightly', 'weeklyWarranty', 'jobTick', 'setupSheet', 'setupTestCopy', 'checkAllWarranties', 'runSummerWrite', 'runImport', 'saveSchools', 'removeForGood', 'batchFix'];
// The rest write no device row: they read, write the Log or settings tabs, the Google Admin queue or another record, or only Google.
const NO_DEVICE_ROW = ['doGet', 'savePrefs', 'lookup', 'searchList', 'devicePage', 'personPage', 'network', 'merakiClient', 'askFirst', 'refreshUsers', 'usersStatus', 'googleHolds', 'logList',
  'undoPreview', 'exportLog', 'lookupHash', 'problemReport', 'setExports', 'modelList', 'saveModels', 'changeHashKey', 'archiveState', 'saveArchive', 'previewArchive', 'previewLogTrim', 'runLogTrim', 'archiveNow',
  'auditList', 'previewBatchFix', 'markSeen', 'auditEvidence', 'hideFinding', 'hideForDevice', 'hideForPerson', 'unhideFinding', 'setFlag', 'clearFlag', 'addManualUser', 'removeManualUser',
  'listTechs', 'saveTech', 'removeTech', 'status', 'testConnections', 'selectionGroups', 'previewBulk', 'calendarState', 'previewCalendar', 'saveCalendar', 'calendarStep', 'summerState', 'summerStep',
  'previewImport', 'importFiles', 'importFileText', 'importSample', 'exportRoster', 'importDone', 'setGAdminWrites', 'catchUpGAdmin', 'waitingWrites', 'approveWaiting', 'rejectWaiting', 'retryGAdminWrite', 'googleAdminProgress',
  'runCopy', 'exportTable', 'jobStatus', 'jobCancel', 'roleTest', 'installTriggers', 'districtState', 'previewDistrict', 'saveDistrict', 'schoolsState', 'previewSchools', 'checkSchoolOus', 'schoolHolds',
  'previewAuditFlags', 'saveAuditFlags', 'serverBuild', 'addDevice', 'dialogFacts', 'changedSince',
  // Rooms.js: these read, or write only a school's list of rooms (addRoom adds one name to it).
  'addRoom', 'previewRooms', 'roomLists', 'roomsFromDevices', 'roomsState'];
// saveRooms: a rename the admin ticked "change the devices too" writes the devices that hold the room, through Actions.run and so Store.commit,
// and only devices of that school (the test below walks it on a device with no school, as the walk above does for the others).
const BY_ROOM_RENAME = ['saveRooms'];

test('every public function is classified: one that can write a device row is walked below, the rest write none', () => {
  const names = publicFunctions(makeApp().ctx).sort();
  const known = Object.keys(ON_DAMAGED).concat(Object.keys(BLANKING), BY_THE_TOOL, BY_ROOM_RENAME, NO_DEVICE_ROW);
  assert.deepStrictEqual(names.filter((n) => !known.includes(n)), [], 'a new public function: say whether it can write a device row');
  assert.deepStrictEqual(known.filter((n) => !names.includes(n) && n !== 'setupTestCopy'), [], 'listed, but not a public function any more');
});

test('a room rename that changes the devices leaves a device with no school as the Sheet has it, and changes the others (saveRooms)', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const [a, b] = app.rows('Devices').filter((x) => x.school === 'NPS' && x.role === 'spare' && !x.person && !x.number);
  assert.ok(app.call('editDevice', a.serial, { room: 'Room 5' }, {}).value.ok);
  app.byHand('Devices', b.serial, { school: '', room: 'Room 5' });
  const was = JSON.stringify(dev(app, b.serial));
  const save = app.call('saveRooms', 'NPS', { add: ['Room 5'] }).value;
  assert.ok(save.ok, JSON.stringify(plain(save)).slice(0, 300));
  const r = app.call('saveRooms', 'NPS', { rename: [{ from: 'Room 5', to: 'Room 6', devices: true }] }).value;
  assert.ok(r.ok, JSON.stringify(plain(r)).slice(0, 300));
  assert.strictEqual(dev(app, a.serial).room, 'Room 6');
  assert.strictEqual(JSON.stringify(dev(app, b.serial)), was, 'the device with no school was not touched');
  app.rows('Devices').forEach((x) => { if (x.serial !== b.serial) assert.ok(complete(x, app.ctx.Core.SCHOOLS), x.serial); });
});

test('the Audit batch fix is Bulk\'s school change over the finding\'s devices, so it takes the same skip and the same save', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Audit.js'), 'utf8');
  assert.match(src.slice(src.indexOf('runBatch: function')), /^[^]{0,500}return Bulk\.run\(tech, 'school'/);
});

test('walk every public function that can write a device, on devices the Sheet was edited to leave without a school: each refuses or skips them and leaves every such row as it was', () => {
  Object.keys(ON_DAMAGED).forEach((name) => {
    const w = world();
    const was = JSON.stringify(w.hand.map((s) => w.app.rows('Devices').concat(w.app.rows('Deleted_Devices')).find((x) => x.serial === s)));
    const r = ON_DAMAGED[name](w);
    const out = r.value || r;
    ['Devices', 'Deleted_Devices'].forEach((tab) => w.app.rows(tab).forEach((row) => {
      if (w.hand.includes(row.serial)) return;
      assert.ok(complete(row, w.app.ctx.Core.SCHOOLS), name + ' left ' + tab + ' ' + row.serial + ' as school "' + row.school + '", role "' + row.role + '"');
    }));
    const now = JSON.stringify(w.hand.map((s) => w.app.rows('Devices').concat(w.app.rows('Deleted_Devices')).find((x) => x.serial === s)));
    assert.strictEqual(now, was, name + ' changed a row that has no school: ' + JSON.stringify(plain(r)).slice(0, 240));
    assert.ok(out.ok === false || (out.error) || /Left alone|skipped|Nothing to change|already matches|ready|no school|Pick its/i.test(JSON.stringify(plain(out))), name + ' says: ' + JSON.stringify(plain(out)).slice(0, 240));
  });
});

test('walk every public function that can write a device, asked to leave one without a school or a role: each is refused, and no row of Devices or Deleted devices lacks them', () => {
  const app = runCopies(makeApp({ as: TECH }));
  const schools = app.ctx.Core.SCHOOLS;
  const x = spare(app);
  Object.keys(BLANKING).forEach((name) => {
    const before = snapshot(app);
    const r = BLANKING[name](app, x);
    app.as(TECH);
    const out = r.value || r;
    assert.ok(r.error || out.ok === false || out.blocking, name + ' did not refuse: ' + JSON.stringify(plain(r)).slice(0, 240));
    ['Devices', 'Deleted_Devices'].forEach((tab) => app.rows(tab).forEach((row) => assert.ok(complete(row, schools), name + ' left ' + tab + ' ' + row.serial + ' without a school or a role')));
    assert.strictEqual(snapshot(app), before, name + ' wrote something while refusing');
  });
});
