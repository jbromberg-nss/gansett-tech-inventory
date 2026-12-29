// Fake Drive (T80, ADR-0005 rules 77 and 78): reads a Google Sheet or an Excel (.xlsx) file in the imports folder as a grid of
// text, and records who a file or folder was shared with. No binary xlsx is ever kept: the fake holds the cell grid itself in the
// FakeStore's driveTables collection (fixtures/drive-tables.json), keyed by the file's name. A Google Sheet with no grid there
// is read as a real Sheet (SpreadsheetApp), which is what the real layer reads too.
//
// Shares and conversions are kept in the control collection so a test can look at them:
//   control driveShares       { fileOrFolderId: [email, ...] }   who a file or folder was shared with
// shareFile answers { shared: [email], failed: [{email, status, reason}] }: an address Drive refuses is listed in failed and the rest are shared.
//   control driveConversions  [{ of: fileId, name, trashed: true }]   each xlsx read: a one-time copy, trashed after reading
// The fake never calls DriveApp's own sharing (it mails people).

var FAKE_SHEET_MIME_ = 'application/vnd.google-apps.spreadsheet';
var FAKE_XLSX_MIME_ = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function makeFakeDrive_(store) {
  var SYS = 'drive';
  function fixture(name) {
    try { return store.get('driveTables', String(name)); } catch (e) { return null; } // a fake-data Sheet seeded before this collection has no tab for it
  }
  return {
    readTable: function (fileId) {
      fakeCheck_(store, SYS, 'readTable');
      var f;
      try { f = DriveApp.getFileById(String(fileId)); } catch (e) { throw Services.error('Drive', 404, 'notFound', 'the file is not there.'); }
      var name = f.getName(), mime = f.getMimeType();
      var isXlsx = mime === FAKE_XLSX_MIME_ || /\.xlsx$/i.test(name), isSheet = mime === FAKE_SHEET_MIME_;
      if (!isXlsx && !isSheet) throw Services.error('Drive', 415, 'notASheet', 'the file is not a Google Sheet or an Excel file.');
      var fix = fixture(name), out;
      if (fix) out = { tab: fix.tab || 'Sheet1', tabs: fix.tabs || 1, rows: fix.rows };
      else if (isSheet) {
        var tabs = SpreadsheetApp.openById(String(fileId)).getSheets();
        out = { tab: tabs[0].getName(), tabs: tabs.length, rows: tabs[0].getDataRange().getValues() };
      } else throw Services.error('Drive', 422, 'notConvertible', 'the stand-in Drive reads only the fixture files (fixtures/drive-tables.json).');
      if (isXlsx) { // the real layer converts a copy and trashes it; the original is not touched
        var made = store.get('control', 'driveConversions') || [];
        made.push({ of: String(fileId), name: name, trashed: true });
        store.put('control', 'driveConversions', made);
      }
      return { name: name, kind: isXlsx ? 'xlsx' : 'sheet', tab: out.tab, tabs: out.tabs,
        rows: out.rows.map(function (r) { return r.map(function (c) { return String(c == null ? '' : c); }); }) };
    },
    shareFile: function (fileId, emails) {
      var rule = fakeCheck_(store, SYS, 'shareFile', true);
      var all = store.get('control', 'driveShares') || {};
      var have = all[String(fileId)] || [], want = [], shared = [], failed = [];
      [].concat(emails || []).forEach(function (e) {
        var email = String(e || '').trim().toLowerCase();
        if (email && want.indexOf(email) < 0) want.push(email);
      });
      // A rule of 'empty' or 'short' acts out Drive refusing some of the addresses: the others are shared, the refused ones are listed.
      var ok = rule && rule.status !== 'timeout' ? fakeShrink_(rule, want) : want;
      want.forEach(function (email) {
        if (ok.indexOf(email) < 0) { failed.push({ email: email, status: 403, reason: rule.reason || 'forbidden' }); return; }
        shared.push(email);
        if (have.indexOf(email) < 0) have.push(email);
      });
      all[String(fileId)] = have;
      store.put('control', 'driveShares', all);
      if (rule && rule.status === 'timeout') throw fakeError_(SYS, rule); // landed, and no answer came back
      return { shared: shared, failed: failed };
    },
    unshareFile: function (fileId, emails) {
      fakeCheck_(store, SYS, 'unshareFile', true);
      var all = store.get('control', 'driveShares') || {}, gone = [];
      var have = all[String(fileId)] || [];
      [].concat(emails || []).forEach(function (e) {
        var email = String(e || '').trim().toLowerCase(), at = have.indexOf(email);
        if (at >= 0) { have.splice(at, 1); gone.push(email); }
      });
      all[String(fileId)] = have;
      store.put('control', 'driveShares', all);
      return { removed: gone, failed: 0 };
    }
  };
}
