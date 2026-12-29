// How big the Log (and the whole master record) is, and removing the Log's old rows
// (T43, T45). The Log keeps every school year in one tab, so a laptop's or a person's
// history is always one search away; it grows for good. Two things keep that safe:
// every view reads only the Log rows it needs (Store.readLog*), and Management →
// Status shows how full the master record is. An admin can also remove Log rows older
// than N years (default 6, ADR-0005 rule 16, changed 2026-12-22). It is never automatic and cannot be undone, so it makes a
// whole-record copy first and does nothing if that copy fails. The yearly and other
// archive copies still hold the old rows: a retention limit also means deleting those.
// The same run drops the Former_People rows that nothing keeps any more (T48): a former
// user's name lives exactly as long as some Log row, device or deleted device names them, and their Person_Flags rows go with the name (D4).
var LogSize = {
  CELL_LIMIT: 20000000,   // Google's limit for one spreadsheet (doubled from 10 million in Sept 2026)
  AMBER: 0.5,
  RED: 0.8,
  DEFAULT_YEARS: 6,       // the box's starting number, on the page and when the years are left blank
  MAX_YEARS: 100,

  // Every grid cell of every tab, filled or not: what Google counts against the limit.
  cells: function () {
    return Store.book().getSheets().reduce(function (n, sh) { return n + sh.getMaxRows() * sh.getMaxColumns(); }, 0);
  },

  // Management → Status: the Log's rows and the share of the limit the whole record uses.
  status: function () {
    var cells = LogSize.cells();
    var share = cells / LogSize.CELL_LIMIT;
    return {
      rows: Store.logCount(), summariesFrom: LogIndex.MIN_ROWS === Infinity ? 0 : LogIndex.MIN_ROWS, cells: cells, limit: LogSize.CELL_LIMIT, defaultYears: LogSize.DEFAULT_YEARS,
      pct: Math.round(share * 1000) / 10,
      level: share >= LogSize.RED ? 'red' : share >= LogSize.AMBER ? 'amber' : 'ok'
    };
  },

  // The page's number of years: blank is the default; otherwise a whole number from 1.
  years_: function (v) {
    var t = String(v === undefined || v === null ? '' : v).trim();
    if (!t) return LogSize.DEFAULT_YEARS;
    if (!/^\d+$/.test(t) || Number(t) < 1 || Number(t) > LogSize.MAX_YEARS) {
      throw Debug.userError('Give a whole number of years from 1 to ' + LogSize.MAX_YEARS + '.');
    }
    return Number(t);
  },

  // The day N years back, as an ISO date: an entry is old if its When sorts before it.
  cutoff_: function (years) {
    var iso = now_().toISOString();
    return (Number(iso.slice(0, 4)) - years) + iso.slice(4, 10);
  },

  // Rows older than the cutoff (their sheet rows, ascending), the oldest When in the whole Log, the Log's last sheet row when it was
  // scanned, and the trim mark then (see run).
  older_: function (cutoff) {
    var oldest = '';
    var mark = LogSize.mark_();
    var last = Store.sheet('Log').getLastRow();
    var rows = Store.findLogRows(['when'], function (o) {
      if (o.when && (!oldest || o.when < oldest)) oldest = o.when;
      return !!o.when && o.when < cutoff;
    });
    return { rows: rows, oldest: oldest, last: last, mark: mark };
  },

  // Every trim adds one to this mark, inside the lock. A scan made before the lock is good only while the mark is the same: a trim in
  // between has deleted rows, so the row numbers the scan found would be other rows.
  mark_: function () { return Number(Settings.get('LOG_TRIM_MARK') || 0); },

  EMAIL_: /[a-z0-9._%+'\-]+@[a-z0-9\-]+(?:\.[a-z0-9\-]+)+/g,

  // The addresses (lower case) that the Log rows named in cols hold, anywhere in who, person, or the text of a field: the Log rows
  // `dropRows` leave out. Adds to seen (a map); returns it.
  noteLog_: function (c, dropRows, seen) {
    var drop = {};
    dropRows.forEach(function (r) { drop[r] = true; });
    function note(v) { String(v == null ? '' : v).toLowerCase().replace(LogSize.EMAIL_, function (m) { seen[m] = true; return m; }); }
    for (var i = 0; i < c.rows; i++) {
      if (drop[c.first + i]) continue;
      note(c.cols.tech[i]); note(c.cols.person[i]); note(c.cols.old[i]); note(c.cols['new'][i]);
    }
    return seen;
  },

  // Which addresses the Log names once the rows `dropRows` are gone: { seen, last (the Log's last sheet row read), skipped (nothing
  // was read because no Former_People row needed it) }. Read outside the lock; run adds the rows written since.
  namesKept_: function (dropRows) {
    var last = Store.sheet('Log').getLastRow();
    if (!Views.formerRows().length) return { seen: {}, last: last, skipped: true };
    var c = Store.readLogColumns(['tech', 'person', 'old', 'new'], 2);
    return { seen: LogSize.noteLog_(c, dropRows, {}), last: c.first + c.rows - 1, skipped: false };
  },

  // The Former_People rows (sheet rows with their email) that no remaining thing names, once the Log rows behind `seen` are gone: not any
  // other Log row (who, person, or an address inside the text of a field), not a device's owner, not a deleted device's owner or
  // last-known text.
  formerGone_: function (seen) {
    var former = Views.formerRows();
    if (!former.length) return [];
    var kept = Object.assign({}, seen);
    function note(v) { String(v == null ? '' : v).toLowerCase().replace(LogSize.EMAIL_, function (m) { kept[m] = true; return m; }); }
    Store.read('Devices').concat(Store.read('Deleted_Devices')).forEach(function (r) {
      Object.keys(r).forEach(function (k) { if (k !== '_row') note(r[k]); });
    });
    return former.filter(function (f) { return !kept[String(f.email).toLowerCase()]; });
  },

  // What removing would do, written nowhere.
  preview: function (years) {
    var y = LogSize.years_(years);
    var cutoff = LogSize.cutoff_(y);
    var o = LogSize.older_(cutoff);
    return { years: y, cutoff: cutoff, count: o.rows.length, oldest: o.oldest, total: Store.logCount(),
      former: o.rows.length ? LogSize.formerGone_(LogSize.namesKept_(o.rows).seen).length : 0 };
  },

  // Copy the whole record first (no copy, no run), then delete the old rows and log it in
  // one write. The rows go run by run: the Log is in order of writing, so it is usually
  // one run, and a row written slightly out of order is still found.
  // The scans of the Log's columns run before the lock is taken (H4: the Log may grow 80,000 to 250,000 rows a year, nobody has measured it yet, and every other technician's save waits
  // for the lock). Inside it: the mark says whether another trim ran meanwhile (then the scans are made again, there), the few Log
  // rows written since are read, and the small tabs are read fresh.
  run: function (tech, years) {
    var y = LogSize.years_(years);
    var cutoff = LogSize.cutoff_(y);
    var scan = LogSize.older_(cutoff);
    if (!scan.rows.length) {
      return { ok: true, removed: 0, years: y, cutoff: cutoff, message: 'No Log rows are older than ' + y + ' years (before ' + cutoff + '). Nothing was changed.' };
    }
    var copy = Archive.batchCopy(tech, 'before', 'Log trim');
    if (copy.error) throw Debug.userError('No copy was made, so no Log rows were removed: ' + copy.error);
    var names = LogSize.namesKept_(scan.rows);
    var result = Store.withLock(function () {
      if (LogSize.mark_() !== scan.mark) { // another trim ran meanwhile: its deletes moved every row number
        scan = LogSize.older_(cutoff);
        names = LogSize.namesKept_(scan.rows);
      }
      var rows = scan.rows;
      var seen = names.seen;
      var noteTo = names.skipped ? 2 : names.last + 1;
      if (names.skipped && !Views.formerRows().length) noteTo = 0;
      if (noteTo) { // Log rows written after the scan (or every row, when a Former_People row appeared since): a few, read here
        var c = Store.readLogColumns(['tech', 'person', 'old', 'new'], noteTo);
        seen = LogSize.noteLog_(c, names.skipped ? rows : [], Object.assign({}, seen));
      }
      var tx = Store.tx(tech.email, 'Remove old Log rows');
      var forgotten = LogSize.formerGone_(seen);
      var people = forgotten.length ? ' and ' + forgotten.length + ' former user' + (forgotten.length === 1 ? '' : 's') + ' nothing names any more' : '';
      tx.log({ system: 'Setting', field: 'log trim', old: '', 'new': rows.length + ' rows older than ' + cutoff + people });
      forgotten.forEach(function (f) { tx.del('Former_People', f._row); });
      // A former person's flags go with their name (D4): a flag row names a person nothing else names any more.
      var gone = {};
      forgotten.forEach(function (f) { gone[f.email] = true; });
      Flags.rows().forEach(function (fl) { if (gone[fl.person]) tx.del('Person_Flags', fl._row); });
      tx.deleteRanges = Core.rowRuns(rows).map(function (r) { return { tab: 'Log', from: r.from, to: r.to }; });
      // Every Log row after the first removed one changes its row number, so the Log's two summaries (LogIndex.js) are emptied in the same
      // write: a summary that survived would name rows that are other rows now (and would keep what the removed rows said).
      var clear = LogIndex.clearChanges();
      tx.updates = tx.updates.concat(clear.updates);
      tx.deleteRanges = tx.deleteRanges.concat(clear.deleteRanges);
      Store.commit(tx);
      Settings.set('LOG_TRIM_MARK', String(LogSize.mark_() + 1));
      return {
        ok: true, removed: rows.length, years: y, cutoff: cutoff, copy: copy.name, txId: tx.id, left: Store.logCount(),
        former: forgotten.length,
        message: 'Removed ' + rows.length + ' Log rows older than ' + cutoff + people + '. The copy ' + copy.name + ' still holds them.'
      };
    });
    LogIndex.kick(); // the summaries are built again, outside the lock, a chunk at a time
    return result;
  }
};
