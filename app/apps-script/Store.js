// Store: the Sheet layer over the master record.
//
// - One tab per record type, schema in Schema.js.
// - Reads: one getValues() per tab, never row by row (T06).
// - Writes: one Sheets.Spreadsheets.batchUpdate per action. batchUpdate is
//   atomic across tabs, so a change and its Log rows land together or not at
//   all (values.batchUpdate is not atomic; LLL learned this).
// - Every action runs under the script lock: tryLock(10 s), held briefly,
//   never around a GAdmin call (T06).
// - Tabs are hard-locked (LLL hardLock_): no warning-only, no editors, no
//   domain editing. The owner (the tool account) can always edit.

var Store = {
  book: function () {
    var id = Settings.get('SHEET_ID');
    if (!id) throw Debug.userError('The tool is not set up: SHEET_ID is missing.');
    return SpreadsheetApp.openById(id);
  },

  sheet: function (tab) {
    var sh = Store.book().getSheetByName(tab);
    if (!sh) throw Debug.userError('The master record has no ' + tab + ' tab. Run setupSheet().');
    return sh;
  },

  // Rows as objects; each carries _row, its 1-based sheet row, for updates.
  read: function (tab) {
    var values = Store.sheet(tab).getDataRange().getValues();
    var header = values[0] || [];
    if (header.join('|') !== Schema.tabs[tab].join('|')) {
      throw Debug.userError('The ' + tab + ' tab header does not match the schema.');
    }
    var out = [];
    for (var i = 1; i < values.length; i++) {
      var o = Schema.toObject(tab, values[i]);
      o._row = i + 1;
      out.push(o);
    }
    return out;
  },

  // A transaction: one action a tech took. Collect record changes with
  // update()/append() and field-level Log rows with log(), then commit it.
  tx: function (techEmail, action) {
    var t = {
      id: 'tx-' + now_().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + '-' + Utilities.getUuid().slice(0, 4),
      when: now_().toISOString(),
      tech: techEmail,
      action: action,
      updates: [],
      deletes: [],
      appends: []
    };
    t.update = function (tab, row, record) { t.updates.push({ tab: tab, row: row, record: record }); return t; };
    t.append = function (tab, record) { t.appends.push({ tab: tab, record: record }); return t; };
    t.del = function (tab, row) { t.deletes.push({ tab: tab, row: row }); return t; };
    t.log = function (e) {
      t.appends.push({ tab: 'Log', record: {
        txId: t.id, when: t.when, tech: t.tech, action: t.action, serial: e.serial || '', person: e.person || '',
        system: e.system || 'Record', field: e.field, old: e.old, 'new': e['new'], result: e.result || 'done'
      } });
      return t;
    };
    return t;
  },

  // The one write per action. change = { updates: [{tab,row,record}], deletes: [{tab,row}],
  // appends: [{tab,record}] }. Order inside the batch: updates, then deletes
  // (highest row first, so earlier deletes never shift later ones), then appends.
  commit: function (change) {
    var book = Store.book();
    var ids = {};
    function sheetId(tab) {
      if (!(tab in ids)) {
        var sh = book.getSheetByName(tab);
        if (!sh) throw Debug.userError('The master record has no ' + tab + ' tab. Run setupSheet().');
        ids[tab] = sh.getSheetId();
      }
      return ids[tab];
    }
    function rowData(tab, record) {
      return { values: Schema.toRow(tab, record).map(function (v) { return { userEnteredValue: { stringValue: v } }; }) };
    }
    var requests = [];
    (change.updates || []).forEach(function (u) {
      requests.push({ updateCells: {
        start: { sheetId: sheetId(u.tab), rowIndex: u.row - 1, columnIndex: 0 },
        rows: [rowData(u.tab, u.record)], fields: 'userEnteredValue'
      } });
    });
    (change.deletes || []).slice().sort(function (a, b) { return b.row - a.row; }).forEach(function (d) {
      if (d.row < 2) throw new Error('Store: refusing to delete the header row');
      requests.push({ deleteDimension: { range: { sheetId: sheetId(d.tab), dimension: 'ROWS', startIndex: d.row - 1, endIndex: d.row } } });
    });
    var byTab = {};
    (change.appends || []).forEach(function (a) { (byTab[a.tab] = byTab[a.tab] || []).push(rowData(a.tab, a.record)); });
    Object.keys(byTab).forEach(function (tab) {
      requests.push({ appendCells: { sheetId: sheetId(tab), rows: byTab[tab], fields: 'userEnteredValue' } });
    });
    if (!requests.length) return;
    Sheets.Spreadsheets.batchUpdate({ requests: requests }, book.getId());
  },

  // The top n data rows of a tab, in one request (the yearly Log move).
  dropTop: function (tab, n) {
    if (!n) return;
    var book = Store.book();
    var sh = book.getSheetByName(tab);
    Sheets.Spreadsheets.batchUpdate({ requests: [{ deleteDimension: { range: { sheetId: sh.getSheetId(), dimension: 'ROWS', startIndex: 1, endIndex: 1 + n } } }] }, book.getId());
  },

  // Nightly copies: update rows whose key matches, append the rest, in one
  // batchUpdate. Each record gets copied = stamp.
  upsert: function (tab, keyField, records, stamp) {
    var rows = Store.read(tab);
    var at = {};
    rows.forEach(function (r) { at[r[keyField]] = r._row; });
    var change = { updates: [], appends: [] };
    records.forEach(function (rec) {
      rec.copied = stamp;
      if (at[rec[keyField]]) change.updates.push({ tab: tab, row: at[rec[keyField]], record: rec });
      else change.appends.push({ tab: tab, record: rec });
    });
    Store.commit(change);
  },

  // Deletes every row the predicate picks, in one batchUpdate. Returns how many.
  deleteWhere: function (tab, pick) {
    var gone = Store.read(tab).filter(pick).map(function (r) { return { tab: tab, row: r._row }; });
    Store.commit({ deletes: gone });
    return gone.length;
  },

  withLock: function (fn) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) throw Debug.userError('Busy: another change is being saved. Try again.');
    try {
      var result = fn();
      SpreadsheetApp.flush();
      return result;
    } finally {
      lock.releaseLock();
    }
  },

  // Creates missing tabs with their headers, refuses header drift, locks every tab.
  ensureStructure: function () {
    var book = Store.book();
    Object.keys(Schema.tabs).forEach(function (tab) {
      var header = Schema.tabs[tab];
      var sh = book.getSheetByName(tab);
      if (!sh) {
        sh = book.insertSheet(tab);
        sh.getRange(1, 1, 1, header.length).setValues([header]);
        sh.setFrozenRows(1);
      } else {
        var have = sh.getRange(1, 1, 1, header.length).getValues()[0];
        if (have.join('|') !== header.join('|')) {
          throw Debug.userError('The ' + tab + ' tab header does not match the schema; fix it before setup.');
        }
      }
      Store.hardLock(sh);
    });
  },

  hardLock: function (sheet) {
    var p = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET)[0] || sheet.protect();
    p.setDescription('Changed only through the web page');
    p.setWarningOnly(false);
    var editors = p.getEditors().map(function (u) { return u.getEmail(); });
    if (editors.length) p.removeEditors(editors);
    if (p.canDomainEdit()) p.setDomainEdit(false);
  }
};
