// Code: the web page's entry points. Every top-level function here without a
// trailing "_" is callable from the page by google.script.run, so every one
// goes through serve_() and its gate. Work lives in the modules (Core, Store,
// Services, Jobs); these functions only gate and delegate.

var TITLE = '’Gansett Tech Inventory';

// The page. ?q=<serial, loaner/station number, email or student number> opens
// one record (not "c" or "sid": Apps Script reserves those). XFrameOptionsMode
// stays at its default: a later PowerSchool add-on opens the tool in a new tab (T04).
function doGet(e) {
  var tech;
  District.begin();
  try {
    tech = Gate.require('tech');
  } catch (err) {
    Debug.write('warn', 'doGet', 'page refused: ' + Debug.token(Gate.activeEmail()));
    var why = err && err.name === 'UserError' ? err.message : 'The page could not start.';
    return HtmlService.createHtmlOutput('<p style="font:16px sans-serif;margin:2em">' + why + '</p>').setTitle(TITLE);
  }
  var q = String((e && e.parameter && e.parameter.q) || '').trim().slice(0, 100);
  var t = HtmlService.createTemplateFromFile('Index');
  t.boot = JSON.stringify({
    tech: { email: tech.email, admin: tech.admin, homeSchools: tech.homeSchools },
    q: q,
    services: Settings.servicesMode()
  }).replace(/</g, '\\u003c');
  return t.evaluate().setTitle(TITLE).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// --- tech: Search ---------------------------------------------------------

function lookup(q) {
  return serve_('tech', 'lookup', function () { return Api.lookup(q); });
}

function searchList(school) {
  return serve_('tech', 'searchList', function () { return Views.searchList(school); });
}

function devicePage(serial) {
  return serve_('tech', 'devicePage', function () { return Views.devicePage(serial); });
}

function personPage(email) {
  return serve_('tech', 'personPage', function () { return Views.personPage(email); });
}

function network(serial) {
  return serve_('tech', 'network', function () { return Views.network(serial); });
}

// --- tech: changes (each one transaction; opts.seen = { serial: Updated as seen }) ---

function assignDevice(serial, email, opts) {
  return serve_('tech', 'assignDevice', function (tech) { return Actions.assign(tech, serial, email, opts); });
}

function unassignDevice(serial, opts) {
  return serve_('tech', 'unassignDevice', function (tech) { return Actions.unassign(tech, serial, opts); });
}

function triangleSwap(moves, opts) {
  return serve_('tech', 'triangleSwap', function (tech) { return Actions.triangle(tech, moves, opts); });
}

function swapDevices(serialA, serialB, opts) {
  return serve_('tech', 'swapDevices', function (tech) { return Actions.swap(tech, serialA, serialB, opts); });
}

function swapOut(email, oldSerial, newSerial, opts) {
  return serve_('tech', 'swapOut', function (tech) { return Actions.swapOut(tech, email, oldSerial, newSerial, opts); });
}

function setNumber(serial, number, opts) {
  return serve_('tech', 'setNumber', function (tech) { return Actions.setNumber(tech, serial, number, opts); });
}

function setRole(serial, role, number, opts) {
  return serve_('tech', 'setRole', function (tech) { return Actions.setRole(tech, serial, role, number, opts); });
}

function editDevice(serial, fields, opts) {
  return serve_('tech', 'editDevice', function (tech) { return Actions.edit(tech, serial, fields, opts); });
}

function fillDevice(serial, fields, opts) {
  return serve_('tech', 'fillDevice', function (tech) { return Actions.fill(tech, serial, fields, opts); });
}

function setDeviceNotes(serial, notes, opts) {
  return serve_('tech', 'setDeviceNotes', function (tech) {
    var r = Actions.edit(tech, serial, { notes: String(notes == null ? '' : notes) }, opts);
    if (r.ok) { r.serial = Actions.serial(serial); r.notes = String(notes == null ? '' : notes); }
    return r;
  });
}

function deleteDevice(serial, reason, opts) {
  return serve_('tech', 'deleteDevice', function (tech) { return Actions.remove(tech, serial, reason, opts); });
}

function undeleteDevice(serial, opts) {
  return serve_('tech', 'undeleteDevice', function (tech) { return Actions.undelete(tech, serial, opts); });
}

// --- tech: Audit ----------------------------------------------------------

function auditList(school) {
  return serve_('tech', 'auditList', function () { return Audit.list(school); });
}

function resyncDevice(serial, opts) {
  return serve_('tech', 'resyncDevice', function (tech) { return Actions.resync(tech, serial, opts); });
}

function resyncDevices(serials, opts) {
  return serve_('tech', 'resyncDevices', function (tech) { return Actions.resyncMany(tech, serials, opts); });
}

function markSeen(serials, note) {
  return serve_('tech', 'markSeen', function (tech) { return Actions.markSeen(tech, serials, note); });
}

function auditEvidence(serials) {
  return serve_('tech', 'auditEvidence', function () { return Audit.evidence(serials); });
}

function hideFinding(findingId, note, days) {
  return serve_('tech', 'hideFinding', function (tech) { return Audit.hide(tech, findingId, note, days); });
}

function hideForPerson(check, person, note, days) {
  return serve_('tech', 'hideForPerson', function (tech) { return Audit.hideForPerson(tech, check, person, note, days); });
}

function unhideFinding(findingId) {
  return serve_('tech', 'unhideFinding', function (tech) { return Audit.unhide(tech, findingId); });
}

function addDevice(record) {
  return serve_('tech', 'addDevice', function (tech) { return Actions.add(tech, record); });
}

// --- tech: Log ----------------------------------------------------------------

function logList(limit, query) {
  return serve_('tech', 'logList', function () { return Views.logList(limit, query); });
}

function undoPreview(txId, serial) {
  return serve_('tech', 'undoPreview', function () { return Actions.undoPreview(txId, serial); });
}

function undoTransaction(txId, serial, opts) {
  return serve_('tech', 'undoTransaction', function (tech) { return Actions.undo(tech, txId, serial, opts); });
}

function exportLog(kind, to) {
  return serve_('tech', 'exportLog', function (tech) { return Views.exportLog(tech, kind, to); });
}

function archiveState() {
  return serve_('admin', 'archiveState', function () { return Archive.state(); });
}

function previewArchive(settings) {
  return serve_('admin', 'previewArchive', function () { return Archive.preview(settings); });
}

function saveArchive(settings) {
  return serve_('admin', 'saveArchive', function (tech) { return Archive.save(tech, settings); });
}

// Management -> Archive: remove Log rows older than N years (T43, T45).
function previewLogTrim(years) {
  return serve_('admin', 'previewLogTrim', function () { return LogSize.preview(years); });
}

function runLogTrim(years) {
  return serve_('admin', 'runLogTrim', function (tech) { return LogSize.run(tech, years); });
}

function archiveNow() {
  return serve_('admin', 'archiveNow', function (tech) { var r = Archive.copyNow(tech); r.state = Archive.state(); return r; });
}

function modelList() {
  return serve_('tech', 'modelList', function () { return Models.list(); });
}

function saveModels(changes, opts) {
  return serve_('admin', 'saveModels', function (tech) { return Models.save(tech, changes); });
}

function setExports(full) {
  return serve_('admin', 'setExports', function (tech) { return Views.setExports(tech, full); });
}

function changeHashKey() {
  return serve_('admin', 'changeHashKey', function (tech) { return Views.changeHashKey(tech); });
}

function lookupHash(token) {
  return serve_('tech', 'lookupHash', function () { return Views.lookupHash(token); });
}

function problemReport(info) {
  return serve_('tech', 'problemReport', function (tech) { return Views.problemReport(tech, info); });
}

// --- admin (Management) ---------------------------------------------------

function listTechs() {
  return serve_('admin', 'listTechs', function () {
    return Store.read('Techs').map(function (t) { return { email: t.email, role: t.role, homeSchools: t.homeSchools }; });
  });
}

function districtState() {
  return serve_('admin', 'districtState', function () { return District.state(); });
}

function previewDistrict(changes) {
  return serve_('admin', 'previewDistrict', function (tech) { return District.preview(tech, changes); });
}

function saveDistrict(changes) {
  return serve_('admin', 'saveDistrict', function (tech) { return District.save(tech, changes); });
}

function previewAuditFlags(list) {
  return serve_('admin', 'previewAuditFlags', function () { return Audit.previewFlags(list); });
}

function saveAuditFlags(list) {
  return serve_('admin', 'saveAuditFlags', function (tech) { return Audit.saveFlags(tech, list); });
}

function saveTech(email, role, homeSchools) {
  return serve_('admin', 'saveTech', function (tech) { return Admin.saveTech(tech, email, role, homeSchools); });
}

function removeTech(email) {
  return serve_('admin', 'removeTech', function (tech) { return Admin.removeTech(tech, email); });
}

// Repairs (T35).
function sendForRepair(serial, opts) {
  return serve_('tech', 'sendForRepair', function (tech) { return Actions.sendForRepair(tech, serial, opts); });
}

function notFixable(serial, opts) {
  return serve_('tech', 'notFixable', function (tech) { return Actions.notFixable(tech, serial, opts); });
}

function backFromRepair(serial, opts) {
  return serve_('tech', 'backFromRepair', function (tech) { return Actions.backFromRepair(tech, serial, opts); });
}

// Management → Bulk actions, step 1 (T44): the buttons, each with its devices.
function selectionGroups() {
  return serve_('admin', 'selectionGroups', function () { return Bulk.groups(); });
}

// Management → Bulk actions (T29): preview, then one transaction for the run.
function previewBulk(action, value, serials) {
  return serve_('admin', 'previewBulk', function () { return Bulk.preview(action, value, serials); });
}

function runBulk(action, value, serials, opts) {
  return serve_('admin', 'runBulk', function (tech) { return Bulk.run(tech, action, value, serials, opts); });
}

// Management → Rollover (T29): dry run, then up to 300 devices a run.
function previewRollover() {
  return serve_('admin', 'previewRollover', function () { return Rollover.preview(); });
}

function runRollover() {
  return serve_('admin', 'runRollover', function (tech) { return Rollover.run(tech); });
}

// Management → Import (T28): preview a CSV, then add its new devices as one transaction.
function previewImport(csv) {
  return serve_('admin', 'previewImport', function () { return Import.preview(csv); });
}

// The files waiting in the tech-inventory-imports folder, and one file's text to preview.
function importFiles() {
  return serve_('admin', 'importFiles', function () { return Import.files(); });
}

function importFileText(id) {
  return serve_('admin', 'importFileText', function () { return Import.read(id); });
}

function importDevices(csv) {
  return serve_('admin', 'importDevices', function (tech) { return Import.run(tech, csv); });
}

// One small read from each system, to check its key and access at go-live.
// Answers counts and errors only, never records.
function testConnections() {
  return serve_('admin', 'testConnections', function () { return Views.testConnections(); });
}

function status() {
  return serve_('admin', 'status', function () { return Views.status(); });
}

function setGAdminWrites(on, why) {
  return serve_('admin', 'setGAdminWrites', function (tech) { return Actions.setWrites(tech, !!on, why); });
}

function catchUpGAdmin() {
  return serve_('admin', 'catchUpGAdmin', function (tech) { return Actions.catchUp(tech); });
}

function runCopy(name) {
  return serve_('admin', 'runCopy', function () { Copies.start(String(name)); return Views.status(); });
}

function exportTable(name, kind, to) {
  return serve_('admin', 'exportTable', function (tech) { return Views.exportTable(tech, String(name), kind, to); });
}

function jobStatus(name) {
  return serve_('admin', 'jobStatus', function () { return Jobs.load(String(name)); });
}

function jobCancel(name) {
  return serve_('admin', 'jobCancel', function () { return Jobs.cancel(String(name)); });
}

// --- tool account and triggers ------------------------------------------

// Run once from the editor, signed in as the tool account: creates and locks
// the tabs, and adds FIRST_ADMIN (a Script Property) when Techs is empty.
// The role test (T22): run once in the editor, as the tool account, on one
// spare Chromebook (SETUP.md). Not a page call: only the tool account passes.
function roleTest() {
  return serve_('owner', 'roleTest', function () { var out = RoleTest.run(); console.log(out); return out; });
}

function setupSheet() {
  return serve_('owner', 'setupSheet', function (owner) {
    Store.ensureStructure();
    Actions.backfillDeletedBy(owner.email);
    Archive.ensureFolders();
    var first = Settings.get('FIRST_ADMIN').trim().toLowerCase();
    if (first && !Store.read('Techs').length) {
      var record = { email: first, role: 'admin', homeSchools: 'CO' };
      var tx = Store.tx(owner.email, 'Add tech').append('Techs', record)
        .log({ person: first, system: 'Record', field: 'tech', old: '', 'new': 'admin' });
      Store.withLock(function () { Store.commit(tx); });
    }
    return Object.keys(Schema.tabs);
  });
}

// Run once from the editor as the tool account: the nightly copies at 2 a.m.
// Triggers run as whoever makes them, so the tool account must (T06).
function installTriggers() {
  return serve_('owner', 'installTriggers', function () {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === 'nightly' || t.getHandlerFunction() === 'weeklyWarranty') ScriptApp.deleteTrigger(t);
    });
    ScriptApp.newTrigger('nightly').timeBased().everyDays(1).atHour(2).create();
    ScriptApp.newTrigger('weeklyWarranty').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(3).create();
    return 'nightly at 2 a.m.; Dell warranties Sundays at 3 a.m.';
  });
}

// Dell warranty (T36).
function checkWarranty(serial) {
  return serve_('tech', 'checkWarranty', function (tech) { return Warranty.check(tech, [serial]); });
}

function checkAllWarranties() {
  return serve_('admin', 'checkAllWarranties', function (tech) { return Warranty.check(tech, null); });
}

function weeklyWarranty(e) {
  return serve_('trigger', 'weeklyWarranty', function () {
    return Warranty.check({ email: 'weekly Dell check', admin: true, homeSchools: [] }, null);
  }, e);
}

function nightly(e) {
  return serve_('trigger', 'nightly', function () { Archive.nightly(); Copies.startAll(); }, e);
}

function jobTick(e) {
  return serve_('trigger', 'jobTick', function () { Jobs.tick(); }, e);
}

// --- the work behind the entry points ------------------------------------

var Api = {
  person: function (row) {
    if (!row) return null;
    return {
      email: row.email, firstName: row.firstName, lastName: row.lastName, role: row.role,
      secondId: row.secondId, grade: row.grade, school: row.school, transition: row.transition === 'yes'
    };
  },

  deviceView: function (d, peopleByEmail, nameFor) {
    var p = Api.person(peopleByEmail[d.person]);
    var dev = { school: d.school, role: d.role };
    return {
      serial: d.serial, school: d.school, role: d.role, number: d.number, room: d.room,
      // person: the current user (what the expected values are computed from); ownerName also
      // names a former user, "Jane Doe (former)" (T48).
      notes: d.notes, warrantyEnd: d.warrantyEnd, person: p, ownerName: nameFor ? nameFor(d.person) : Views.displayName(peopleByEmail[d.person]),
      // What the tool would write to GAdmin for this record (T08).
      expected: {
        ou: Core.ouFor(dev, p), annotatedUser: Core.annotatedUser(p),
        annotatedLocation: Core.annotatedLocation(dev, p), assetId: d.number
      }
    };
  },

  lookup: function (q) {
    q = String(q == null ? '' : q).trim().slice(0, 100);
    var devices = Store.read('Devices');
    var people = Store.read('People');
    var byEmail = {};
    people.forEach(function (p) { byEmail[p.email] = p; });
    var found = Core.findRecords(q, devices, people);
    var nameFor = Views.namer(byEmail);
    var views = found.devices.slice(0, 50).map(function (d) { return Api.deviceView(d, byEmail, nameFor); });
    if (views.length === 1) views[0].live = Api.live(views[0].serial);
    return {
      q: q,
      devices: views,
      people: found.people.map(function (p) { return Api.person(p); })
    };
  },

  live: function (serial) { return Views.live(serial); }
};
