// Code: the web page's entry points. Every top-level function here without a
// trailing "_" is callable from the page by google.script.run, so every one
// goes through serve_() and its gate. Work lives in the modules (Core, Store,
// Services, Jobs); these functions only gate and delegate.

var TITLE = '’Gansett Tech Inventory';

// The page. ?q=<serial, loaner/station number, email or student number> opens
// one record (not "c" or "sid": Apps Script reserves those). XFrameOptionsMode
// stays at its default: a later PowerSchool add-on opens the tool in a new tab (T04).
function doGet(e) {
  // The settings are read by the one entry every execution passes through (execute_, Gate.js); a read that fails shows as this page.
  return execute_('page', function () { return doGetOne_(e); }, function (err) { return messagePage_(err); });
}

// The page's own plain message page (a refusal, or settings that could not be read).
function messagePage_(err) {
  var why = err && err.name === 'UserError' ? err.message : 'The page could not start.';
  // The message is the tool's own text today; escaped anyway, so that a message that ever carries a name or a value cannot become markup.
  var shown = String(why).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  return HtmlService.createHtmlOutput('<p style="font:16px sans-serif;margin:2em">' + shown + '</p>').setTitle(TITLE);
}

function doGetOne_(e) {
  var tech;
  try {
    var wrong = Gate.deploymentProblem();
    if (wrong) throw Debug.userError(wrong);
    tech = Gate.require('tech');
  } catch (err) {
    Debug.refused('doGet', 'page refused: ' + Debug.token(Gate.activeEmail()));
    return messagePage_(err);
  }
  var q = String((e && e.parameter && e.parameter.q) || '').trim().slice(0, 100);
  var t = HtmlService.createTemplateFromFile('Index');
  t.boot = JSON.stringify({
    tech: { email: tech.email, admin: tech.admin, homeSchools: tech.homeSchools, batch: tech.batch || [] },
    schools: Schools.list().map(function (s) { return { code: s.code, name: s.name }; }),
    q: q,
    url: Dialogs.execUrl(), // the web app's own address, for the Reload button (a frame in Apps Script may replace the top address but not reload it)
    rooms: Rooms.lists(), // the schools that keep a list of rooms, for the room pickers (Rooms.js)
    fullExports: Exports.who() === 'technicians' || tech.admin, // may this technician export a full file (rule 78)? The server decides again on every export
    prefs: Prefs.load(tech.email), // the technician's own settings, read once here (T51)
    services: Settings.servicesMode(),
    askable: Object.keys(Actions.ASKABLE_), // the page functions that can ask first (rule 91): the page does not keep a list of its own
    gadmin: GAdminQueue.bar(), // where Google Admin's waiting writes stand, for the bar at the top of the page (rule 90)
    build: Build.id() // which build serves this page: the page asks serverBuild now and then and says so when the server's is another (review 2, page M6)
  }).replace(/</g, '\\u003c');
  return t.evaluate().setTitle(TITLE).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// A page left open across a new deployment: does the page's build (BOOT.build) match the server's? Counts for nothing, writes nothing.
function serverBuild(seen) {
  return serve_('tech', 'serverBuild', function () { return Build.check(seen); });
}

// --- tech: own settings ---------------------------------------------------

// The settings that changed since the page opened or last saved: { key: value }, a null removing one (T51).
function savePrefs(changes) {
  return serve_('tech', 'savePrefs', function (tech) { return Prefs.save(tech, changes); });
}

// --- tech: Search ---------------------------------------------------------

function lookup(q) {
  return serve_('tech', 'lookup', function () { return Api.lookup(q); });
}

function searchList(school) {
  return serve_('tech', 'searchList', function () { return Views.searchList(school); });
}

// What a dialog needs when it opens: the people, a person's other devices at every school, a device as it is now (Dialogs.js). Reads only.
function dialogFacts(what, arg, other) {
  return serve_('tech', 'dialogFacts', function () { return Dialogs.facts(String(what || ''), arg, other); });
}

// A change the page started and never heard back about: did its devices change since the stamps the page held? (Dialogs.changedSince.) Reads only.
function changedSince(seen, serials) {
  return serve_('tech', 'changedSince', function () { return Dialogs.changedSince(seen, serials); });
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

// T63: a MAC typed on the Add/Edit equipment form: Meraki's name for the client, offered, never required.
function merakiClient(mac) {
  return serve_('tech', 'merakiClient', function () { return Views.merakiClient(mac); });
}

// --- tech: changes (each one transaction; opts.seen = { serial: Updated as seen }) ---

function assignDevice(serial, email, opts) {
  return serve_('tech', 'assignDevice', function (tech) { return Actions.assign(tech, serial, email, opts); });
}

// Rule 91: the questions of a change (assign, swap, delete, add, edit, number), asked before the page's 10-second wait. Writes nothing; see Actions.askFirst.
function askFirst(fn, args) {
  return serve_('tech', 'askFirst', function (tech) { return Actions.askFirst(tech, fn, args); });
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

// Admins only (rule 80): a deleted device leaves Deleted devices for good, after a copy of the whole master record.
function removeForGood(serial) {
  return serve_('admin', 'removeForGood', function (tech) { return RemoveForGood.run(tech, serial); });
}

// --- tech: Audit ----------------------------------------------------------

// Audit batch findings (T61): the preview, then one previewed transaction with one Undo.
function previewBatchFix(findingId) {
  return serve_('tech', 'previewBatchFix', function (tech) { return Audit.previewBatch(tech, findingId); });
}

function batchFix(findingId, opts) {
  return serve_('tech', 'batchFix', function (tech) { return Audit.runBatch(tech, findingId, opts); });
}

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

function hideForDevice(check, serial, note, days) {
  return serve_('tech', 'hideForDevice', function (tech) { return Audit.hideForDevice(tech, check, serial, note, days); });
}

function hideForPerson(check, person, note, days, also) {
  return serve_('tech', 'hideForPerson', function (tech) { return Audit.hideForPerson(tech, check, person, note, days, also); });
}

function unhideFinding(findingId, persons) {
  return serve_('tech', 'unhideFinding', function (tech) { return Audit.unhide(tech, findingId, persons); });
}

// --- tech: student flags and manual users (T85, ADR-0005 rules 94 and 96) ---

function setFlag(person, flag, note) {
  return serve_('tech', 'setFlag', function (tech) { return Flags.set(tech, person, flag, note); });
}

function clearFlag(person, flag) {
  return serve_('tech', 'clearFlag', function (tech) { return Flags.clear(tech, person, flag); });
}

function addManualUser(fields) {
  return serve_('tech', 'addManualUser', function (tech) { return ManualUsers.add(tech, fields); });
}

function joinPeople(from, to) {
  return serve_('tech', 'joinPeople', function (tech) { return ManualUsers.join(tech, from, to); });
}

function removeManualUser(key) {
  return serve_('admin', 'removeManualUser', function (admin) { return ManualUsers.remove(admin, key); });
}

function refreshUsers() {
  return serve_('tech', 'refreshUsers', function () { return Copies.refreshUsers(); });
}

function usersStatus() {
  return serve_('tech', 'usersStatus', function () { return Copies.usersStatus(); });
}

function googleHolds(serial) {
  return serve_('tech', 'googleHolds', function () { return Actions.googleHolds(serial); });
}

function addDevice(record, opts) {
  return serve_('tech', 'addDevice', function (tech) { return Actions.add(tech, record, opts); });
}

// --- tech: Log ----------------------------------------------------------------

function logList(limit, query) {
  return serve_('tech', 'logList', function () { return Views.logList(limit, query); });
}

function undoPreview(txId, serial) {
  return serve_('tech', 'undoPreview', function (tech) { return Actions.undoPreview(tech, txId, serial); });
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
    return Store.read('Techs').map(function (t) { return { email: t.email, role: t.role, homeSchools: t.homeSchools, batch: Admin.batchRights(t) }; });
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

// Management → Schools (T57, T59): a button per school; schools are data in the Schools tab.
function schoolsState() {
  return serve_('admin', 'schoolsState', function () { return Schools.state(); });
}

function previewSchools(list, opts) {
  return serve_('admin', 'previewSchools', function (tech) { return Schools.preview(tech, list, opts); });
}

function saveSchools(list, opts) {
  return serve_('admin', 'saveSchools', function (tech) { return Schools.save(tech, list, opts); });
}

// "Check the OUs now" on Management → Schools: every OU the page names, against Google Admin's OU list read now (review 4, M3). Reads only.
function checkSchoolOus(list) {
  return serve_('admin', 'checkSchoolOus', function () { return Schools.checkNow(list); });
}

// What a school still holds, for the Retire button (rule 45).
function schoolHolds(code) {
  return serve_('admin', 'schoolHolds', function () { return Schools.holds(String(code || '').toUpperCase()); });
}

function previewAuditFlags(list) {
  return serve_('admin', 'previewAuditFlags', function () { return Audit.previewFlags(list); });
}

function saveAuditFlags(list) {
  return serve_('admin', 'saveAuditFlags', function (tech) { return Audit.saveFlags(tech, list); });
}

function saveTech(email, role, homeSchools, batch) {
  return serve_('admin', 'saveTech', function (tech) { return Admin.saveTech(tech, email, role, homeSchools, batch); });
}

function removeTech(email) {
  return serve_('admin', 'removeTech', function (tech) { return Admin.removeTech(tech, email); });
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

// --- Management → Rooms (Rooms.js): a list of rooms for each school, kept by admins, picked by every technician ---------

// The lists the room pickers offer: { school: [room, ...] } for each school that has one. Any technician (the page also has them from the start in BOOT.rooms).
function roomLists() {
  return serve_('tech', 'roomLists', function () { return Rooms.lists(); });
}

// One school's list with a device count for each room, and every school's counts (the Rooms page).
function roomsState(school) {
  return serve_('admin', 'roomsState', function () { return Rooms.state(String(school || '').toUpperCase()); });
}

// What a save would do (writes nothing), then the save: one logged transaction with an Undo. changes: { add, back, off, rename: [{ from, to, devices }] }.
function previewRooms(school, changes) {
  return serve_('admin', 'previewRooms', function () { return Rooms.preview(school, changes); });
}

function saveRooms(school, changes) {
  return serve_('admin', 'saveRooms', function (tech) { return Rooms.save(tech, school, changes); });
}

// "Add it to the list", offered to an admin where a technician's room was refused.
function addRoom(school, room) {
  return serve_('admin', 'addRoom', function (tech) { return Rooms.add(tech, school, room); });
}

// The rooms the school's devices already hold that its list does not have, for the admin to review before anything is saved.
function roomsFromDevices(school) {
  return serve_('admin', 'roomsFromDevices', function () { return Rooms.fromDevices(school); });
}

// --- tech: the School calendar (T76, rules 92 and 93): open to every technician, all year ---------------------------

function calendarState(year) {
  return serve_('tech', 'calendarState', function () { return Calendar.state(String(year || '')); });
}

// What a file would do (its school-day count, breaks, warnings, and what changes against the saved calendar). Writes nothing.
function previewCalendar(text) {
  return serve_('tech', 'previewCalendar', function () { return Calendar.preview(text); });
}

function saveCalendar(text) {
  return serve_('tech', 'saveCalendar', function (tech) { return Calendar.save(tech, text); });
}

// Step 0 of the summer checklist: Skip this year (any technician), or '' to clear it.
function calendarStep(choice) {
  return serve_('tech', 'calendarStep', function (tech) { return Calendar.skipStep(tech, choice); });
}

// Management → Rollover, the summer wizard (T62): what the tool expects, one step per check, read from
// the OUs. Each school has its own six steps (T82, rule 86): `school` is the code picked on the page (the first school when
// none is given). It writes no OU, account or device; summerStep only records an admin's choice for a step at a school.
function summerState(school) {
  return serve_('admin', 'summerState', function () { return Rollover.state(school); });
}

// The two steps that write (T71): one part of a run for one school (opts.school), an admin only. The page runs the parts in turn.
function runSummerWrite(step, opts) {
  return serve_('admin', 'runSummerWrite', function (tech) { return SummerWrite.run(tech, step, opts); });
}

function summerStep(step, choice, school) {
  return serve_('admin', 'summerStep', function (tech) { return Rollover.choose(tech, step, choice, school); });
}

// Management → Import (T28, T53, T55): four types (devices, device assignments, students, staff). Each file
// is reviewed first, with the admin's decisions so far (choices); devices and device assignments then run as
// one transaction; a students or staff file only compares (nothing is written).
function previewImport(csv, type, choices) {
  return serve_('admin', 'previewImport', function () { return Import.preview(csv, type, choices); });
}

// The files waiting in the tech-inventory-imports folder, and one file's text to preview.
function importFiles() {
  return serve_('admin', 'importFiles', function () { return Import.files(); });
}

function importFileText(id) {
  return serve_('admin', 'importFileText', function () { return Import.read(id); });
}

function runImport(csv, type, choices, source, options) {
  return serve_('admin', 'runImport', function (tech) { return Import.run(tech, csv, type, choices, source, options && typeof options === 'object' ? { google: typeof options.google === 'boolean' ? options.google : null } : null); });
}

// A type's sample file, for its download button (the same text is kept in the imports folder).
function importSample(type) {
  return serve_('admin', 'importSample', function () { return Import.sampleDownload(type); });
}

// A students or staff compare as a CSV file for the page to download.
function exportRoster(csv, type) {
  return serve_('admin', 'exportRoster', function (tech) { return ImportRoster.exportFile(tech, csv, type); });
}

// A roster compare is finished: its file moves like an imported one.
function importDone(type, source) {
  return serve_('admin', 'importDone', function (tech) { return Import.done(tech, type, source); });
}

// One small read from each system, to check its key and access at go-live.
// Answers counts and errors only, never records.
function testConnections() {
  return serve_('admin', 'testConnections', function () { return Views.testConnections(); });
}

function status() {
  return serve_('admin', 'status', function () {
    var s = Views.status();
    // Which schools this execution runs on, beside which District values (round 2 architecture review, top 10 day-one risks, #1 and #4):
    // 'tab' on a working copy; 'sample' only while the Schools tab is empty (a failed read fails the call instead, Store.readSettings).
    s.schools = { source: Schools.get().source, tab: SCHOOLS_TAB_, count: Schools.list().length, refusal: Schools.refusal(), ouCheck: Schools.ouCheck() };
    return s;
  });
}

function setGAdminWrites(on, why) {
  return serve_('admin', 'setGAdminWrites', function (tech) { return Actions.setWrites(tech, !!on, why); });
}

function catchUpGAdmin() {
  return serve_('admin', 'catchUpGAdmin', function (tech) { return Actions.catchUp(tech); });
}

// Management -> Status -> "Waiting for Google Admin" (rule 71): the waiting writes, and Approve / Reject for each device or all of them.
function waitingWrites(query) {
  return serve_('admin', 'waitingWrites', function () { return GAdminQueue.list(query); });
}

function approveWaiting(serials, asOf) {
  return serve_('admin', 'approveWaiting', function (tech) { return GAdminQueue.approve(tech, serials || null, asOf); });
}

function rejectWaiting(serials) {
  return serve_('admin', 'rejectWaiting', function (tech) { return GAdminQueue.reject(tech, serials || null); });
}

// "Retry" on a device Google Admin keeps refusing (parked after three tries), from Management -> Status or its Audit finding: any technician,
// since it only tries the waiting write again, from the record as it is now.
function retryGAdminWrite(serials) {
  return serve_('tech', 'retryGAdminWrite', function (tech) { return GAdminQueue.retry(tech, [].concat(serials || [])); });
}

// The bar at the top of every page (rule 90): how far Google Admin's waiting writes have got. Any technician; counts only.
function googleAdminProgress() {
  return serve_('tech', 'googleAdminProgress', function () { return GAdminQueue.bar(); });
}

// accept: Status's "Accept the smaller answer": the copy runs again and takes what the system answers, however much smaller than the copy.
function runCopy(name, accept) {
  return serve_('admin', 'runCopy', function () { Copies.start(String(name), accept === true); return Views.status(); });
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
    Gate.pinOwner(owner.email); // from now on the owner level means this account, whatever the web app's deployment says (review 2, m2)
    Store.ensureStructure();
    Actions.backfillDeletedBy(owner.email);
    Actions.cleanDeleted(owner.email); // T49: a deleted device keeps no user, room or number
    Archive.ensureFolders();
    var first = Settings.get('FIRST_ADMIN').trim().toLowerCase();
    if (first && !Store.read('Techs').length) {
      var record = { email: first, role: 'admin', homeSchools: 'CO' };
      // The same Log row as an admin's Add a technician on the page (a Setting, which has no Undo): a Record row here offered an Undo that could undo nothing.
      var tx = Store.tx(owner.email, 'Add technician').append('Techs', record)
        .log({ person: first, system: 'Setting', field: 'technician', old: '', 'new': 'admin (' + record.homeSchools + ')' });
      Store.withLock(function () { Store.commit(tx); });
    }
    return Object.keys(Schema.tabs);
  });
}

// Run once from the editor as the tool account: the nightly copies at 2 a.m., and the heartbeat that runs every timed job.
// Triggers run as whoever makes them, so the tool account must (T06).
function installTriggers() {
  return serve_('owner', 'installTriggers', function () {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === 'nightly' || t.getHandlerFunction() === 'weeklyWarranty') ScriptApp.deleteTrigger(t);
    });
    ScriptApp.newTrigger('nightly').timeBased().everyDays(1).atHour(2).create();
    ScriptApp.newTrigger('weeklyWarranty').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(3).create();
    Jobs.installHeartbeat(); // the one trigger that runs every timed job (copies, the Waiting drain, the Log summaries)
    return 'nightly at 2 a.m.; Dell warranties Sundays at 3 a.m.; timed jobs every ' + (Jobs.HEARTBEAT_MINUTES === 1 ? 'minute' : Jobs.HEARTBEAT_MINUTES + ' minutes');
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
  return serve_('trigger', 'nightly', function () { Archive.nightly(); Copies.startAll(); LogIndex.kick(); GAdminQueue.kick(); }, e);
}

// The heartbeat (Jobs.js): installTriggers makes it, once, and it runs every Jobs.HEARTBEAT_MINUTES for as long as the project lives.
function jobTick(e) {
  return serve_('trigger', 'jobTick', function () { Jobs.tick(); }, e);
}

// --- the work behind the entry points ------------------------------------

var Api = {
  person: function (row) {
    if (!row) return null;
    return {
      email: row.email, firstName: row.firstName, lastName: row.lastName, role: row.role,
      secondId: row.secondId, grade: row.grade, school: row.school, transition: row.transition === 'yes', orgUnit: row.orgUnit || ''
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
