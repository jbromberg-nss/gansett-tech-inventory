// The sign-in gate on every page-callable function.
'use strict';

const assert = require('assert');
const { makeApp, publicFunctions } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';   // Stefano Domenicali, admin (fixtures/f1-staff.csv)
const TECH = 'astella@nssk12.org';   // Andrea Stella, tech
const STAFF = 'chorner@nssk12.org';  // staff, not a tech
const STUDENT = 'mchilton33@nssk12.org';

// Which gate each public function must have. A new public function fails this
// test until it is added here, so nothing reaches the page ungated by accident.
const LEVELS = {
  doGet: 'page',
  savePrefs: 'tech', serverBuild: 'tech',
  lookup: 'tech', searchList: 'tech', devicePage: 'tech', personPage: 'tech', network: 'tech', merakiClient: 'tech',
  assignDevice: 'tech', askFirst: 'tech', unassignDevice: 'tech', swapDevices: 'tech', swapOut: 'tech', setNumber: 'tech',
  setRole: 'tech', fillDevice: 'tech', editDevice: 'tech', setDeviceNotes: 'tech', deleteDevice: 'tech', undeleteDevice: 'tech', removeForGood: 'admin',
  addDevice: 'tech', dialogFacts: 'tech', changedSince: 'tech', refreshUsers: 'tech', usersStatus: 'tech', googleHolds: 'tech', logList: 'tech', undoPreview: 'tech', undoTransaction: 'tech', exportLog: 'tech',
  lookupHash: 'tech', problemReport: 'tech', setExports: 'admin', modelList: 'tech', saveModels: 'admin', changeHashKey: 'admin', archiveState: 'admin', saveArchive: 'admin', previewArchive: 'admin', archiveNow: 'admin',
  auditList: 'tech', previewBatchFix: 'tech', batchFix: 'tech', resyncDevice: 'tech', resyncDevices: 'tech', triangleSwap: 'tech', hideFinding: 'tech', unhideFinding: 'tech', hideForPerson: 'tech', hideForDevice: 'tech', saveAuditFlags: 'admin', previewAuditFlags: 'admin', districtState: 'admin', previewDistrict: 'admin', saveDistrict: 'admin', schoolsState: 'admin', previewSchools: 'admin', checkSchoolOus: 'admin', saveSchools: 'admin', schoolHolds: 'admin',
  listTechs: 'admin', saveTech: 'admin', removeTech: 'admin', status: 'admin', testConnections: 'admin', markSeen: 'tech', auditEvidence: 'tech', checkWarranty: 'tech', checkAllWarranties: 'admin', previewImport: 'admin', previewBulk: 'admin', summerState: 'admin', summerStep: 'admin', runSummerWrite: 'admin', runBulk: 'admin', runImport: 'admin', importSample: 'admin', exportRoster: 'admin', importDone: 'admin', setGAdminWrites: 'admin',
  selectionGroups: 'admin', previewLogTrim: 'admin', runLogTrim: 'admin',
  catchUpGAdmin: 'admin', waitingWrites: 'admin', approveWaiting: 'admin', rejectWaiting: 'admin', retryGAdminWrite: 'tech', googleAdminProgress: 'tech', runCopy: 'admin', exportTable: 'admin', importFiles: 'admin', importFileText: 'admin', jobStatus: 'admin', jobCancel: 'admin',
  calendarState: 'tech', previewCalendar: 'tech', saveCalendar: 'tech', calendarStep: 'tech',
  setFlag: 'tech', clearFlag: 'tech', addManualUser: 'tech', joinPeople: 'tech', removeManualUser: 'admin',
  roomLists: 'tech', roomsState: 'admin', previewRooms: 'admin', saveRooms: 'admin', addRoom: 'admin', roomsFromDevices: 'admin',
  setupSheet: 'owner', roleTest: 'owner', installTriggers: 'owner', jobTick: 'trigger', nightly: 'trigger', weeklyWarranty: 'trigger'
};
const REFUSED = /^(Not signed in as a tech|Only admins|Only the tool account|Only a timed job)/;

test('every public function is listed with its gate', () => {
  const app = makeApp();
  assert.deepStrictEqual(publicFunctions(app.ctx).sort(), Object.keys(LEVELS).sort());
});

for (const who of [['nobody signed in', ''], ['a staff member who is not a tech', STAFF], ['a student', STUDENT], ['an outside account', 'someone@example.com']]) {
  test('refuses ' + who[0] + ' on every function', () => {
    const app = makeApp({ as: who[1] });
    for (const fn of Object.keys(LEVELS)) {
      if (fn === 'doGet') {
        const page = app.ctx.doGet({ parameter: {} }).getContent();
        assert.match(page, /Not signed in as a tech/, fn);
        assert.doesNotMatch(page, /BOOT/, fn);
        continue;
      }
      const r = app.call(fn, 'FXVM0SD', 'x');
      assert.match(r.error || '', REFUSED, fn + ' let ' + who[0] + ' through');
    }
  });
}

test('refuses when Session throws', () => {
  const app = makeApp({ as: TECH });
  app.gas.state.activeThrows = true;
  assert.match(app.call('lookup', 'FXVM0SD').error, /Not signed in as a tech/);
});

test('a non-admin tech is refused Management functions but may use tech ones', () => {
  const app = makeApp({ as: TECH });
  for (const fn of Object.keys(LEVELS).filter((f) => LEVELS[f] === 'admin')) {
    assert.match(app.call(fn, 'x').error || '', /Only admins/, fn);
  }
  assert.ok(app.call('lookup', 'FXVM0SD').value, 'lookup');
});

test('an admin may use Management functions', () => {
  const app = makeApp({ as: ADMIN });
  const techs = app.call('listTechs').value;
  assert.strictEqual(techs.length, 6);
});

test('techs cannot run owner or trigger functions; the tool account and a real trigger can', () => {
  const app = makeApp({ as: ADMIN });
  assert.match(app.call('setupSheet').error, /Only the tool account/);
  assert.match(app.call('jobTick', { triggerUid: '999' }).error, /Only a timed job/);
  app.as(app.gas.state.owner);
  assert.ok(app.call('setupSheet').value);
  const trig = app.ctx.ScriptApp.newTrigger('jobTick').timeBased().after(1).create();
  assert.strictEqual(app.call('jobTick', { triggerUid: trig.getUniqueId() }).error, undefined);
});

test('refusals are logged with a person token, never the email', () => {
  const app = makeApp({ as: STAFF });
  app.call('lookup', 'FXVM0SD');
  const last = app.rows('Debug_Log').pop();
  assert.match(last.message, /refused at the tech gate: T-[A-Z2-9]{5}$/);
});

test('an Apps Script error that quotes a cell reaches the log as its shape and the page as a reference only', () => {
  const app = makeApp({ as: ADMIN });
  app.ctx.Audit.list = () => { throw new Error('Exception: Cannot convert "Max Chilton" to Date (cell 999123)'); };
  const r = app.call('auditList', '');
  assert.match(r.error, /^Something went wrong \(ref [a-p]{8}\)\.$/);
  const last = app.rows('Debug_Log').pop();
  assert.match(last.message, /^ref [a-p]{8}: Error: Exception: Cannot convert <text 11 chars: 10 letters, 0 digits, 1 spaces> to Date \(cell \[number\]\)$/);
});
