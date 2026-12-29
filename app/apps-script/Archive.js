// Management → Archive (T09, T14 round 37, T42). An archive is an unedited copy of
// the WHOLE master record (every tab, the Log with all its years included), saved
// in a folder next to the Sheet (made if it is not there). Nothing else is called
// an archive: deleted devices are the Deleted_Devices tab, past Logs stay in the
// Log tab.
//
// Four kinds of copy, named so each keeps to its own rule:
//  - Scheduled, from the nightly run, each box ticked in Management → Archive:
//    daily, weekly (a day), monthly (a date). "Inventory YYYY-MM-DD HHMM".
//    The newest N are kept; older ones go to the Drive trash (0 keeps all).
//    Also by Archive now.
//  - Year-end, if "yearly" is ticked: on Aug 1 (up to Aug 14 if a night was missed),
//    the school year that just ended. "Inventory 2025-26". Never trashed.
//  - Around a bulk action (bulk, import), a copy before it and/or
//    after it: "Inventory YYYY-MM-DD HHMM before Bulk: Delete". The newest M kept.
//    A failed copy never stops the batch; the page is told it was not made.
//
// Needs the Drive scope (DriveApp): the folder, the copies and the trash.
var Archive = {
  // The folder sits next to the master record, so inside tech-inventory-data with
  // tech-inventory-imports (the exports folders live outside it: Exports.js, rule 78). Weekly and the yearly Aug 1 copy are ticked from the start (rule 23).
  DEFAULTS: {
    daily: false, weekly: true, monthly: false, yearly: true, day: 'Sun', monthDay: '1', keep: 8,
    before: true, after: true, batchKeep: 10, folder: 'tech-inventory-archives'
  },
  DAYS: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  COPY_RE: /^Inventory \d{4}-\d\d-\d\d \d{4}$/,
  BATCH_RE: /^Inventory \d{4}-\d\d-\d\d \d{4} (before|after) .+$/,
  YEAR_RE: /^Inventory \d{4}-\d\d$/,

  settings: function () {
    var saved = {};
    try { saved = JSON.parse(Settings.get('ARCHIVE') || '{}') || {}; } catch (e) { saved = {}; }
    return Object.assign({}, Archive.DEFAULTS, saved);
  },

  // T14: settings the page sends, refused whole if anything is nonsense.
  // Fields left out keep their current values.
  clean: function (s) {
    var cur = Archive.settings();
    s = Object.assign({}, cur, s || {});
    var day = String(s.day === undefined || s.day === null ? '' : s.day).trim() || 'Sun';
    if (Archive.DAYS.indexOf(day) < 0) throw Debug.userError('The day of the week is Sun to Sat.');
    var monthDay = String(s.monthDay === undefined || s.monthDay === null ? '' : s.monthDay).trim() || '1';
    if (!/^\d+$/.test(monthDay) || Number(monthDay) < 1 || Number(monthDay) > 28) throw Debug.userError('The day of the month is 1 to 28 (every month has those).');
    var whole = function (v, max, what) {
      var t = String(v === undefined || v === null ? '' : v).trim();
      if (!/^\d+$/.test(t) || Number(t) > max) throw Debug.userError(what + ' is a whole number from 0 (keep all) to ' + max + '.');
      return Number(t);
    };
    var out = {
      daily: !!s.daily, weekly: !!s.weekly, monthly: !!s.monthly, yearly: !!s.yearly, day: day, monthDay: String(Number(monthDay)),
      keep: whole(s.keep, 365, 'Copies kept'), before: !!s.before, after: !!s.after, batchKeep: whole(s.batchKeep, 365, 'Bulk copies kept'),
      folder: String(s.folder || '').trim().replace(/[\/\\]/g, ' ').replace(/\s+/g, ' ').slice(0, 80)
    };
    var any = out.daily || out.weekly || out.monthly || out.yearly || out.before || out.after;
    if (any && !out.folder) throw Debug.userError('Give the folder a name first.');
    return out;
  },

  // One plain line per field, for the preview and the Log.
  describe: function (s) {
    var when = [];
    if (s.daily) when.push('every day');
    if (s.weekly) when.push('every week on ' + s.day);
    if (s.monthly) when.push('every month on day ' + s.monthDay);
    if (s.yearly) when.push('every Aug 1 (the school year that ended)');
    return {
      'Copies on a schedule': when.length ? when.join(', ') : 'none',
      'Scheduled copies kept': s.keep ? 'the newest ' + s.keep : 'all',
      'Copy before a bulk action': s.before ? 'yes' : 'no',
      'Copy after a bulk action': s.after ? 'yes' : 'no',
      'Bulk copies kept': s.batchKeep ? 'the newest ' + s.batchKeep : 'all',
      'Folder': s.folder || '(none)'
    };
  },

  changes: function (was, now) {
    var a = Archive.describe(was), b = Archive.describe(now);
    return Object.keys(a).filter(function (k) { return a[k] !== b[k]; }).map(function (k) { return { field: k, old: a[k], 'new': b[k] }; });
  },

  // T14: what saving would change, before it is saved: each changed field, and
  // the copies the new numbers would send to the Drive trash.
  preview: function (s) {
    var was = Archive.settings(), now = Archive.clean(s);
    var out = { changes: Archive.changes(was, now), trashCopies: [], trashBatch: [] };
    var f = now.folder && Archive.folder(now.folder, false);
    if (f) {
      if (now.keep > 0) out.trashCopies = Archive.files(f, Archive.COPY_RE).slice(now.keep).map(function (x) { return x.getName(); });
      if (now.batchKeep > 0) out.trashBatch = Archive.files(f, Archive.BATCH_RE).slice(now.batchKeep).map(function (x) { return x.getName(); });
    }
    return out;
  },

  save: function (tech, s) {
    var was = Archive.settings();
    var now = Archive.clean(s);
    var changes = Archive.changes(was, now);
    if (!changes.length) return Archive.state();
    var tx = Store.tx(tech.email, 'Archive settings');
    changes.forEach(function (c) { tx.log({ system: 'Setting', field: 'archive setting', old: c.field + ': ' + c.old, 'new': c.field + ': ' + c['new'] }); });
    Store.withLock(function () { Store.commit(tx); Settings.set('ARCHIVE', JSON.stringify(now)); }); // Log row first (Views.setExports says why)
    return Archive.state();
  },

  // What Management → Archive shows: the settings, the last copy, the copies there.
  state: function () {
    var s = Archive.settings();
    s.defaults = Archive.DEFAULTS;
    s.last = Settings.get('ARCHIVE_LAST') || '';
    s.error = Settings.get('ARCHIVE_ERROR') || '';
    s.copies = [];
    s.yearCopies = [];
    if (s.folder) {
      var f = Archive.folder(s.folder, false);
      if (f) {
        s.copies = Archive.files(f, Archive.COPY_RE).concat(Archive.files(f, Archive.BATCH_RE))
          .map(function (x) { return x.getName(); }).sort().reverse().slice(0, 30);
        s.yearCopies = Archive.files(f, Archive.YEAR_RE).map(function (x) { return x.getName(); });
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
    return make ? Exports.privately(parent.createFolder(name)) : null;
  },

  // The two folders every copy keeps next to its master record. setupSheet and
  // the test copy's setup make them up front, so the real copy and the test copy
  // have the same layout from day one (each is otherwise made when first used).
  ensureFolders: function () {
    var names = [Archive.settings().folder, Import.FOLDER].map(function (n) {
      return Archive.folder(n, true).getName();
    });
    Import.doneFolder(true); // T54: imported/, inside the imports folder, where a file goes after its import
    Import.ensureSamples(); // T53: the four sample import files, made again if one is missing
    return names;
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

  stamp_: function (t) { return Archive.localDay(t) + ' ' + Archive.pad(t.getHours()) + Archive.pad(t.getMinutes()); },

  // One copy of the whole Sheet into the folder, then one Log line. Returns its name.
  make_: function (name) {
    var s = Archive.settings();
    if (!s.folder) throw Debug.userError('Give the folder a name first.');
    var f = Archive.folder(s.folder, true);
    SpreadsheetApp.flush();
    Exports.privately(DriveApp.getFileById(Settings.get('SHEET_ID')).makeCopy(name, f)); // a copy of the whole record: private whatever the domain's default is (review 2, M3)
    return f;
  },

  logCopy_: function (tech, folder, name, trashed) {
    var tx = Store.tx(tech ? tech.email : 'nightly', 'Archive the master record');
    tx.log({ system: 'Setting', field: 'archive', old: trashed.length ? 'trashed ' + trashed.join(', ').slice(0, 300) : '', 'new': folder + '/' + name });
    Store.withLock(function () { Store.commit(tx); });
  },

  trimOldest_: function (f, re, keep) {
    var trashed = [];
    if (keep > 0) Archive.files(f, re).slice(keep).forEach(function (x) { x.setTrashed(true); trashed.push(x.getName()); });
    return trashed;
  },

  // Archive now (a tech) or on schedule (the nightly run).
  copyNow: function (tech) {
    var s = Archive.settings(), t = now_();
    var name = 'Inventory ' + Archive.stamp_(t);
    var f = Archive.make_(name);
    var trashed = Archive.trimOldest_(f, Archive.COPY_RE, s.keep);
    Settings.set('ARCHIVE_LAST', t.toISOString());
    Archive.logCopy_(tech, s.folder, name, trashed);
    return { ok: true, name: name, folder: s.folder, trashed: trashed };
  },

  // Is a scheduled copy due tonight? A missed day catches up at the next run.
  due: function (s, t) {
    if (!s.folder || !(s.daily || s.weekly || s.monthly)) return false;
    var last = Settings.get('ARCHIVE_LAST');
    if (!last) return true;
    var lastDay = Archive.localDay(new Date(last)), today = Archive.localDay(t);
    if (lastDay >= today) return false;
    var since = Math.round((Date.parse(today) - Date.parse(lastDay)) / 86400000);
    if (s.daily) return true;
    if (s.weekly && (Archive.DAYS[t.getDay()] === s.day || since >= 7)) return true;
    return !!(s.monthly && (t.getDate() === Number(s.monthDay) || since >= 31));
  },

  // The school year a day belongs to: Aug 1 to Jul 31. 2026-03-02 -> 2025.
  yearOf: function (iso) { var y = Number(String(iso).slice(0, 4)); return String(iso).slice(5, 10) >= '08-01' ? y : y - 1; },
  // "Inventory 2025-26" for the school year that began in 2025.
  yearName: function (y) { return 'Inventory ' + y + '-' + String(y + 1).slice(2); },

  // The year-end copy: Aug 1 to Aug 14 (a missed night catches up), once.
  yearDue: function (s, t) {
    if (!s.yearly || !s.folder || t.getMonth() !== 7 || t.getDate() > 14) return false;
    var f = Archive.folder(s.folder, false);
    var name = Archive.yearName(Archive.yearOf(Archive.localDay(t)) - 1);
    return !(f && Archive.files(f, new RegExp('^' + name + '$')).length);
  },

  yearCopy: function (tech) {
    var s = Archive.settings(), t = now_();
    var name = Archive.yearName(Archive.yearOf(Archive.localDay(t)) - 1);
    Archive.make_(name);
    Archive.logCopy_(tech, s.folder, name, []);
    return { ok: true, name: name, folder: s.folder };
  },

  // A bulk action (bulk, import): a copy before it and/or after it, as
  // the settings say. hasWork() says whether the batch would change anything (no
  // copy before a no-op); run() does it. A copy that fails is reported on the
  // result as copies: [{ kind, name | error }] and never stops the batch.
  // only: { before, after } narrows which copies this run may make (one part of a
  // selection run in parts, T44); null means both, as the settings say.
  around: function (tech, label, hasWork, run, only) {
    var s = Archive.settings(), copies = [];
    var wantBefore = !only || only.before, wantAfter = !only || only.after;
    if (s.folder && s.before && wantBefore && hasWork()) copies.push(Archive.batchCopy(tech, 'before', label));
    var res = run();
    if (s.folder && s.after && wantAfter && res && res.ok !== false && res.txId) copies.push(Archive.batchCopy(tech, 'after', label));
    if (copies.length && res && typeof res === 'object') res.copies = copies;
    return res;
  },

  batchCopy: function (tech, kind, label) {
    try {
      var s = Archive.settings();
      var name = 'Inventory ' + Archive.stamp_(now_()) + ' ' + kind + ' ' + String(label).replace(/[\/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
      var f = Archive.make_(name);
      Archive.logCopy_(tech, s.folder, name, Archive.trimOldest_(f, Archive.BATCH_RE, s.batchKeep));
      return { kind: kind, name: name };
    } catch (e) {
      var msg = String(e && e.message || e);
      Debug.write('error', 'archive', 'batch copy (' + kind + '): ' + msg);
      return { kind: kind, error: msg.slice(0, 200) };
    }
  },

  // From the nightly run. A failure is kept for Status and never stops the copies.
  nightly: function () {
    var out = {};
    try {
      var s = Archive.settings(), t = now_();
      if (Archive.due(s, t)) out.copy = Archive.copyNow(null);
      if (Archive.yearDue(s, t)) out.year = Archive.yearCopy(null);
      Settings.set('ARCHIVE_ERROR', '');
    } catch (e) {
      Settings.set('ARCHIVE_ERROR', now_().toISOString().slice(0, 16).replace('T', ' ') + ' ' + String(e && e.message || e).slice(0, 300));
      Debug.write('error', 'archive', String(e && e.message || e));
      out.error = String(e && e.message || e);
    }
    return out;
  }
};
