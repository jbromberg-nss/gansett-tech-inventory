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
  // The header state each tab was last seen in during this execution ('ok', 'short', 'long' or 'bad', see Schema.headerState), so
  // Store.commit widens a short tab and does not re-read the header of a tab it has just seen whole.
  seen_: {},

  // --- the per-execution read memo (H2, B1) ----------------------------------------------
  // One page call (serve_, doGet) reads each tab from the Sheet at most once: the first read keeps the tab's
  // cell values, and every later read of it builds its own row objects from them, so one caller can never change
  // what the next one reads. The memo only exists inside memoize(): code run from the editor or from a test
  // without it reads the Sheet every time, as before.
  //   - Store.commit forgets the tabs it writes (a tab another module reads again then comes fresh).
  //   - Store.withLock forgets everything when it takes the lock and when it lets go: whatever is read inside the
  //     lock is read after the lock was won, never from before.
  //   - A remembered tab expires after MEMO_MS, so a long timed job never works from a stale read.
  // Any code that writes a tab other than through commit calls Store.forget().
  MEMO_MS: 20000,
  memo_: null,
  memoDepth_: 0,
  bookMemo_: null,
  // What LogIndex learned inside this execution about the Log's two summaries (see LogIndex.js): whether each is usable, and the Audit
  // state it read. Dropped with the memo, by any forget() and when a transaction is committed.
  cp_: null,

  memoize: function (fn) {
    if (Store.memoDepth_ === 0) { Store.memo_ = {}; Store.bookMemo_ = null; Store.cp_ = null; }
    Store.memoDepth_++;
    try {
      return fn();
    } finally {
      Store.memoDepth_--;
      if (Store.memoDepth_ === 0) { Store.memo_ = null; Store.bookMemo_ = null; Store.cp_ = null; }
    }
  },

  // Drops what is remembered about these tabs (all of them when none are named).
  forget: function (tabs) {
    Store.cp_ = null;
    if (!Store.memo_) return;
    if (!tabs) { Store.memo_ = {}; return; }
    tabs.forEach(function (t) { delete Store.memo_[t]; });
  },

  // Reads a settings tab (District, Schools) for an execution to run on: fn does the read. A read that fails is tried once more (a
  // timed-out or throttled Sheets call usually answers the next time), and then the call fails with a plain message. It never falls
  // back to the sample values: an execution on samples works out the wrong OUs and a save would write the samples over the real
  // settings (round 2 architecture review M2). The samples are for a tab with no rows (a fresh copy, the tests), which is no failure.
  READ_TRIES: 2, // a timed-out read can itself take a long while: one more try, not several
  READ_WAIT_MS: 700,
  readSettings: function (what, where, fn) {
    for (var attempt = 1; ; attempt++) {
      try {
        return fn();
      } catch (e) {
        if (e && e.name === 'UserError') throw e; // our own message, such as "the tool is not set up"
        if (attempt >= Store.READ_TRIES) {
          console.log('[warn] ' + where + ': read failed after ' + attempt + ' tries: ' + Core.scrub(e && e.name)); // the execution log only: the Debug_Log tab is in the same Sheet that is not answering
          throw Debug.userError('The ' + what + ' could not be read just now (Google Sheets did not answer), so nothing was done. Try again in a minute.');
        }
        Utilities.sleep(Store.READ_WAIT_MS * attempt);
      }
    }
  },

  // The master record's spreadsheet. Inside memoize it is opened once for the call (the setting cannot change under one call).
  book: function () {
    if (Store.bookMemo_) return Store.bookMemo_;
    var id = Settings.get('SHEET_ID');
    if (!id) throw Debug.userError('The tool is not set up: SHEET_ID is missing.');
    var book = SpreadsheetApp.openById(id);
    if (Store.memo_) Store.bookMemo_ = book;
    return book;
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
    var have = Schema.headerOf(sh.getRange(1, 1, 1, Math.min(head.length, sh.getMaxColumns())).getValues());
    Store.seen_.Log = Schema.headerState('Log', have);
    if (Store.seen_.Log === 'bad') throw Debug.userError('The Log tab header does not match the schema.');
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
  // `from` (default 2) on, to row `to` (default the last): { first, rows, cols: { key: [values] } }, cols[key][i] being sheet row first + i.
  readLogColumns: function (keys, from, to) {
    var sh = Store.logSheet_();
    var index = Schema.tabs.Log.map(Schema.key);
    var first = Math.max(2, from || 2);
    var last = to ? Math.min(to, sh.getLastRow()) : sh.getLastRow();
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

  // The sheet rows (ascending) whose Log column `key` ('serial', 'person' or 'txId') is one of `values`, from sheet row `from` (default 2) on:
  // what findLogRows([key], row has one of them, from) answers, from the Log index and the rows past it when the index fits the Log
  // (LogIndex.js), from the whole column when it does not.
  logRowsOf: function (key, values, from) { return LogIndex.rowsOf(key, values, from); },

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
      var res = Store.batchGet_(id, {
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

  // A tab's cell values, header row included and checked: from the memo when this page call has read the tab
  // lately, else from the Sheet.
  values_: function (tab) {
    var memo = Store.memo_;
    var hit = memo && memo[tab];
    if (hit && Date.now() - hit.at < Store.MEMO_MS) return hit.values;
    var values = Store.sheet(tab).getDataRange().getValues();
    var header = Schema.headerOf(values);
    var state = Store.seen_[tab] = Schema.headerState(tab, header);
    // A tab set up before columns were added at the end of its schema reads with those columns blank; the first write
    // adds them (Store.commit). Anything under a column the header does not name makes it no short tab, but a damaged one.
    if (state === 'bad' || (state === 'short' && values.slice(1).some(function (r) { return r.slice(header.length).some(function (v) { return String(v) !== ''; }); }))) {
      throw Debug.userError('The ' + tab + ' tab header does not match the schema.');
    }
    if (memo) memo[tab] = { at: Date.now(), values: values };
    return values;
  },

  // Rows as objects; each carries _row, its 1-based sheet row, for updates.
  read: function (tab) {
    var values = Store.values_(tab);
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

  // ADR-0005 rule 6, at the one place every row is saved: no device is kept, in inventory or in Deleted_Devices, without a school
  // that is in Management → Schools and a role. Each row `change` writes to those two tabs is asked (Plan.deviceFaults); a row that
  // is only deleted is not (it leaves). Store.commit refuses the whole change when any row fails, so no path can forget it; Actions.run asks
  // the same thing ahead of its questions, to answer with a refusal the page can act on. A caller that saves the school list in the
  // same change (retiring a school moves its deleted rows to a school the same save adds) names the codes in `change.schoolCodes`.
  // @param {{updates: Array, appends: Array, schoolCodes: ?string[]}} change
  // @return {Array<{tab: string, serial: string, faults: Array<{field: string, text: string}>}>} empty when every row is whole
  DEVICE_TABS_: ['Devices', 'Deleted_Devices'],
  deviceFaults: function (change) {
    var codes = change.schoolCodes || Core.SCHOOLS, out = [];
    ['updates', 'appends'].forEach(function (k) {
      (change[k] || []).forEach(function (w) {
        if (Store.DEVICE_TABS_.indexOf(w.tab) < 0) return;
        var f = Plan.deviceFaults(w.record, codes);
        if (f.length) out.push({ tab: w.tab, serial: String(w.record.serial || ''), faults: f });
      });
    });
    return out;
  },

  // The one write per action. change = { updates: [{tab,row,record}], deletes: [{tab,row}],
  // appends: [{tab,record}] }. Order inside the batch: updates, then deletes
  // (highest row first, so earlier deletes never shift later ones), then appends.
  commit: function (change) {
    var faults = Store.deviceFaults(change);
    if (faults.length) throw Debug.userError(Plan.faultText(faults)); // rule 6: nothing is written, whoever asked
    var book = Store.book();
    var ids = {};
    function sheetId(tab) {
      if (!(tab in ids)) {
        var sh = book.getSheetByName(tab);
        if (!sh) throw Debug.userError('The master record has no ' + tab + ' tab. Run setupSheet().');
        if (Store.seen_[tab] !== 'ok' && Store.seen_[tab] !== 'long') Store.widen_(sh, tab); // a tab from before a column was added gets it with this write (a longer one is written by position and its extra columns left alone)
        ids[tab] = sh.getSheetId();
      }
      return ids[tab];
    }
    function rowData(tab, record) {
      return { values: Schema.toRow(tab, record).map(function (v) { return { userEnteredValue: { stringValue: v } }; }) };
    }
    // A tab is a grid of rows (a new tab has 1,000): appendCells uses the empty rows of the grid before it adds any, and a delete takes
    // grid rows away. Google Sheets refuses the delete that would leave no row under the frozen header ("Sorry, it is not possible to
    // delete all non-frozen rows", HTTP 400, the whole batch with it). So once a tab has taken about a thousand appends in its life, the
    // commit that removes its last row is refused, whichever tab it is. Before the deletes of such a commit one empty row is added to the
    // end of the grid (appendDimension: the delete indexes do not move). `spare` forces it for every tab with deletes (the retry below).
    function build(spare) {
      var requests = [];
      (change.updates || []).forEach(function (u) {
        requests.push({ updateCells: {
          start: { sheetId: sheetId(u.tab), rowIndex: u.row - 1, columnIndex: 0 },
          rows: [rowData(u.tab, u.record)], fields: 'userEnteredValue'
        } });
      });
      var removing = {};
      (change.deletes || []).forEach(function (d) { removing[d.tab] = (removing[d.tab] || 0) + 1; });
      (change.deleteRanges || []).forEach(function (d) { removing[d.tab] = (removing[d.tab] || 0) + (d.to - d.from + 1); });
      Object.keys(removing).forEach(function (tab) {
        var id = sheetId(tab), need = 1;
        if (!spare) need = Store.FROZEN_ROWS_ + 1 - (book.getSheetByName(tab).getMaxRows() - removing[tab]);
        if (need > 0) requests.push({ appendDimension: { sheetId: id, dimension: 'ROWS', length: need } });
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
      return requests;
    }
    var requests = build(false);
    if (!requests.length) return;
    try {
      try {
        Store.batchUpdate_({ requests: requests }, book.getId());
      } catch (e) {
        // The grid size read just before was behind (Sheets and the Spreadsheet service do not always agree within one execution): nothing was
        // applied, so the same changes are sent again with the spare row.
        if (!/not possible to delete all non-frozen rows/i.test(String(e && e.message))) throw e;
        Store.batchUpdate_({ requests: build(true) }, book.getId());
      }
      RateLimit.noteWritten_(change); // the Log rows a counted technician call added (RateLimit.js)
    } finally {
      var touched = {};
      ['updates', 'deletes', 'deleteRanges', 'appends'].forEach(function (k) { (change[k] || []).forEach(function (x) { touched[x.tab] = true; }); });
      Store.forget(Object.keys(touched));
    }
  },

  // Every tab's header row is frozen (ensureStructure), and Sheets keeps at least one row below the frozen ones.
  FROZEN_ROWS_: 1,

  // Sheets API rate limit (M6): every Sheets call is made as the tool account, 60 requests a minute per user. A 429 is
  // retried once after a wait (a minute outside the lock, as Google says; 2 s inside it, where others wait for the lock).
  // A request that was refused with 429 was not applied, so sending it again cannot write twice.
  RATE_WAIT_MS: 60000,
  RATE_WAIT_LOCKED_MS: 2000,
  lockDepth_: 0,

  rateLimited_: function (e) {
    var code = (e && e.details && e.details.code) || (e && e.code) || 0;
    return Number(code) === 429 || /rate limit|quota exceeded|RESOURCE_EXHAUSTED|\b429\b/i.test(String(e && e.message));
  },

  batchUpdate_: function (resource, bookId) {
    try {
      return Sheets.Spreadsheets.batchUpdate(resource, bookId);
    } catch (e) {
      if (!Store.rateLimited_(e)) throw e;
      Utilities.sleep(Store.lockDepth_ > 0 ? Store.RATE_WAIT_LOCKED_MS : Store.RATE_WAIT_MS);
      return Sheets.Spreadsheets.batchUpdate(resource, bookId);
    }
  },

  // A read of ranges through the Sheets API (values.batchGet), tried again once after a 429 as a write is: a read changes nothing.
  batchGet_: function (id, args) {
    try {
      return Sheets.Spreadsheets.Values.batchGet(id, args);
    } catch (e) {
      if (!Store.rateLimited_(e)) throw e;
      Utilities.sleep(Store.lockDepth_ > 0 ? Store.RATE_WAIT_LOCKED_MS : Store.RATE_WAIT_MS);
      return Sheets.Spreadsheets.Values.batchGet(id, args);
    }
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

  // Deletes every row the predicate picks, in one batchUpdate, a run of neighbouring rows as one request (M10: the nightly Usage
  // expiry removes thousands of adjacent rows inside the lock). Returns how many.
  deleteWhere: function (tab, pick) {
    var rows = Store.read(tab).filter(pick).map(function (r) { return r._row; });
    if (!rows.length) return 0;
    Store.commit({ deleteRanges: Core.rowRuns(rows).map(function (r) { return { tab: tab, from: r.from, to: r.to }; }) });
    return rows.length;
  },

  withLock: function (fn) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) throw Debug.userError('Busy: another change is being saved. Try again.');
    Store.lockDepth_++;
    try {
      Store.forget(); // everything read inside the lock is read after it was won
      Settings.reload(); // so are the Script Properties (another execution may have changed one while this one waited)
      var result = fn();
      SpreadsheetApp.flush();
      return result;
    } finally {
      Store.lockDepth_--;
      Store.forget();
      lock.releaseLock();
    }
  },

  // Creates missing tabs with their headers, refuses header drift, locks every tab.
  ensureStructure: function () {
    // The Log's summary tabs are made by their job when the Log is long enough (LogIndex.MIN_ROWS), not before.
    var summaries = Object.keys(LogIndex.TABS).map(function (w) { return LogIndex.TABS[w]; });
    Object.keys(Schema.tabs).forEach(function (tab) {
      if (summaries.indexOf(tab) >= 0 && !Store.book().getSheetByName(tab)) return;
      Store.ensureTab_(tab);
    });
    Store.forget(); // setup wrote headers and made tabs outside commit
  },

  // One tab: made with its header when missing (a copy set up before the tab existed), widened when it is narrower than its schema, locked.
  // Setup and Rooms.save (the first list on an older copy) are the only callers; both run inside the lock or as the owner at set-up.
  ensureTab_: function (tab) {
    var book = Store.book();
    var header = Schema.tabs[tab];
    var sh = book.getSheetByName(tab);
    if (!sh) {
      sh = book.insertSheet(tab);
      sh.getRange(1, 1, 1, header.length).setValues([header]);
      sh.setFrozenRows(1);
    } else {
      Store.widen_(sh, tab); // a tab set up before columns were added at the end of its schema is only as wide as it was
    }
    Store.fitColumns_(sh, header.length);
    Store.hardLock(sh);
  },

  // A tab set up before columns were added at the end of its schema is only as wide as it was: gives it the new columns
  // (the grid, then the header cells), as setupSheet does (T46). Called by ensureStructure and, so that a code refresh
  // without setupSheet does not stop the app, by Store.commit before it writes to a tab. A header that is not the start
  // of the schema is refused. Returns true when it widened the tab.
  widen_: function (sh, tab) {
    var header = Schema.tabs[tab];
    var have = Schema.headerOf(sh.getRange(1, 1, 1, Math.min(header.length, sh.getMaxColumns())).getValues());
    var state = Store.seen_[tab] = Schema.headerState(tab, have);
    if (state === 'ok') return false;
    if (state === 'bad') throw Debug.userError('The ' + tab + ' tab header does not match the schema; fix it before setup.');
    if (sh.getMaxColumns() < header.length) sh.insertColumnsAfter(sh.getMaxColumns(), header.length - sh.getMaxColumns());
    sh.getRange(1, have.length + 1, 1, header.length - have.length).setValues([header.slice(have.length)]);
    Store.seen_[tab] = 'ok';
    return true;
  },

  // A new tab has 26 columns. Google counts every cell of the grid against the 20 million
  // limit, filled or not, so the Log would cost 26 cells a row instead of 11. Keep only
  // the columns the schema uses.
  // A tab that holds something beyond the schema's width (a newer version's columns after a rollback, M3) keeps its columns:
  // setupSheet under an older version must not delete data it cannot read.
  fitColumns_: function (sh, width) {
    var extra = sh.getMaxColumns() - width;
    if (extra <= 0) return;
    if (sh.getRange(1, width + 1, 1, extra).getValues()[0].some(function (v) { return String(v == null ? '' : v).trim() !== ''; })) return;
    sh.deleteColumns(width + 1, extra);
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
