// How big the Log (and the whole master record) is, and removing the Log's old rows
// (T43, T45). The Log keeps every school year in one tab, so a laptop's or a person's
// history is always one search away; it grows for good. Two things keep that safe:
// every view reads only the Log rows it needs (Store.readLog*), and Management →
// Status shows how full the master record is. An admin can also remove Log rows older
// than N years (default 10). It is never automatic and cannot be undone, so it makes a
// whole-record copy first and does nothing if that copy fails. The yearly and other
// archive copies still hold the old rows: a retention limit also means deleting those.
// The same run drops the Former_People rows that nothing keeps any more (T48): a former
// user's name lives exactly as long as some Log row, device or deleted device names them.
var LogSize = {
  CELL_LIMIT: 20000000,   // Google's limit for one spreadsheet (doubled from 10 million in Sept 2026)
  AMBER: 0.5,
  RED: 0.8,
  DEFAULT_YEARS: 10,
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
      rows: Store.logCount(), cells: cells, limit: LogSize.CELL_LIMIT,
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

  // Rows older than the cutoff (their sheet rows, ascending) and the oldest When in the whole Log.
  older_: function (cutoff) {
    var oldest = '';
    var rows = Store.findLogRows(['when'], function (o) {
      if (o.when && (!oldest || o.when < oldest)) oldest = o.when;
      return !!o.when && o.when < cutoff;
    });
    return { rows: rows, oldest: oldest };
  },

  EMAIL_: /[a-z0-9._%+'\-]+@[a-z0-9\-]+(?:\.[a-z0-9\-]+)+/g,

  // The Former_People rows (sheet rows with their email) that no remaining thing names, once the
  // Log rows `dropRows` are gone: not any other Log row (who, person, or an address inside the
  // text of a field), not a device's owner, not a deleted device's owner or last-known text.
  formerGone_: function (dropRows) {
    var former = Views.formerRows();
    if (!former.length) return [];
    var drop = {}, seen = {};
    dropRows.forEach(function (r) { drop[r] = true; });
    function note(v) { String(v == null ? '' : v).toLowerCase().replace(LogSize.EMAIL_, function (m) { seen[m] = true; return m; }); }
    Store.findLogRows(['tech', 'person', 'old', 'new'], function (o, row) {
      if (!drop[row]) { note(o.tech); note(o.person); note(o.old); note(o['new']); }
      return false;
    });
    Store.read('Devices').concat(Store.read('Deleted_Devices')).forEach(function (r) {
      Object.keys(r).forEach(function (k) { if (k !== '_row') note(r[k]); });
    });
    return former.filter(function (f) { return !seen[String(f.email).toLowerCase()]; });
  },

  // What removing would do, written nowhere.
  preview: function (years) {
    var y = LogSize.years_(years);
    var cutoff = LogSize.cutoff_(y);
    var o = LogSize.older_(cutoff);
    return { years: y, cutoff: cutoff, count: o.rows.length, oldest: o.oldest, total: Store.logCount(),
      former: o.rows.length ? LogSize.formerGone_(o.rows).length : 0 };
  },

  // Copy the whole record first (no copy, no run), then delete the old rows and log it in
  // one write. The rows go run by run: the Log is in order of writing, so it is usually
  // one run, and a row written slightly out of order is still found.
  run: function (tech, years) {
    var y = LogSize.years_(years);
    var cutoff = LogSize.cutoff_(y);
    if (!LogSize.older_(cutoff).rows.length) {
      return { ok: true, removed: 0, years: y, cutoff: cutoff, message: 'No Log rows are older than ' + y + ' years (before ' + cutoff + '). Nothing was changed.' };
    }
    var copy = Archive.batchCopy(tech, 'before', 'Log trim');
    if (copy.error) throw Debug.userError('No copy was made, so no Log rows were removed: ' + copy.error);
    return Store.withLock(function () {
      var rows = LogSize.older_(cutoff).rows; // again, under the lock: the copy took a while
      var tx = Store.tx(tech.email, 'Remove old Log rows');
      var forgotten = LogSize.formerGone_(rows);
      var people = forgotten.length ? ' and ' + forgotten.length + ' former user' + (forgotten.length === 1 ? '' : 's') + ' nothing names any more' : '';
      tx.log({ system: 'Setting', field: 'log trim', old: '', 'new': rows.length + ' rows older than ' + cutoff + people });
      forgotten.forEach(function (f) { tx.del('Former_People', f._row); });
      tx.deleteRanges = Core.rowRuns(rows).map(function (r) { return { tab: 'Log', from: r.from, to: r.to }; });
      Store.commit(tx);
      return {
        ok: true, removed: rows.length, years: y, cutoff: cutoff, copy: copy.name, txId: tx.id, left: Store.logCount(),
        former: forgotten.length,
        message: 'Removed ' + rows.length + ' Log rows older than ' + cutoff + people + '. The copy ' + copy.name + ' still holds them.'
      };
    });
  }
};
