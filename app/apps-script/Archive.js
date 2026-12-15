// Management → Archive (T09, T14 round 37; T06 limits).
//
// 1. Copies of the master record: an unedited copy of the whole Sheet, named
//    "Inventory YYYY-MM-DD HHMM", in a subfolder next to the Sheet (made if it is
//    not there). On a schedule from the nightly run (every day, every week on one
//    day, or every month on one date), or by Archive now. The newest N are kept;
//    older copies go to the Drive trash (0 keeps them all).
// 2. Log files: from Aug 1 the past school year's Log moves out of the master
//    record into its own sheet, "Log 2025-26", in the same subfolder. Rows are
//    copied 5,000 at a time; the live rows go only after the file's count
//    matches. Log files older than N school years go to the Drive trash (0, the
//    default, keeps them all). T06: Aug 1 falls after the rollover window, so a
//    rollover stays undoable until its rows move.
//
// Needs the Drive scope (DriveApp): the subfolder, the copies and the trash.
var Archive = {
  // The folder sits next to the master record, so inside tech-inventory-data with
  // tech-inventory-imports and tech-inventory-exports. Off until an admin switches it on.
  DEFAULTS: { on: false, every: 'week', day: 'Sun', keep: 8, logKeep: 0, folder: 'tech-inventory-archive' },
  DAYS: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  COPY_RE: /^Inventory \d{4}-\d\d-\d\d \d{4}$/,
  LOG_RE: /^Log (\d{4})-\d\d$/,
  CHUNK: 5000,
  BUDGET_MS: 4 * 60 * 1000,

  settings: function () {
    var saved = {};
    try { saved = JSON.parse(Settings.get('ARCHIVE') || '{}') || {}; } catch (e) { saved = {}; }
    return Object.assign({}, Archive.DEFAULTS, saved);
  },

  // T14: settings the page sends, refused whole if anything is nonsense.
  // Fields left out keep their current values.
  clean: function (s) {
    var given = s || {}, cur = Archive.settings();
    s = Object.assign({}, cur, given);
    var every = String(s.every);
    if (['day', 'week', 'month'].indexOf(every) < 0) throw Debug.userError('How often is every day, every week or every month.');
    // A day left out keeps the current one only if "how often" did not change.
    var day = given.day !== undefined && given.day !== null ? String(given.day).trim() : every === cur.every ? String(cur.day) : '';
    if (every === 'week' && !day) day = 'Sun';
    if (every === 'week' && Archive.DAYS.indexOf(day) < 0) throw Debug.userError('The day of the week is Sun to Sat.');
    if (every === 'month') {
      if (!day) day = '1';
      if (!/^\d+$/.test(day) || Number(day) < 1 || Number(day) > 28) throw Debug.userError('The day of the month is 1 to 28 (every month has those).');
      day = String(Number(day));
    }
    if (every === 'day') day = '';
    var whole = function (v, max, what) {
      var t = String(v === undefined || v === null ? '' : v).trim();
      if (!/^\d+$/.test(t) || Number(t) > max) throw Debug.userError(what + ' is a whole number from 0 (keep all) to ' + max + '.');
      return Number(t);
    };
    var out = {
      on: !!s.on, every: every, day: day, keep: whole(s.keep, 365, 'Copies kept'), logKeep: whole(s.logKeep, 50, 'School years each Log file is kept'),
      folder: String(s.folder || '').trim().replace(/[\/\\]/g, ' ').replace(/\s+/g, ' ').slice(0, 80)
    };
    if (out.on && !out.folder) throw Debug.userError('Give the subfolder a name first.');
    return out;
  },

  // One plain line per field, for the preview and the Log.
  describe: function (s) {
    return {
      'Archive automatically': s.on ? 'on' : 'off',
      'How often': s.every === 'day' ? 'every day' : s.every === 'week' ? 'every week on ' + s.day : 'every month on day ' + s.day,
      'Copies kept': s.keep ? 'the newest ' + s.keep : 'all',
      'Log files kept': s.logKeep ? s.logKeep + ' school year' + (s.logKeep === 1 ? '' : 's') : 'all',
      'Subfolder': s.folder || '(none)'
    };
  },

  changes: function (was, now) {
    var a = Archive.describe(was), b = Archive.describe(now);
    return Object.keys(a).filter(function (k) { return a[k] !== b[k]; }).map(function (k) { return { field: k, old: a[k], 'new': b[k] }; });
  },

  // Which Log files are past keeping: a year's file goes when its start year
  // + 1 + logKeep reaches the current school year (0 keeps all).
  logsPastKeeping: function (names, logKeep) {
    if (!logKeep) return [];
    var thisYear = Archive.yearOf(Archive.localDay(now_()));
    return names.filter(function (n) { return Number(Archive.LOG_RE.exec(n)[1]) + 1 + logKeep <= thisYear; });
  },

  // T14: what saving would change, before it is saved: each changed field, and
  // the copies and Log files the new numbers would send to the Drive trash.
  preview: function (s) {
    var was = Archive.settings(), now = Archive.clean(s);
    var out = { changes: Archive.changes(was, now), trashCopies: [], trashLogs: [] };
    var f = now.folder && Archive.folder(now.folder, false);
    if (f) {
      if (now.keep > 0) out.trashCopies = Archive.files(f, Archive.COPY_RE).slice(now.keep).map(function (x) { return x.getName(); });
      out.trashLogs = Archive.logsPastKeeping(Archive.files(f, Archive.LOG_RE).map(function (x) { return x.getName(); }), now.logKeep);
    }
    return out;
  },

  save: function (tech, s) {
    var was = Archive.settings();
    var now = Archive.clean(s);
    var changes = Archive.changes(was, now);
    if (!changes.length) return Archive.state();
    Settings.set('ARCHIVE', JSON.stringify(now));
    var tx = Store.tx(tech.email, 'Archive settings');
    changes.forEach(function (c) { tx.log({ system: 'Setting', field: 'archive setting', old: c.field + ': ' + c.old, 'new': c.field + ': ' + c['new'] }); });
    Store.withLock(function () { Store.commit(tx); });
    return Archive.state();
  },

  // What Management → Archive shows: the settings, the last copy, the copies and Log files there.
  state: function () {
    var s = Archive.settings();
    s.defaults = Archive.DEFAULTS;
    s.last = Settings.get('ARCHIVE_LAST') || '';
    s.error = Settings.get('ARCHIVE_ERROR') || '';
    s.copies = [];
    s.logs = [];
    if (s.folder) {
      var f = Archive.folder(s.folder, false);
      if (f) {
        s.copies = Archive.files(f, Archive.COPY_RE).slice(0, 30).map(function (x) { return x.getName(); });
        s.logs = Archive.files(f, Archive.LOG_RE).map(function (x) { return x.getName(); });
      }
    }
    return s;
  },

  // The subfolder next to the master record Sheet.
  folder: function (name, make) {
    var sheet = DriveApp.getFileById(Settings.get('SHEET_ID'));
    var parents = sheet.getParents();
    var parent = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
    var it = parent.getFoldersByName(name);
    if (it.hasNext()) return it.next();
    return make ? parent.createFolder(name) : null;
  },

  // The three folders every copy keeps next to its master record. setupSheet and
  // the test copy's setup make them up front, so the real copy and the test copy
  // have the same layout from day one (each is otherwise made when first used).
  ensureFolders: function () {
    return [Archive.settings().folder, Import.FOLDER, Views.EXPORTS_FOLDER].map(function (n) {
      return Archive.folder(n, true).getName();
    });
  },

  // Files in the folder whose name matches, newest (highest name) first.
  files: function (folder, re) {
    var out = [];
    var it = folder.getFiles();
    while (it.hasNext()) { var f = it.next(); if (re.test(f.getName())) out.push(f); }
    return out.sort(function (a, b) { return a.getName() < b.getName() ? 1 : a.getName() > b.getName() ? -1 : 0; });
  },

  pad: function (n) { return (n < 10 ? '0' : '') + n; },
  // Script time zone (Apps Script runs Date in the project's zone).
  localDay: function (d) { return d.getFullYear() + '-' + Archive.pad(d.getMonth() + 1) + '-' + Archive.pad(d.getDate()); },

  // Archive now (a tech) or on schedule (the nightly run).
  copyNow: function (tech) {
    var s = Archive.settings();
    if (!s.folder) throw Debug.userError('Give the subfolder a name first.');
    var f = Archive.folder(s.folder, true);
    var t = now_();
    var name = 'Inventory ' + Archive.localDay(t) + ' ' + Archive.pad(t.getHours()) + Archive.pad(t.getMinutes());
    SpreadsheetApp.flush();
    DriveApp.getFileById(Settings.get('SHEET_ID')).makeCopy(name, f);
    var trashed = [];
    if (s.keep > 0) Archive.files(f, Archive.COPY_RE).slice(s.keep).forEach(function (x) { x.setTrashed(true); trashed.push(x.getName()); });
    Settings.set('ARCHIVE_LAST', t.toISOString());
    var tx = Store.tx(tech ? tech.email : 'nightly', 'Archive the master record');
    tx.log({ system: 'Setting', field: 'archive', old: trashed.length ? 'trashed ' + trashed.join(', ').slice(0, 300) : '', 'new': s.folder + '/' + name });
    Store.withLock(function () { Store.commit(tx); });
    return { ok: true, name: name, folder: s.folder, trashed: trashed };
  },

  // Is a scheduled copy due tonight? A missed day catches up at the next run.
  due: function (s, t) {
    if (!s.on || !s.folder) return false;
    var last = Settings.get('ARCHIVE_LAST');
    if (!last) return true;
    var lastDay = Archive.localDay(new Date(last)), today = Archive.localDay(t);
    if (lastDay >= today) return false;
    var since = Math.round((Date.parse(today) - Date.parse(lastDay)) / 86400000);
    if (s.every === 'day') return true;
    if (s.every === 'week') return Archive.DAYS[t.getDay()] === s.day || since >= 7;
    return t.getDate() === Number(s.day) || since >= 31;
  },

  // The school year a day belongs to: Aug 1 to Jul 31. 2026-03-02 -> 2025.
  yearOf: function (iso) { var y = Number(String(iso).slice(0, 4)); return String(iso).slice(5, 10) >= '08-01' ? y : y - 1; },
  logName: function (y) { return 'Log ' + y + '-' + String(y + 1).slice(2); },

  // Moves the oldest past school year still in the live Log (one year a call).
  // Returns { moved, name } when a year finished, { partial } when the budget ran out.
  moveLog: function (started) {
    var s = Archive.settings();
    if (!s.folder) return { skipped: 'no subfolder' };
    var thisYear = Archive.yearOf(Archive.localDay(now_()));
    var log = Store.read('Log');
    if (!log.length || Archive.yearOf(log[0].when) >= thisYear) return { moved: 0 };
    var y = Archive.yearOf(log[0].when);
    var end = (y + 1) + '-08-01';
    var n = 0;
    while (n < log.length && String(log[n].when) < end) n++;
    // The Log only grows at the bottom, so the year must be the top rows.
    for (var i = n; i < log.length; i++) {
      if (String(log[i].when) < end) throw new Error('Log rows are out of order (row ' + log[i]._row + '); the Log archive stopped. Nothing was moved.');
    }
    var f = Archive.folder(s.folder, true);
    var name = Archive.logName(y);
    var file = Archive.files(f, new RegExp('^' + name + '$'))[0];
    var book;
    if (file) book = SpreadsheetApp.openById(file.getId());
    else {
      book = SpreadsheetApp.create(name);
      DriveApp.getFileById(book.getId()).moveTo(f);
    }
    var header = Schema.tabs.Log;
    var sh = book.getSheetByName('Log');
    if (!sh) { sh = book.getSheets()[0]; sh.setName('Log'); }
    if (sh.getLastRow() === 0) sh.getRange(1, 1, 1, header.length).setValues([header]);
    var done = sh.getLastRow() - 1;
    while (done < n) {
      if (started && Date.now() - started > Archive.BUDGET_MS) return { partial: done, of: n, name: name };
      var part = log.slice(done, Math.min(n, done + Archive.CHUNK)).map(function (r) { return Schema.toRow('Log', r); });
      sh.getRange(done + 2, 1, part.length, header.length).setNumberFormat('@').setValues(part);
      done += part.length;
    }
    SpreadsheetApp.flush();
    if (sh.getLastRow() - 1 !== n) throw new Error(name + ' has ' + (sh.getLastRow() - 1) + ' rows, expected ' + n + '; the live Log was left alone.');
    Store.withLock(function () {
      var again = Store.read('Log');
      if (again.length < n || String(again[n - 1].when) >= end || (again[n] && String(again[n].when) < end) || again[0].txId !== log[0].txId) {
        throw new Error('The Log changed while ' + name + ' was written; nothing was deleted. The next run tries again.');
      }
      Store.dropTop('Log', n);
      var tx = Store.tx('nightly', 'Move a school year\'s Log');
      tx.log({ system: 'Setting', field: 'log archive', old: '', 'new': s.folder + '/' + name + ': ' + n + ' entries' });
      Store.commit(tx);
    });
    return { moved: n, name: name };
  },

  // Log files older than N school years go to the Drive trash (0 keeps all).
  // The yearly Log files in the archive folder, newest first ([] when none).
  logYears: function () {
    var s = Archive.settings();
    if (!s.folder) return [];
    try {
      var f = Archive.folder(s.folder, false);
      return f ? Archive.files(f, Archive.LOG_RE).map(function (x) { return x.getName(); }) : [];
    } catch (e) { return []; }
  },

  // A past year's Log, read-only, newest first (T15: search reaches the
  // archive). Only a "Log YYYY-YY" file in the archive folder can be opened.
  readLog: function (name, limit) {
    name = String(name || '');
    if (!Archive.LOG_RE.test(name)) throw Debug.userError('No such Log year.');
    var s = Archive.settings();
    var f = s.folder && Archive.folder(s.folder, false);
    var file = f && Archive.files(f, new RegExp('^' + name + '$'))[0];
    if (!file) throw Debug.userError(name + ' is not in the archive folder.');
    var sh = SpreadsheetApp.openById(file.getId()).getSheetByName('Log');
    var vals = sh ? sh.getDataRange().getValues() : [];
    var rows = [];
    for (var i = vals.length - 1; i >= 1 && rows.length < limit; i--) rows.push(Schema.toObject('Log', vals[i]));
    return { rows: rows, total: Math.max(0, vals.length - 1) };
  },

  pruneLogs: function () {
    var s = Archive.settings();
    if (!s.folder || !s.logKeep) return [];
    var f = Archive.folder(s.folder, false);
    if (!f) return [];
    var files = Archive.files(f, Archive.LOG_RE);
    var go = Archive.logsPastKeeping(files.map(function (x) { return x.getName(); }), s.logKeep);
    return files.filter(function (x) { return go.indexOf(x.getName()) >= 0; }).map(function (x) { x.setTrashed(true); return x.getName(); });
  },

  // From the nightly run. A failure is kept for Status and never stops the copies.
  nightly: function () {
    var started = Date.now();
    var out = {};
    try {
      var s = Archive.settings();
      if (Archive.due(s, now_())) out.copy = Archive.copyNow(null);
      if (s.folder) {
        for (var k = 0; k < 5; k++) {
          var m = Archive.moveLog(started);
          if (!m.moved) { out.log = m; break; }
          out.log = m;
        }
        out.trashed = Archive.pruneLogs();
      }
      Settings.set('ARCHIVE_ERROR', '');
    } catch (e) {
      Settings.set('ARCHIVE_ERROR', now_().toISOString().slice(0, 16).replace('T', ' ') + ' ' + String(e && e.message || e).slice(0, 300));
      Debug.write('error', 'archive', String(e && e.message || e));
      out.error = String(e && e.message || e);
    }
    return out;
  }
};
