// Test copy only. build.js adds this file and FixtureData.html to the test
// copy; the real copy never has them (T23).
//
// Run setupTestCopy() once from the script editor, as the test copy's owner.
// It points the tool at this spreadsheet and at a new fake-data Sheet, fills
// the fakes with the F1 fixtures, sets up the master record's tabs, loads the
// F1 technicians and devices, makes you an admin, installs the 2 a.m. trigger
// and the job heartbeat, and starts the nightly copies. Running it again re-seeds the fakes and keeps
// the master record.
function setupTestCopy() {
  return serve_('owner', 'setupTestCopy', function (owner) {
    Gate.pinOwner(owner.email);
    if (Settings.servicesMode() === 'real') throw Debug.userError('SERVICES is real: this is not the test copy.');
    if (!Settings.get('SERVICES')) Settings.set('SERVICES', 'fake');
    if (!Settings.get('SHEET_ID')) Settings.set('SHEET_ID', SpreadsheetApp.getActive().getId());
    if (!Settings.get('FAKE_DATA_SHEET_ID')) {
      var fakeId = SpreadsheetApp.create('Gansett test copy: fake GAdmin, PDQ, Meraki and IIQ data').getId();
      Settings.set('FAKE_DATA_SHEET_ID', fakeId);
      // Next to the test master record (tech-inventory-data/test-data), not loose in My Drive.
      var parents = DriveApp.getFileById(Settings.get('SHEET_ID')).getParents();
      if (parents.hasNext()) DriveApp.getFileById(fakeId).moveTo(parents.next());
    }
    var data = JSON.parse(HtmlService.createHtmlOutputFromFile('FixtureData').getContent());
    FakeStore.seedSheet(Settings.get('FAKE_DATA_SHEET_ID'), data.fakes);
    Store.ensureStructure();
    Archive.ensureFolders();  // archive, imports, exports: the same layout as the real copy
    // Built from real-data/: the district's values go in the District tab, once.
    if (data.district && District.get().source !== 'tab') { Store.withLock(function () { District.writeTab(Object.assign(District.sample(), data.district)); }); District.forget(); District.begin(); }
    // The F1 schools with their fake role OUs (T59), once: after that the Schools tab is what the tool reads.
    if (data.schools && Schools.get().source !== 'tab') { Schools.writeTab(data.schools); Schools.forget(); Schools.begin(); }
    var techs = Store.read('Techs');
    var tx = Store.tx(owner.email, 'Test copy setup');
    if (!techs.length) data.rows.techs.forEach(function (t) { tx.append('Techs', t); });
    if (!techs.some(function (t) { return t.email === owner.email; })) {
      tx.append('Techs', { email: owner.email, role: 'admin', homeSchools: 'NES NPS NHS CO' });
    }
    var loaded = 0;
    if (!Store.read('Devices').length) {
      data.rows.devices.forEach(function (d) { tx.append('Devices', d); });
      loaded = data.rows.devices.length;
    }
    Store.withLock(function () { Store.commit(tx); });

    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === 'nightly') ScriptApp.deleteTrigger(t);
    });
    ScriptApp.newTrigger('nightly').timeBased().everyDays(1).atHour(2).create();
    Jobs.installHeartbeat();
    Copies.startAll();
    return 'Test copy ready: fakes seeded, ' + loaded + ' devices loaded, nightly copies started (a few minutes).';
  });
}
