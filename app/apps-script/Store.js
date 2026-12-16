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

  // --- the Log, read by window (T43, T45) --------------------------------------
  // The Log keeps every school year and grows for good, so nothing reads it whole:
  // the newest rows by range, one or two columns to find rows, then just those rows.
  // (Every other tab is small and still comes whole through read().)
  LOG_BLOCK: 5000,      // rows per getValues call when a stretch of the Log is read
  LOG_COLUMN_BLOCK: 100000, // rows per call when one column is read
  LOG_GAP: 200,         // rows between two wanted rows that are still read as one block
  LOG_RANGES: 100,      // ranges in one values.batchGet request

  logSheet_: function () {
    var sh = Store.sheet('Log');
    var head = Schema.tabs.Log;
    var have = sh.getRange(1, 1, 1, head.length).getValues()[0] || [];
    if (have.join('|') !== head.join('|')) throw Debug.userError('The Log tab header does not match the schema.');
    return sh;
  },

  // How many entries the Log holds.
  logCount: function () { return Math.max(0, Store.sheet('Log').getLastRow() - 1); },

  // Sheet rows first..last as objects (each with _row), a block at a time.
  logObjects_: function (sh, first, last) {
    var out = [];
    var width = Schema.tabs.Log.length;
    for (var at = first; at <= last; at += Store.LOG_BLOCK) {
      var n = Math.min(Store.LOG_BLOCK, last - at + 1);
      var values = sh.getRange(at, 1, n, width).getValues();
      for (var i = 0; i < values.length; i++) {
        var o = Schema.toObject('Log', values[i]);
        o._row = at + i;
        out.push(o);
      }
    }
    return out;
  },

  // The newest n entries, oldest of them first.
  readLogTail: function (n) {
    var sh = Store.logSheet_();
    var last = sh.getLastRow();
    return Store.logObjects_(sh, Math.max(2, last - Math.max(0, n) + 1), last);
  },

  // Every entry, in blocks: for a full export, which needs them all.
  readLogAll: function () {
    var sh = Store.logSheet_();
    return Store.logObjects_(sh, 2, sh.getLastRow());
  },

  // Whole columns (keys as in a row object: 'serial', 'txId', 'new'...) from sheet row
  // `from` (default 2) on: { first, rows, cols: { key: [values] } }, cols[key][i] being sheet row first + i.
  readLogColumns: function (keys, from) {
    var sh = Store.logSheet_();
    var index = Schema.tabs.Log.map(Schema.key);
    var first = Math.max(2, from || 2);
    var last = sh.getLastRow();
    var out = { first: first, rows: Math.max(0, last - first + 1), cols: {} };
    keys.forEach(function (k) {
      var c = index.indexOf(k);
      if (c < 0) throw new Error('Store: no Log column ' + k);
      var vals = [];
      for (var at = first; at <= last; at += Store.LOG_COLUMN_BLOCK) {
        var n = Math.min(Store.LOG_COLUMN_BLOCK, last - at + 1);
        var got = sh.getRange(at, c + 1, n, 1).getValues();
        for (var i = 0; i < got.length; i++) vals.push(String(got[i][0] == null ? '' : got[i][0]));
      }
      out.cols[k] = vals;
    });
    return out;
  },

  // The sheet rows whose entry (only `keys` filled in) pred picks, ascending. pred(entry, row)
  // may also just collect what it needs and return false, as the Audit scans do.
  findLogRows: function (keys, pred, from) {
    var c = Store.readLogColumns(keys, from);
    var hits = [];
    for (var i = 0; i < c.rows; i++) {
      var o = {};
      for (var k = 0; k < keys.length; k++) o[keys[k]] = c.cols[keys[k]][i];
      if (pred(o, c.first + i)) hits.push(c.first + i);
    }
    return hits;
  },

  // Just these sheet rows (any order) as objects with _row, ascending. Near rows share one
  // range; the ranges go to Sheets together, a request at a time (values.batchGet).
  readLogRows: function (rowNumbers) {
    if (!rowNumbers.length) return [];
    Store.logSheet_();
    var want = {};
    rowNumbers.forEach(function (r) { want[r] = true; });
    var blocks = Core.logBlocks(rowNumbers, Store.LOG_GAP);
    var last = String.fromCharCode(64 + Schema.tabs.Log.length);
    var id = Store.book().getId();
    var out = [];
    for (var i = 0; i < blocks.length; i += Store.LOG_RANGES) {
      var part = blocks.slice(i, i + Store.LOG_RANGES);
      var res = Sheets.Spreadsheets.Values.batchGet(id, {
        ranges: part.map(function (b) { return "'Log'!A" + b.first + ':' + last + b.last; }),
        valueRenderOption: 'UNFORMATTED_VALUE'
      });
      (res.valueRanges || []).forEach(function (vr, k) {
        var rows = vr.values || [];
        for (var j = 0; j < rows.length; j++) {
          var n = part[k].first + j;
          if (!want[n]) continue;
          var o = Schema.toObject('Log', rows[j]);
          o._row = n;
          out.push(o);
        }
      });
    }
    return out;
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
    // A run of neighbouring rows as one request (the Log's oldest rows, T45). Highest run first.
    (change.deleteRanges || []).slice().sort(function (a, b) { return b.from - a.from; }).forEach(function (d) {
      if (d.from < 2) throw new Error('Store: refusing to delete the header row');
      requests.push({ deleteDimension: { range: { sheetId: sheetId(d.tab), dimension: 'ROWS', startIndex: d.from - 1, endIndex: d.to } } });
    });
    var byTab = {};
    (change.appends || []).forEach(function (a) { (byTab[a.tab] = byTab[a.tab] || []).push(rowData(a.tab, a.record)); });
    Object.keys(byTab).forEach(function (tab) {
      requests.push({ appendCells: { sheetId: sheetId(tab), rows: byTab[tab], fields: 'userEnteredValue' } });
    });
    if (!requests.length) return;
    Sheets.Spreadsheets.batchUpdate({ requests: requests }, book.getId());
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
        // A tab set up before columns were added at the end of its schema is only as wide as it was.
        var have = sh.getRange(1, 1, 1, Math.min(header.length, sh.getMaxColumns())).getValues()[0];
        if (have.join('|') !== header.join('|')) {
          var done = have.length;
          while (done > 0 && have[done - 1] === '') done--;
          // The header so far is the schema's first columns: write the new header cells (T46).
          if (done > 0 && done < header.length && have.slice(0, done).join('|') === header.slice(0, done).join('|')) {
            if (sh.getMaxColumns() < header.length) sh.insertColumnsAfter(sh.getMaxColumns(), header.length - sh.getMaxColumns());
            sh.getRange(1, done + 1, 1, header.length - done).setValues([header.slice(done)]);
          } else {
            throw Debug.userError('The ' + tab + ' tab header does not match the schema; fix it before setup.');
          }
        }
      }
      Store.fitColumns_(sh, header.length);
      Store.hardLock(sh);
    });
  },

  // A new tab has 26 columns. Google counts every cell of the grid against the 20 million
  // limit, filled or not, so the Log would cost 26 cells a row instead of 11. Keep only
  // the columns the schema uses.
  fitColumns_: function (sh, width) {
    var extra = sh.getMaxColumns() - width;
    if (extra > 0) sh.deleteColumns(width + 1, extra);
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
