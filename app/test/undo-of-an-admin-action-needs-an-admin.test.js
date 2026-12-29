// ADR-0005 rule 89 (jbromberg, 2026-12-22): "undoing admin stuff takes admin". Every function the Gate lets only an admin call, and that
// writes a Log transaction, is run here as an admin, and then a technician who is not an admin tries to undo what it wrote: the preview
// says "blocked" and the Undo is refused (denied), naming what it was and saying an admin must do it. Nothing is hand-listed in the test
// body: the functions are read from Code.js (serve_('admin', ...)), so a NEW admin-only function that is not in the table below fails the
// first test, and one that writes an action Actions.BIG_RUNS_ does not list fails the second until the action is listed there.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';   // Andrea Stella, NPS technician, not an admin

const CODE = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.js'), 'utf8');
const ADMIN_FUNCTIONS = [];
CODE.replace(/serve_\('admin', '(\w+)'/g, (m, name) => { if (ADMIN_FUNCTIONS.indexOf(name) < 0) ADMIN_FUNCTIONS.push(name); return m; });

const fresh = () => makeApp({ as: ADMIN });
const npsAssigned = (app, n) => app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'lab station').slice(0, n).map((d) => d.serial);
const quiet = (app, name) => { const r = app.call(name); assert.ok(!r.error, name + ': ' + r.error); return r; };

// A scenario is { setup?: () => app, run: (app) => void } for a function that writes a Log transaction, or { nothing: true, run } for one
// that must not (the test runs it and checks no transaction appeared). `noUndo` is for the one action nobody can undo (a manual user).
const SCENARIOS = {
  // --- they write a transaction ---
  removeForGood: { setup: () => {
    const app = fresh();
    app.serial = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare').serial; // no Google Admin record: the delete needs no outside call
    assert.ok(app.call('deleteDevice', app.serial, 'other: typed the serial wrong', { warrantyOk: true }).value.ok);
    return app;
  }, run: (app) => assert.ok(app.call('removeForGood', app.serial).value.ok) },
  removeManualUser: { noUndo: true, run: (app) => {
    const key = app.call('addManualUser', { name: 'Test Person', school: 'NPS' }).value.key;
    assert.ok(app.call('removeManualUser', key).value.ok);
  } },
  saveArchive: { run: (app) => assert.ok(!app.call('saveArchive', { weekly: true, folder: 'Backups' }).error) },
  archiveNow: { setup: () => { const app = fresh(); app.call('saveArchive', { weekly: true, folder: 'Backups' }); return app; }, run: (app) => assert.ok(app.call('archiveNow').value.ok) },
  runLogTrim: { setup: () => {
    const app = runCopies(fresh());
    app.call('saveArchive', { weekly: true, folder: 'Backups' });
    const real = app.ctx.now_;
    app.ctx.now_ = () => new Date(real().getTime() + 400 * 86400000); // the rows above are now more than a year old
    return app;
  },
    run: (app) => assert.ok(app.call('runLogTrim', 1).value.removed > 0) },
  saveModels: { setup: () => runCopies(fresh()), run: (app) => {
    const model = app.ctx.Models.list().find((m) => m.kind === 'ChromeOS').model;
    assert.ok(app.call('saveModels', { [model]: '2031-06' }).value.ok);
  } },
  setExports: { run: (app) => assert.ok(!app.call('setExports', 'admins').error) },
  changeHashKey: { run: (app) => assert.ok(!app.call('changeHashKey').error) },
  saveAuditFlags: { run: (app) => assert.ok(!app.call('saveAuditFlags', [{ id: 'idle', n: 25 }]).error) },
  saveDistrict: { run: (app) => assert.ok(!app.call('saveDistrict', { quietFrom: '06-21' }).error) },
  saveSchools: { run: (app) => {
    const list = app.call('schoolsState').value.schools.map((s) => Object.assign({}, s, s.code === 'NPS' ? { name: 'NPS renamed' } : {}));
    assert.ok(!app.call('saveSchools', list, {}).error);
  } },
  saveTech: { run: (app) => {
    assert.ok(!app.call('saveTech', 'newtech@nssk12.org', 'tech', 'NPS').error);
    assert.ok(!app.call('saveTech', 'newtech@nssk12.org', 'tech', 'NHS').error);
  } },
  removeTech: { setup: () => { const app = fresh(); app.call('saveTech', 'newtech@nssk12.org', 'tech', 'NPS'); return app; },
    run: (app) => assert.ok(!app.call('removeTech', 'newtech@nssk12.org').error) },
  saveRooms: { run: (app) => assert.ok(app.call('saveRooms', 'NPS', { add: ['Room 101', 'Room 102'] }).value.ok) },
  addRoom: { run: (app) => assert.ok(app.call('addRoom', 'NPS', 'Room 103').value.ok) },
  runBulk: { run: (app) => assert.ok(app.call('runBulk', 'room', 'Room 77', npsAssigned(app, 2).join('\n')).value.ok) },
  runImport: { run: (app) => assert.ok(app.call('runImport', 'Service Tag,Model,School,Role,Room\n5CDADMIN1,Dell 3120,NPS,spare,101', 'devices', {}).value.ok) },
  summerStep: { run: (app) => assert.ok(!app.call('summerStep', 'incoming', 'hand', 'NPS').error) },
  runSummerWrite: { setup: () => {
    const app = runCopies(fresh());
    app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z'); // summer 2027 is over: the class of 2027 has graduated at NHS
    const list = app.call('schoolsState').value.schools;
    list.find((s) => s.code === 'NHS').roleOus.spare = '/NHS/Students/Spares';
    assert.ok(!app.call('saveSchools', list).error);
    return app;
  }, run: (app) => { const r = app.call('runSummerWrite', 'leavingSpares', { school: 'NHS' }); drainQueue(app); assert.ok(r.value && r.value.ok, JSON.stringify(r).slice(0, 300)); } },
  setGAdminWrites: { run: (app) => assert.ok(!app.call('setGAdminWrites', false, 'testing').error) },
  approveWaiting: { setup: () => waiting(), run: (app) => assert.ok(app.call('approveWaiting', null).value.changed > 0) },
  rejectWaiting: { setup: () => waiting(), run: (app) => assert.ok(app.call('rejectWaiting', null).value.changed > 0) },
  checkAllWarranties: { setup: () => runCopies(fresh()), run: (app) => assert.ok(app.call('checkAllWarranties').value.changed > 1) },
  exportTable: { noUndo: true, run: (app) => assert.ok(!app.call('exportTable', 'People', 'full', 'drive').error) }, // any technician may save an export (rule 78): no Undo for anyone

  // --- they write no transaction (reads, previews, a job, a copy that is not a transaction) ---
  archiveState: { nothing: true, run: (app) => quiet(app, 'archiveState') },
  previewArchive: { nothing: true, run: (app) => app.call('previewArchive', { weekly: true, folder: 'Backups' }) },
  previewLogTrim: { nothing: true, run: (app) => app.call('previewLogTrim', 6) },
  listTechs: { nothing: true, run: (app) => quiet(app, 'listTechs') },
  districtState: { nothing: true, run: (app) => quiet(app, 'districtState') },
  previewDistrict: { nothing: true, run: (app) => app.call('previewDistrict', { quietFrom: '06-21' }) },
  schoolsState: { nothing: true, run: (app) => quiet(app, 'schoolsState') },
  checkSchoolOus: { nothing: true, run: (app) => app.call('checkSchoolOus') },
  previewSchools: { nothing: true, run: (app) => app.call('previewSchools', app.call('schoolsState').value.schools, {}) },
  schoolHolds: { nothing: true, run: (app) => app.call('schoolHolds', 'NPS') },
  previewAuditFlags: { nothing: true, run: (app) => app.call('previewAuditFlags', [{ id: 'idle', n: 25 }]) },
  selectionGroups: { nothing: true, run: (app) => quiet(app, 'selectionGroups') },
  roomsState: { nothing: true, run: (app) => quiet(app, 'roomsState') },
  previewRooms: { nothing: true, run: (app) => app.call('previewRooms', 'NPS', { add: ['Room 101'] }) },
  roomsFromDevices: { nothing: true, run: (app) => app.call('roomsFromDevices', 'NPS') },
  previewBulk: { nothing: true, run: (app) => app.call('previewBulk', 'room', 'Room 77', npsAssigned(app, 2).join('\n')) },
  summerState: { nothing: true, run: (app) => app.call('summerState', 'NPS') },
  previewImport: { nothing: true, run: (app) => app.call('previewImport', 'Service Tag,Model,School,Role,Room\n5CDADMIN2,Dell 3120,NPS,spare,101', 'devices', {}) },
  importFiles: { nothing: true, run: (app) => app.call('importFiles') },
  importFileText: { nothing: true, run: (app) => app.call('importFileText', 'none') },
  importSample: { nothing: true, run: (app) => app.call('importSample', 'devices') },
  importDone: { nothing: true, run: (app) => app.call('importDone', 'devices', null) },
  exportRoster: { nothing: true, run: (app) => app.call('exportRoster', 'Email,Name\na@nssk12.org,A', 'students') },
  testConnections: { nothing: true, run: (app) => app.call('testConnections') },
  status: { nothing: true, run: (app) => quiet(app, 'status') },
  waitingWrites: { nothing: true, run: (app) => quiet(app, 'waitingWrites') },
  catchUpGAdmin: { nothing: true, run: (app) => app.call('catchUpGAdmin') },
  runCopy: { nothing: true, run: (app) => app.call('runCopy', 'people') },
  jobStatus: { nothing: true, run: (app) => app.call('jobStatus', 'copy-people') },
  jobCancel: { nothing: true, run: (app) => app.call('jobCancel', 'copy-people') }
};

// Writes that need an admin's approval wait in the Waiting queue (ADR-0005 rule 71).
function waiting() {
  const app = runCopies(fresh()).district({ needApproval: 'yes' });
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  const list = app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, 30);
  assert.ok(app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value.ok);
  assert.ok(app.rows('Waiting').length > 0, 'writes wait');
  return app;
}

const txs = (app) => { const by = {}; app.rows('Log').forEach((r) => { (by[r.txId] = by[r.txId] || []).push(r); }); return by; };

test('every function the Gate lets only an admin call has a row in this test: a new admin-only function fails here until it is added', () => {
  assert.ok(ADMIN_FUNCTIONS.length > 40, 'read the admin functions from Code.js: ' + ADMIN_FUNCTIONS.length);
  const missing = ADMIN_FUNCTIONS.filter((f) => !SCENARIOS[f]);
  assert.deepStrictEqual(missing, [], 'admin-only and not in the table: add a scenario that runs it (and, if it writes a Log transaction, list its action in Actions.BIG_RUNS_), or mark it { nothing: true }');
  const stale = Object.keys(SCENARIOS).filter((f) => ADMIN_FUNCTIONS.indexOf(f) < 0);
  assert.deepStrictEqual(stale, [], 'in the table but no longer an admin-only function');
});

ADMIN_FUNCTIONS.filter((f) => SCENARIOS[f]).forEach((fn) => {
  const sc = SCENARIOS[fn];
  test(fn + (sc.nothing ? ': writes no Log transaction' : ': what it writes cannot be undone by a technician who is not an admin'), () => {
    const app = sc.setup ? sc.setup() : fresh();
    app.as(ADMIN);
    const before = Object.keys(txs(app));
    sc.run(app);
    const by = txs(app);
    const fresher = Object.keys(by).filter((id) => before.indexOf(id) < 0);
    if (sc.nothing) {
      assert.deepStrictEqual(fresher.map((id) => by[id][0].action), [], fn + ' wrote a Log transaction: give it a scenario that tries the Undo');
      return;
    }
    assert.ok(fresher.length > 0, fn + ' wrote no Log transaction in this scenario: fix the scenario');
    fresher.forEach((id) => {
      const rows = by[id], action = rows[0].action;
      app.as(TECH);
      const preview = app.call('undoPreview', id, '');
      const undo = app.call('undoTransaction', id, '', {});
      assert.ok(!preview.error && !undo.error, action + ': ' + (preview.error || undo.error));
      assert.strictEqual(undo.value.ok, false, action + ': a technician who is not an admin undid it: ' + JSON.stringify(undo.value).slice(0, 200));
      if (sc.noUndo && /manual user$|^Save an export in Drive$/.test(action)) {
        assert.match(preview.value.blocked, /has no Undo/, action);
        assert.match(undo.value.message, /has no Undo/, action);
        return;
      }
      assert.strictEqual(undo.value.denied, true, action + ': refused, but not as a permission (add its action to Actions.BIG_RUNS_): ' + undo.value.message);
      assert.match(undo.value.message, /^Undoing .+ needs an admin, because (running|making) it did\. Nothing was undone\. Ask an admin to undo it\./, action);
      assert.match(preview.value.blocked, /needs an admin/, action + ': the preview says the same');
      assert.ok(!app.rows('Log').some((l) => /^Undo /.test(l.action)), action + ': nothing was logged by the refused Undo');
      // an admin is not refused for want of being one
      app.as(ADMIN);
      assert.doesNotMatch(app.call('undoPreview', id, '').value.blocked || '', /needs an admin/, action);
    });
  });
});

test('a technician may still undo what a technician does: a single Dell warranty check of one device, and ordinary Search changes', () => {
  const app = fresh();
  const tech = { email: TECH, admin: false, homeSchools: ['NPS'], batch: ['mine', 'move'] };
  const perm = (action, rows) => app.ctx.Actions.undoPermission_(tech, action, rows || [], '');
  const rec = (s) => ({ serial: s, system: 'Record' });
  assert.strictEqual(perm('Warranty from Dell', [rec('A1'), rec('A1')]), '', 'one device');
  assert.match(perm('Warranty from Dell', [rec('A1'), rec('B2')]), /needs an admin/, 'several devices');
  ['Assign', 'Unassign', 'Swap', 'Edit', 'Add device', 'Delete', 'Undelete', 'Seen on the shelf', 'Write records to Google Admin', 'Set flag', 'Hide finding', 'School calendar'].forEach((a) => assert.strictEqual(perm(a), '', a));
});

test('an Undo of an admin action is an admin action too, and an admin is not refused', () => {
  const app = fresh();
  const tech = { email: TECH, admin: false, homeSchools: ['NPS'], batch: ['mine', 'move'] };
  assert.match(app.ctx.Actions.undoPermission_(tech, 'Undo District settings', [], ''), /needs an admin/);
  assert.strictEqual(app.ctx.Actions.undoPermission_(Object.assign({}, tech, { admin: true }), 'District settings', [], ''), '');
});
