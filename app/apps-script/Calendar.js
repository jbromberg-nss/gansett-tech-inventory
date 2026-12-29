// Calendar: the school calendar (T76, ADR-0005 rule 92). The format is docs/school-calendar-format.md.
//
// A calendar file (made by Claude from a photo or PDF of the district's calendar page) is one school year: the first and last
// day of school and the closures between them. It is loaded on the School calendar page by any technician, at any time of the
// year, and kept in the master record's Calendar tab (one row per file row, stamped with its school year and who loaded it).
// Extra days at the end of the year are `make-up` rows: a make-up weekday counts as a school day, and the summer (the quiet
// window) starts the day after the last school day, make-up days included. The tool guesses no snow days (rule 93 was withdrawn
// on 2026-12-22): a technician adds a make-up row when the schedule allows. A Calendar tab that still holds the old `snow-day` or
// `open` rows loads fine: those kinds are ignored.
//
// Three layers, so the rules run without services:
//   1  parse, check, model, countIn, quietWindow ...: pure functions of text, rows and dates (no clock, no Sheet).
//   2  current, schoolDays, rows ...: the Calendar tab as this execution reads it. Everything that counted weekdays or
//      asked about the quiet window goes through schoolDays and Rollover.summerOf, so a calendar changes them all at once.
//   3  state, preview, save, skipStep, skipped: what the page, the summer checklist and Audit call.
//
// With no calendar loaded (or one that does not cover the dates) the tool behaves as before: weekdays, and the District's
// quiet window (20 June to 1 September by default).

var Calendar = {
  TAB: 'Calendar',
  HEADER: ['date', 'end', 'kind', 'name', 'school'],
  // The kinds a file may hold, and the two it may hold but the tool skips and counts (older files and other AI tools write them).
  KINDS: ['first-day', 'last-day', 'no-school', 'no-students', 'make-up'],
  SKIPPED: ['note', 'early-dismissal'],
  MAKE_UP_WITHIN: 45,      // a make-up row more than this many days after the last day gets a "check the date" warning

  // --- dates, as day numbers (days since 1970-01-01) ------------------------------------------------------

  dayNum_: function (iso) { return Math.floor(Date.parse(iso + 'T00:00:00Z') / 86400000); },
  iso_: function (n) { return new Date(n * 86400000).toISOString().slice(0, 10); },
  isDate_: function (s) { return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Calendar.dayNum_(s)) && Calendar.iso_(Calendar.dayNum_(s)) === s; },
  /** @return {boolean} true for Monday to Friday (day 0, 1 January 1970, was a Thursday) */
  weekday_: function (n) { var w = ((n + 4) % 7 + 7) % 7; return w > 0 && w < 6; },
  /** @return {number} the day number of month-day `md` (such as 06-20) in `year` */
  mdNum_: function (year, md) {
    var p = String(md).split('-');
    return Math.floor(Date.UTC(year, Number(p[0]) - 1, Number(p[1])) / 86400000);
  },
  /** @return {number} the latest `qf` (month-day) on or before the first day `f`: where the summer before it began */
  preStart_: function (f, qf) {
    var y = Number(Calendar.iso_(f).slice(0, 4)), c = Calendar.mdNum_(y, qf);
    return c > f ? Calendar.mdNum_(y - 1, qf) : c;
  },
  /** @return {number} the first `qt` (month-day) after the last day `l`: where the summer after it ends */
  summerEnd_: function (l, qt) {
    var y = Number(Calendar.iso_(l).slice(0, 4)), c = Calendar.mdNum_(y, qt);
    return c <= l ? Calendar.mdNum_(y + 1, qt) : c;
  },
  /** @return {string} '2026-27' for a first day in September 2026 (a first day before July belongs to the year before) */
  schoolYearOf_: function (firstIso) {
    var y = Number(firstIso.slice(0, 4)), m = Number(firstIso.slice(5, 7)), start = m >= 7 ? y : y - 1;
    return start + '-' + String(start + 1).slice(2);
  },

  // --- 1. the file -----------------------------------------------------------------------------------------

  /** One line of CSV as cells (double quotes may hold commas; "" is a quote), each trimmed. */
  splitLine_: function (line) {
    var cells = [], cur = '', quoted = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (quoted) {
        if (ch === '"') { if (line.charAt(i + 1) === '"') { cur += '"'; i++; } else quoted = false; } else cur += ch;
      } else if (ch === '"' && cur.trim() === '') { quoted = true; cur = ''; }
      else if (ch === ',') { cells.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  },

  /**
   * The forgiving reader: finds the header line, ignores any text before it, reads the rows under it and stops at the first
   * blank line, code fence or line that is not a row, so a whole copied AI answer still loads. LF, CRLF, a UTF-8 byte-order mark
   * and a missing last newline are all fine. `note` and `early-dismissal` rows are skipped and counted.
   * @param {string} text
   * @return {{found: boolean, headerLine: number, rows: Object[], skipped: {note: number, 'early-dismissal': number}, errors: string[], warnings: string[], stop: ?{line: number, why: string}, ignored: number}}
   */
  parse: function (text) {
    var out = { found: false, headerLine: 0, rows: [], skipped: { note: 0, 'early-dismissal': 0 }, errors: [], warnings: [], stop: null, ignored: 0 };
    var lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    var head = -1, near = '';
    for (var i = 0; i < lines.length && head < 0; i++) {
      var t = lines[i].replace(/\uFEFF/g, '').trim();
      var cells = Calendar.splitLine_(t);
      if (cells.length === 5 && cells.every(function (c, k) { return c.toLowerCase() === Calendar.HEADER[k]; })) head = i;
      else if (!near && /^date\s*,/i.test(t)) near = t;
    }
    if (head < 0) {
      out.errors.push(near
        ? 'The first line of the file must be exactly date,end,kind,name,school (five columns, in that order). This file starts with “' + near.slice(0, 60) + '”.'
        : 'No header line found. The calendar file starts with the line date,end,kind,name,school: use the whole file, first line included.');
      return out;
    }
    out.found = true;
    out.headerLine = head + 1;
    var rowLike = /^["']?\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}/;
    var at = head + 1;
    for (; at < lines.length; at++) {
      var raw = lines[at].trim(), n = at + 1;
      var why = raw === '' ? 'a blank line' : /^```/.test(raw) ? 'a code fence' : !rowLike.test(raw) ? 'a line that is not a row' : '';
      if (why) { out.stop = { line: n, why: why }; break; }
      var c = Calendar.splitLine_(raw);
      if (c.length < 4 || c.length > 5) {
        out.errors.push('Line ' + n + ': ' + c.length + ' columns instead of 5 (date,end,kind,name,school).' + (c.length > 5 ? ' A comma inside the name? Take it out.' : ''));
        continue;
      }
      var kind = c[2].toLowerCase();
      if (Calendar.SKIPPED.indexOf(kind) >= 0) { out.skipped[kind]++; continue; }
      if (Calendar.KINDS.indexOf(kind) < 0) {
        out.errors.push('Line ' + n + ': the kind “' + c[2] + '” is not one of ' + Calendar.KINDS.join(', ') + '.');
        continue;
      }
      if (c.length === 4) out.warnings.push('Line ' + n + ': no school column, read as every school.');
      out.rows.push({ line: n, date: c[0], end: c[1], kind: kind, name: c[3], school: String(c[4] || '').toUpperCase() });
    }
    if (out.stop) {
      for (var k = out.stop.line - 1; k < lines.length; k++) if (lines[k].trim()) out.ignored++;
      if (!out.ignored) out.stop = null; // only the file's last newline: nothing was left out
    }
    return out;
  },

  /**
   * Checks the rows of a parsed file (ADR-0005 rule 92, docs/school-calendar-format.md): errors stop a Save, warnings do not.
   * @param {Object} p the result of parse
   * @param {{schools: ?string[]}=} opts schools: the codes the tool knows; null skips that check
   * @return {Object} { ok, errors, warnings, rows (kept, with schoolYear), skipped, stop, ignored, schoolYear, first, last, days (first to last day, as the calendar prints it),
   *   makeUpDays (school days after the last day, from make-up rows), lastSchoolDay (the last of them, or the last day), perSchool, months, breaks, makeUp }
   */
  check: function (p, opts) {
    var codes = ((opts && opts.schools) || []).map(function (c) { return String(c).toUpperCase(); });
    var errors = p.errors.slice(), warnings = p.warnings.slice(), rows = [], prev = '', unsorted = 0;
    p.rows.forEach(function (r) {
      var bad = false, at = 'Line ' + r.line + ': ';
      if (!Calendar.isDate_(r.date)) { errors.push(at + '“' + r.date + '” is not a date written YYYY-MM-DD.'); bad = true; }
      if (r.end && !Calendar.isDate_(r.end)) { errors.push(at + 'the end “' + r.end + '” is not a date written YYYY-MM-DD.'); bad = true; }
      else if (r.end && !bad && r.end < r.date) { errors.push(at + 'the end (' + r.end + ') is before the date (' + r.date + ').'); bad = true; }
      if (r.school && codes.length && codes.indexOf(r.school) < 0) { errors.push(at + 'the school “' + r.school + '” is not one of ' + codes.join(', ') + '.'); bad = true; }
      if (!bad) {
        if (prev && r.date < prev && ++unsorted <= 3) errors.push(at + r.date + ' comes before the row above it: rows must be oldest first.');
        prev = r.date;
        rows.push({ line: r.line, date: r.date, end: r.end, kind: r.kind, name: r.name, school: r.school });
      }
    });
    if (unsorted > 3) errors.push((unsorted - 3) + ' more rows are out of date order.');
    if (p.found && !p.rows.length && !p.errors.length) errors.push('The file has no rows under its header line.');

    var of = function (kind, school) { return rows.filter(function (r) { return r.kind === kind && r.school === (school || ''); }); };
    var firsts = of('first-day'), lasts = of('last-day');
    var one = function (list, kind) {
      if (list.length === 1) return list[0].date;
      if (p.found) errors.push(list.length ? 'The file has ' + list.length + ' ' + kind + ' rows with no school: a file is one school year with one ' + kind + ' row (a school’s own row has its code in the school column).'
        : 'The file has no ' + kind + ' row with the school column blank.');
      return '';
    };
    var first = one(firsts, 'first-day'), last = one(lasts, 'last-day');
    var seen = {};
    rows.forEach(function (r) {
      if (r.school && (r.kind === 'first-day' || r.kind === 'last-day')) {
        var key = r.kind + ' ' + r.school;
        if (seen[key]) errors.push('Line ' + r.line + ': a second ' + r.kind + ' row for ' + r.school + '.');
        seen[key] = true;
      }
    });
    if (first && last) {
      var f = Calendar.dayNum_(first), l = Calendar.dayNum_(last);
      var limit = Math.floor(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 1 + 13, Number(first.slice(8, 10))) / 86400000);
      if (f >= l) errors.push('The first day (' + first + ') is not before the last day (' + last + ').');
      else if (l >= limit) errors.push('The first day (' + first + ') and the last day (' + last + ') are 13 months or more apart: a file holds one school year.');
    }

    var out = { ok: false, errors: errors, warnings: warnings, rows: [], skipped: p.skipped, stop: p.stop, ignored: p.ignored, schoolYear: '', first: first, last: last,
      days: 0, makeUpDays: 0, lastSchoolDay: '', perSchool: {}, months: [], breaks: [], makeUp: [] };
    if (first && last && Calendar.dayNum_(first) < Calendar.dayNum_(last)) {
      var sy = Calendar.schoolYearOf_(first);
      out.schoolYear = sy;
      out.rows = rows.map(function (r) { return { line: r.line, date: r.date, end: r.end, kind: r.kind, name: r.name, school: r.school, schoolYear: sy }; });
      var m = Calendar.model(out.rows, {});
      var s = Calendar.summarize_(m, sy);
      out.days = s.days; out.makeUpDays = s.makeUpDays; out.lastSchoolDay = s.end; out.perSchool = s.perSchool; out.months = s.months;
      var fN = Calendar.dayNum_(first), lN = Calendar.dayNum_(last);
      rows.forEach(function (r) {
        var a = Calendar.dayNum_(r.date), b = r.end ? Calendar.dayNum_(r.end) : a, at = 'Line ' + r.line + ': ';
        var inside = b >= fN && a <= lN, weekdays = 0, any = false;
        for (var d = a; d <= b; d++) { any = true; if (Calendar.weekday_(d)) weekdays++; }
        if (r.kind === 'no-school' || r.kind === 'no-students') {
          var lost = 0;
          for (var d2 = Math.max(a, fN); d2 <= Math.min(b, lN); d2++) if (Calendar.weekday_(d2)) lost++;
          if (any && !weekdays) warnings.push(at + '“' + r.name + '” falls only on a weekend, so it takes no school day away.');
          else if (!inside) warnings.push(at + '“' + r.name + '” is outside the first day to the last day, so it is ignored.');
          if (inside) out.breaks.push({ date: r.date, end: r.end, kind: r.kind, name: r.name, school: r.school, days: lost });
        } else if (r.kind === 'make-up') {
          out.makeUp.push({ date: r.date, end: r.end, name: r.name, school: r.school, days: weekdays });
          if (any && !weekdays) warnings.push(at + 'the make-up day' + (b > a ? 's' : '') + ' (' + r.date + (r.end ? ' to ' + r.end : '') + ') fall' + (b > a ? '' : 's') + ' only on a weekend, so ' + (b > a ? 'they add' : 'it adds') + ' no school day.');
          else if (a <= lN) warnings.push(at + 'the make-up day' + (b > a ? 's' : '') + ' ' + r.date + (r.end ? ' to ' + r.end : '') + ' ' + (b > a ? 'are' : 'is') + ' not after the last day, so ' + (b > a ? 'they count' : 'it counts') + ' as ' + (b > a ? 'school days' : 'a school day') + '.');
          else if (a - lN > Calendar.MAKE_UP_WITHIN) warnings.push(at + 'the make-up day' + (b > a ? 's' : '') + ' ' + r.date + (r.end ? ' to ' + r.end : '') + ' ' + (b > a ? 'are' : 'is') + ' more than ' + Calendar.MAKE_UP_WITHIN + ' days after the last day: check the date. ' + (b > a ? 'They count' : 'It counts') + ' as ' + (b > a ? 'school days' : 'a school day') + ' and the summer starts after ' + (b > a ? 'the last of them' : 'it') + '.');
        } else if (!Calendar.weekday_(a)) {
          warnings.push(at + 'the ' + r.kind + ' (' + r.date + ') is on a weekend.');
        }
        if ((r.kind === 'no-school' || r.kind === 'no-students') && !r.school) {
          if ((a <= fN && b >= fN) || (a <= lN && b >= lN)) warnings.push(at + '“' + r.name + '” covers the ' + (a <= fN && b >= fN ? 'first' : 'last') + ' day.');
        }
      });
      var overlaps = 0;
      for (var i = 0; i < rows.length && overlaps < 5; i++) {
        for (var j = i + 1; j < rows.length && overlaps < 5; j++) {
          var A = rows[i], B = rows[j];
          if (A.school !== B.school) continue;
          var a1 = Calendar.dayNum_(A.date), a2 = A.end ? Calendar.dayNum_(A.end) : a1, b1 = Calendar.dayNum_(B.date), b2 = B.end ? Calendar.dayNum_(B.end) : b1;
          if (a1 <= b2 && b1 <= a2) { overlaps++; warnings.push('Lines ' + A.line + ' and ' + B.line + ' both cover ' + Calendar.iso_(Math.max(a1, b1)) + ' (“' + A.name + '” and “' + B.name + '”).'); }
        }
      }
      if (out.days < 150) warnings.push('Only ' + out.days + ' school days: most years have about 180. Check the closures against the printed total.');
      else if (out.days > 190) warnings.push(out.days + ' school days: most years have about 180. Check the first and last day.');
    }
    out.ok = errors.length === 0 && !!out.schoolYear;
    return out;
  },

  /** @return {Object} parse and check in one: what the page previews */
  read: function (text, opts) { return Calendar.check(Calendar.parse(text), opts); },

  // --- 2. the model: rows to school days -------------------------------------------------------------------

  /**
   * The rows of a calendar (the file's rows or the Calendar tab's) ready for counting.
   * @param {{date: string, end: string, kind: string, school: string, schoolYear: string}[]} rows
   * @param {{quietFrom: ?string, quietTo: ?string}} opts the District's quiet window (month-days): the summer outside a loaded year
   * @return {Object} model
   */
  model: function (rows, opts) {
    var m = { opts: opts || {}, years: [], closed: {}, schools: {}, iv: {} };
    var by = {};
    var add = function (set, sc, a, b) { var s = set[sc] = set[sc] || {}; for (var d = a; d <= b; d++) s[d] = true; };
    rows.forEach(function (r) {
      if (!Calendar.isDate_(r.date)) return;
      var sc = r.school || '', a = Calendar.dayNum_(r.date), b = r.end && Calendar.isDate_(r.end) ? Calendar.dayNum_(r.end) : a;
      if (sc) m.schools[sc] = true;
      var y = by[r.schoolYear] = by[r.schoolYear] || { schoolYear: r.schoolYear, first: {}, last: {}, makeUp: {} };
      if (r.kind === 'first-day') y.first[sc] = a;
      else if (r.kind === 'last-day') y.last[sc] = a;
      else if (r.kind === 'no-school' || r.kind === 'no-students') add(m.closed, sc, a, b);
      else if (r.kind === 'make-up') add(y.makeUp, sc, a, b);
      // Any other kind (an old `snow-day` or `open` row a Calendar tab may still hold, rule 93 withdrawn) is ignored.
    });
    m.years = Object.keys(by).map(function (k) { return by[k]; }).filter(function (y) { return y.first[''] != null && y.last[''] != null && y.first[''] < y.last['']; })
      .sort(function (a, b) { return a.first[''] - b.first['']; });
    return m;
  },

  eff_: function (y, which, school) { var v = y[which]; return school && v[school] != null ? v[school] : v['']; },

  /** @return {boolean} whether a make-up row of year `y` covers day number n for this school (a row with no school covers every school) */
  madeUp_: function (y, school, n) { return !!((y.makeUp[''] && y.makeUp[''][n]) || (school && y.makeUp[school] && y.makeUp[school][n])); },

  /**
   * The last school day of a year for a school: its last day, or a later weekday that a make-up row covers (extra days at the end
   * of the year, rule 92). The summer starts the day after it.
   * @return {number} a day number
   */
  endOf_: function (y, school) {
    var end = Calendar.eff_(y, 'last', school);
    ['', school || ''].forEach(function (sc) {
      Object.keys(y.makeUp[sc] || {}).forEach(function (k) { var d = Number(k); if (d > end && Calendar.weekday_(d)) end = d; });
    });
    return end;
  },

  /** @return {boolean} whether day number n is a school day for this school ('' is the district) */
  isSchoolDay_: function (m, school, n) {
    school = school || '';
    if (!Calendar.weekday_(n)) return false;
    var inYear = false;
    for (var i = 0; i < m.years.length && !inYear; i++) {
      var y = m.years[i];
      if (Calendar.madeUp_(y, school, n)) return true; // a make-up day is a school day, even on a closure's days
      var f = Calendar.eff_(y, 'first', school), l = Calendar.eff_(y, 'last', school);
      inYear = n >= f && n <= l;
    }
    if (!inYear) return false;
    return !((m.closed[''] && m.closed[''][n]) || (school && m.closed[school] && m.closed[school][n]));
  },

  /** The stretches the calendar speaks for, for one school: each loaded year with the summer before and after it (days outside them count as weekdays). */
  intervals_: function (m, school) {
    school = school || '';
    if (m.iv[school]) return m.iv[school];
    var qf = m.opts.quietFrom || '06-20', qt = m.opts.quietTo || '09-01';
    return (m.iv[school] = m.years.map(function (y) {
      var f = Calendar.eff_(y, 'first', school), l = Calendar.endOf_(y, school);
      return { from: Calendar.preStart_(f, qf), to: Calendar.summerEnd_(l, qt) };
    }));
  },

  /** @return {boolean} whether day number n falls in the quiet window qf to qt (month-days 'MM-DD', the end day not included; a window may wrap the year) */
  inWindow_: function (n, qf, qt) {
    var md = Calendar.iso_(n).slice(5, 10);
    return qf <= qt ? md >= qf && md < qt : md >= qf || md < qt;
  },

  /**
   * School days after `from` up to and including `to` (like the weekday count it replaces). A day the calendar speaks for counts
   * when it is a school day; a day it does not cover counts when it is a weekday.
   * @param {?Object} m a model, or null for weekdays only
   * @return {{n: number, fallback: number}} fallback: how many of the counted days were weekdays counted without the calendar
   */
  countIn: function (m, from, to, school) {
    var a = Calendar.dayNum_(from), b = Calendar.dayNum_(to), n = 0, fallback = 0;
    if (isNaN(a) || isNaN(b)) return { n: 0, fallback: 0 };
    var iv = m ? Calendar.intervals_(m, school) : [];
    // Days no calendar speaks for count as weekdays, except the District's quiet window (20 June to 1 September by default): the summer is not
    // a stretch of school days even when no calendar is loaded (decision D11), so a device last used in June is not "58 weekdays" idle in September.
    var qv = m ? m.opts : District.get().values, qf = (qv && qv.quietFrom) || '06-20', qt = (qv && qv.quietTo) || '09-01';
    for (var d = a + 1; d <= b; d++) {
      var covered = false;
      for (var i = 0; i < iv.length && !covered; i++) covered = d >= iv[i].from && d < iv[i].to;
      if (covered) { if (Calendar.isSchoolDay_(m, school, d)) n++; }
      else if (Calendar.weekday_(d) && !Calendar.inWindow_(d, qf, qt)) { n++; fallback++; }
    }
    return { n: n, fallback: fallback };
  },

  /**
   * What one school year's rows add up to: first and last day, school days from the first to the last day (what the calendar prints),
   * the extra school days after the last day that make-up rows add, the last school day, school days per school that differs, per month.
   */
  summarize_: function (m, schoolYear) {
    var y = m.years.filter(function (x) { return x.schoolYear === schoolYear; })[0];
    if (!y) return { first: '', last: '', days: 0, makeUpDays: 0, end: '', perSchool: {}, months: [] };
    var f = y.first[''], l = y.last[''], end = Calendar.endOf_(y, ''), days = 0, extra = 0, months = {}, per = {};
    for (var d = f; d <= l; d++) {
      if (Calendar.isSchoolDay_(m, '', d)) { days++; var k = Calendar.iso_(d).slice(0, 7); months[k] = (months[k] || 0) + 1; }
    }
    for (var x = l + 1; x <= end; x++) if (Calendar.isSchoolDay_(m, '', x)) extra++;
    Object.keys(m.schools).sort().forEach(function (sc) {
      var n = 0, a = Calendar.eff_(y, 'first', sc), b = Calendar.eff_(y, 'last', sc);
      for (var e = a; e <= b; e++) if (Calendar.isSchoolDay_(m, sc, e)) n++;
      if (n !== days) per[sc] = n;
    });
    return { first: Calendar.iso_(f), last: Calendar.iso_(l), days: days, makeUpDays: extra, end: Calendar.iso_(end), perSchool: per,
      months: Object.keys(months).sort().map(function (k) { return { month: k, days: months[k] }; }) };
  },

  // --- the quiet window and the summer (rule 92: the calendar replaces 20 June to 1 September) ------------

  /**
   * Every summer the calendar knows: from the day after a year's last school day (a make-up day after the last day moves it later) to
   * the day before the next year's first day (the District's end date when no next year is loaded), and the summer before the first loaded year.
   * @return {{from: string, to: string}[]} oldest first; `to` is the first day of school (not quiet)
   */
  summers: function (m, values) {
    var qf = (values && values.quietFrom) || '06-20', qt = (values && values.quietTo) || '09-01', out = [];
    m.years.forEach(function (y, i) {
      var f = y.first[''], l = Calendar.endOf_(y, ''), next = m.years[i + 1], prev = m.years[i - 1];
      var to = next && next.first[''] - l <= 200 ? next.first[''] : Calendar.summerEnd_(l, qt);
      out.push({ from: Calendar.iso_(l + 1), to: Calendar.iso_(to) });
      if (!prev || f - Calendar.endOf_(prev, '') > 200) out.push({ from: Calendar.iso_(Calendar.preStart_(f, qf)), to: Calendar.iso_(f) });
    });
    return out.sort(function (a, b) { return a.from < b.from ? -1 : 1; });
  },

  /** @return {?{from: string, to: string}} the latest summer the calendar knows that has begun by `today`, or null */
  summerAt: function (m, today, values) {
    var list = Calendar.summers(m, values).filter(function (s) { return s.from <= today; });
    return list.length ? list[list.length - 1] : null;
  },

  /** @return {boolean} whether a loaded school year is still running on `today`: from its first day to its last school day, make-up days included */
  running: function (m, today) {
    var n = Calendar.dayNum_(today);
    return m.years.some(function (y) { return n >= y.first[''] && n <= Calendar.endOf_(y, ''); });
  },

  // --- 3. the Calendar tab as this execution reads it -----------------------------------------------------

  cache_: null,

  /** @return {Object[]} the Calendar tab's rows ([] when the tab is missing: a copy not set up yet) */
  rows: function () {
    try { return Store.read(Calendar.TAB); } catch (e) { Debug.write('warn', 'Calendar.rows', 'the Calendar tab could not be read: ' + (e && e.name)); return []; }
  },

  /** @return {?Object} the model of the saved calendar, or null when none is loaded (then weekdays and the District's window rule) */
  current: function () {
    var values;
    try { values = Store.values_(Calendar.TAB); } catch (e) { return null; }
    var dv = District.get().values, key = (dv.quietFrom || '') + '|' + (dv.quietTo || '');
    var c = Calendar.cache_;
    if (c && c.values === values && c.key === key) return c.model;
    var model = values.length > 1 ? Calendar.model(Store.read(Calendar.TAB), { quietFrom: dv.quietFrom, quietTo: dv.quietTo }) : null;
    if (model && !model.years.length) model = null;
    Calendar.cache_ = { values: values, key: key, model: model };
    return model;
  },

  /** @return {number} School days after `from` up to and including `to` for a school ('' or none: the district), weekdays where no calendar covers. The one function Audit's "weekdays" go through (rule 92). */
  schoolDays: function (from, to, school) { return Calendar.countIn(Calendar.current(), from, to, school).n; },

  /** @return {{n: number, word: string}} the same count with the word that says what was counted ('school days' when the calendar covers all of it, else 'weekdays') */
  span: function (from, to, school) {
    var c = Calendar.countIn(Calendar.current(), from, to, school);
    return { n: c.n, word: Calendar.current() && !c.fallback ? 'school days' : 'weekdays' };
  },

  schoolCodes_: function () { return Schools.list().map(function (s) { return s.code; }); },

  // --- what the page and the nightly copy call ----------------------------------------------------------

  /** What is stored for one school year as a one-line sentence for the Log. */
  describe_: function (sy, s, breaks) {
    return sy + ': ' + s.days + ' school days, ' + breaks + ' break' + (breaks === 1 ? '' : 's') + ', ' + s.first + ' to ' + s.last +
      (s.makeUpDays ? ', plus ' + s.makeUpDays + ' make-up day' + (s.makeUpDays === 1 ? '' : 's') + ' after the last day' : '');
  },

  /** @return {Object[]} the file's rows of one school year as stored (not an old `snow-day` or `open` row a tab may still hold) */
  fileRows_: function (rows, sy) { return rows.filter(function (r) { return r.schoolYear === sy && Calendar.KINDS.indexOf(r.kind) >= 0; }); },

  /** @return {number} how many of a school year's file rows are breaks inside its first to last day (a closure printed outside it is ignored) */
  breaksIn_: function (rows) {
    var f = rows.filter(function (r) { return r.kind === 'first-day' && !r.school; })[0], l = rows.filter(function (r) { return r.kind === 'last-day' && !r.school; })[0];
    if (!f || !l) return 0;
    return rows.filter(function (r) { return (r.kind === 'no-school' || r.kind === 'no-students') && (r.end || r.date) >= f.date && r.date <= l.date; }).length;
  },

  rowKey_: function (r) { return [r.date, r.end || '', r.kind, r.school || ''].join('|'); },
  rowText_: function (r) { return r.date + (r.end ? ' to ' + r.end : '') + ': ' + (r.name || r.kind) + (r.school ? ' (' + r.school + ' only)' : '') + ' [' + r.kind + ']'; },

  /** What loading `read` would change against the saved rows of the same school year. */
  diff_: function (saved, read) {
    var sy = read.schoolYear, had = Calendar.fileRows_(saved, sy);
    var out = { had: had.length > 0, added: [], removed: [], renamed: 0, days: null, first: null, last: null };
    if (!had.length) return out;
    var old = {}, now = {};
    had.forEach(function (r) { old[Calendar.rowKey_(r)] = r; });
    read.rows.forEach(function (r) { now[Calendar.rowKey_(r)] = r; });
    read.rows.forEach(function (r) { var k = Calendar.rowKey_(r); if (!old[k]) out.added.push(Calendar.rowText_(r)); else if (old[k].name !== r.name) out.renamed++; });
    had.forEach(function (r) { if (!now[Calendar.rowKey_(r)]) out.removed.push(Calendar.rowText_(r)); });
    var before = Calendar.summarize_(Calendar.model(had, {}), sy);
    out.days = { was: before.days, now: read.days };
    out.first = { was: before.first, now: read.first };
    out.last = { was: before.last, now: read.last };
    return out;
  },

  /** Management → the School calendar page: what a file would do (reads it, writes nothing). */
  preview: function (text) {
    var r = Calendar.read(text, { schools: Calendar.schoolCodes_() });
    var out = { ok: r.ok, errors: r.errors, warnings: r.warnings, schoolYear: r.schoolYear, first: r.first, last: r.last, days: r.days, makeUpDays: r.makeUpDays, lastSchoolDay: r.lastSchoolDay, perSchool: r.perSchool,
      months: r.months, breaks: r.breaks, makeUp: r.makeUp, skipped: { note: r.skipped.note, earlyDismissal: r.skipped['early-dismissal'], total: r.skipped.note + r.skipped['early-dismissal'] },
      stop: r.stop, ignored: r.ignored, rows: r.rows.length, changes: null, same: false };
    if (r.schoolYear && r.rows.length) {
      var saved = Calendar.rows();
      out.changes = Calendar.diff_(saved, r);
      out.same = out.changes.had && !out.changes.added.length && !out.changes.removed.length && !out.changes.renamed;
    }
    return out;
  },

  /**
   * Saves a file: replaces that school year's rows (one Log line: who, which year, how many school days and breaks). Rows of other
   * school years are not touched; an old `snow-day` or `open` row of this year goes with the rest.
   * @param {{email: string}} tech any technician
   * @param {string} text the file
   * @return {{ok: boolean, message: string, state: Object}}
   */
  save: function (tech, text) {
    var r = Calendar.read(text, { schools: Calendar.schoolCodes_() });
    // What the file itself said (the quoted start of its first line, a kind cell) is the file's own text: as its shape here when it holds letters (a date or a number stays), because a thrown error is written to the execution log (review 2, m7).
    if (!r.ok) throw Debug.userError('The calendar was not saved. ' + r.errors.slice(0, 3).join(' ').replace(/\u201c([^\u201d]*)\u201d/g, function (m, said) { return /[A-Za-z]/.test(said) ? '\u201c' + Core.shape(said) + '\u201d' : m; }) + (r.errors.length > 3 ? ' (and ' + (r.errors.length - 3) + ' more)' : ''));
    var message = '';
    Store.withLock(function () {
      var cur = Calendar.rows(), had = Calendar.fileRows_(cur, r.schoolYear);
      var diff = Calendar.diff_(cur, r);
      if (diff.had && !diff.added.length && !diff.removed.length && !diff.renamed) { message = 'That is the calendar already saved for ' + r.schoolYear + '. Nothing changed.'; return; }
      var tx = Store.tx(tech.email, 'School calendar');
      cur.forEach(function (x) { if (x.schoolYear === r.schoolYear) tx.del(Calendar.TAB, x._row); });
      r.rows.forEach(function (x) {
        tx.append(Calendar.TAB, { date: x.date, end: x.end, kind: x.kind, name: x.name, school: x.school, schoolYear: r.schoolYear, loadedBy: tech.email, loadedAt: tx.when });
      });
      var before = had.length ? Calendar.summarize_(Calendar.model(had, {}), r.schoolYear) : null;
      tx.log({ system: 'Setting', field: 'school calendar',
        old: before ? Calendar.describe_(r.schoolYear, before, Calendar.breaksIn_(had)) : '',
        'new': Calendar.describe_(r.schoolYear, { days: r.days, makeUpDays: r.makeUpDays, first: r.first, last: r.last }, r.breaks.length) });
      Store.commit(tx);
      message = (diff.had ? 'Updated' : 'Saved') + ' the ' + r.schoolYear + ' calendar: ' + r.days + ' school days, ' + r.breaks.length + ' break' + (r.breaks.length === 1 ? '' : 's') +
        (r.makeUpDays ? ', and ' + r.makeUpDays + ' make-up day' + (r.makeUpDays === 1 ? '' : 's') + ' after the last day' : '') + '.';
    });
    return { ok: true, message: message, state: Calendar.state() };
  },

  // --- the summer checklist's step 0 -------------------------------------------------------------------

  STEP_ID: 'calendar',
  STEP_TITLE: 'School calendar for next year',

  /**
   * Step 0 of the summer checklist: true when a calendar covers the school year this summer prepares for; any technician may
   * load one (the School calendar page) or skip the step for the year.
   * @param {{schoolYear: string, label: string}} sm the summer (Rollover.summerOf)
   */
  step: function (sm) {
    var rows = Calendar.rows(), m = Calendar.model(rows, {});
    var covered = m.years.some(function (y) { return y.schoolYear === sm.schoolYear; });
    var s = covered ? Calendar.summarize_(m, sm.schoolYear) : null;
    var saved = Store.read('Summer_Steps').filter(function (x) { return x.schoolYear === sm.schoolYear && x.step === Calendar.STEP_ID; })[0];
    var choice = saved && saved.state ? { state: saved.state, tech: saved.tech, when: saved.when } : null;
    var names = {};
    if (choice) names[choice.tech] = Views.displayName(Views.finder(Views.byKey(Store.read('People'), 'email'))(choice.tech)) || choice.tech;
    return { id: Calendar.STEP_ID, title: Calendar.STEP_TITLE, schoolYear: sm.schoolYear, ok: covered, summary: s, choice: choice, names: names,
      expects: [covered ? 'A calendar for ' + sm.schoolYear + ' is loaded: ' + s.days + ' school days, ' + s.first + ' to ' + s.last + (s.makeUpDays ? ', plus ' + s.makeUpDays + ' make-up day' + (s.makeUpDays === 1 ? '' : 's') + ' after the last day' : '') + '.'
        : 'No calendar for ' + sm.schoolYear + ' is loaded yet. Load next year’s school calendar (the School calendar page, open to every technician) so the quiet window and the school-day counts follow it, or skip this step: the Audit then keeps using weekdays and the District’s quiet window dates, and lists one finding about the skipped step until a calendar is loaded.'] };
  },

  /**
   * Any technician's choice for step 0: 'skip' (skip this year) or '' (clear it). One Log line.
   * @param {{email: string}} tech @param {string} choice
   */
  skipStep: function (tech, choice) {
    choice = String(choice || '');
    if (choice && choice !== 'skip') throw Debug.userError('The calendar step can be loaded or skipped: pick Skip this year.');
    var sm = Rollover.summerOf(today_(), District.get().values);
    Store.withLock(function () {
      var row = Store.read('Summer_Steps').filter(function (r) { return r.schoolYear === sm.schoolYear && r.step === Calendar.STEP_ID; })[0];
      var was = row ? row.state : '';
      if (was === choice) return;
      // Its own action name: any technician may make this choice (rule 92), so any technician may undo their own (rule 89); the other
      // summer checklist choices are an admin's ('Summer checklist', Actions.BIG_RUNS_).
      var tx = Store.tx(tech.email, 'School calendar step');
      var rec = { schoolYear: sm.schoolYear, step: Calendar.STEP_ID, state: choice, tech: tech.email, when: tx.when };
      if (!choice) tx.del('Summer_Steps', row._row);
      else if (row) tx.update('Summer_Steps', row._row, rec);
      else tx.append('Summer_Steps', rec);
      var word = function (s) { return Calendar.STEP_TITLE + ' (' + sm.schoolYear + '): ' + (s ? 'Skip this year' : 'not chosen'); };
      tx.log({ system: 'Setting', field: 'summer step', old: word(was), 'new': word(choice) });
      Store.commit(tx);
    });
    return { ok: true, message: choice ? 'Skipped for ' + sm.schoolYear + '. Load a calendar any time.' : 'Cleared: the step is not chosen again.', state: Calendar.state() };
  },

  // --- Undo (rules 89, 92) -------------------------------------------------------------------------------

  STEP_ACTION: 'School calendar step',
  LOAD_ACTION: 'School calendar',
  NO_UNDO: 'A calendar load has no Undo: load the earlier file again.',

  /** @return {boolean} whether a Log action is the school calendar step's choice (any technician's, so any technician may undo their own) */
  isStepAction: function (action) { return String(action || '').replace(/^Undo /, '') === Calendar.STEP_ACTION; },
  /** @return {boolean} whether a Log action is a calendar load */
  isLoadAction: function (action) { return String(action || '').replace(/^Undo /, '') === Calendar.LOAD_ACTION; },

  /** What undoing a step 0 choice would do: the school year and state it set, the state it replaced, and whether the choice still stands. */
  stepPlan_: function (txRows) {
    var first = txRows[0], year = /\((\d{4}-\d{2})\)/.exec(String(first['new'] || first.old || ''));
    var sy = year ? year[1] : '', skip = function (t) { return /Skip this year/.test(String(t || '')) ? 'skip' : ''; };
    var set = skip(first['new']), was = skip(first.old);
    var row = Store.read('Summer_Steps').filter(function (r) { return r.schoolYear === sy && r.step === Calendar.STEP_ID; })[0];
    var cur = row && row.state === 'skip' ? 'skip' : '';
    var label = Calendar.STEP_TITLE + ' (' + sy + ')';
    if (!sy) return { sy: sy, was: was, row: row, back: null, skipped: 'This choice cannot be read back from the Log.' };
    if (cur !== set) return { sy: sy, was: was, row: row, back: null, skipped: label + ' stays as it is: the choice has changed since.' };
    return { sy: sy, was: was, row: row, back: { text: label + ': ' + (was ? 'Skip this year' : 'not chosen') + ' again' } };
  },

  /** @return {?Object} Actions.undoPreview's answer for a calendar transaction (null for any other); a load has no Undo */
  undoPreview: function (txRows) {
    var first = txRows[0];
    if (!first) return null;
    var base = { txId: first.txId, action: first.action, when: first.when, tech: first.tech, devices: [], knockOns: [], names: {}, refused: [], gadminOnly: false, writesOn: Actions.writesOn() };
    if (Calendar.isLoadAction(first.action)) return Object.assign(base, { blocked: Calendar.NO_UNDO });
    if (!Calendar.isStepAction(first.action)) return null;
    var plan = Calendar.stepPlan_(txRows);
    return Object.assign(base, { blocked: '', records: plan.back ? [{ text: plan.back.text }] : [], skippedRecords: plan.skipped ? [{ text: plan.skipped }] : [] });
  },

  /** @return {?Object} the Undo of a calendar transaction (null for any other): the step choice goes back, a load has no Undo */
  undo: function (tech, txRows) {
    var first = txRows[0];
    if (!first) return null;
    if (Calendar.isLoadAction(first.action)) return { ok: false, message: Calendar.NO_UNDO };
    if (!Calendar.isStepAction(first.action)) return null;
    return Store.withLock(function () {
      var plan = Calendar.stepPlan_(txRows);
      if (!plan.back) return { ok: false, message: 'Nothing to undo: ' + plan.skipped };
      var tx = Store.tx(tech.email, 'Undo ' + String(first.action).replace(/^Undo /, ''));
      var rec = { schoolYear: plan.sy, step: Calendar.STEP_ID, state: plan.was, tech: tech.email, when: tx.when };
      if (!plan.was) tx.del('Summer_Steps', plan.row._row); else tx.update('Summer_Steps', plan.row._row, Object.assign({}, plan.row, rec));
      var word = function (st) { return Calendar.STEP_TITLE + ' (' + plan.sy + '): ' + (st ? 'Skip this year' : 'not chosen'); };
      tx.log({ system: 'Setting', field: 'summer step', old: word('skip'), 'new': word(plan.was) });
      Store.commit(tx);
      return { ok: true, txId: tx.id, devices: [], message: 'Undone.' };
    });
  },

  // --- the page -----------------------------------------------------------------------------------------

  /**
   * @param {string=} year a loaded school year to show (default: the one that holds today, else the next, else the latest)
   * @return {Object} what the School calendar page shows (every technician)
   */
  state: function (year) {
    var rows = Calendar.rows(), today = today_(), values = District.get().values;
    var m = Calendar.model(rows, { quietFrom: values.quietFrom, quietTo: values.quietTo });
    var find = Views.finder(Views.byKey(Store.read('People'), 'email')), names = {};
    var nameOf = function (email) { if (!email) return ''; if (!names[email]) names[email] = Views.displayName(find(email)) || email; return names[email]; };
    var years = m.years.map(function (y) {
      var s = Calendar.summarize_(m, y.schoolYear), file = Calendar.fileRows_(rows, y.schoolYear);
      var stamp = file.filter(function (r) { return r.kind === 'first-day' && !r.school; })[0] || file[0] || {};
      return { schoolYear: y.schoolYear, first: s.first, last: s.last, days: s.days, makeUpDays: s.makeUpDays, end: s.end, perSchool: s.perSchool, months: s.months,
        breaks: Calendar.breaksIn_(file),
        loadedBy: nameOf(stamp.loadedBy), loadedAt: stamp.loadedAt || '' };
    });
    var shown = years.some(function (y) { return y.schoolYear === year; }) ? year : '';
    years.forEach(function (y) { if (!shown && y.end >= today) shown = y.schoolYear; });
    if (!shown && years.length) shown = years[years.length - 1].schoolYear;
    var sm = Rollover.summerOf(today, values);
    var events = rows.filter(function (r) { return r.schoolYear === shown && Calendar.KINDS.indexOf(r.kind) >= 0; }).map(function (r) {
      return { date: r.date, end: r.end, kind: r.kind, name: r.name, school: r.school };
    }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return { today: today, schools: Calendar.schoolCodes_(), loaded: years.length > 0, years: years, shown: shown, events: events,
      step: Calendar.step(sm), summer: { schoolYear: sm.schoolYear, label: sm.label, from: sm.from, to: sm.to, ended: sm.ended } };
  },

  // --- what Audit asks -------------------------------------------------------------------------------------

  /**
   * Whether step 0 of the summer checklist was skipped ("Skip this year") and still stands: no calendar covers the school year the
   * summer prepares for. Audit raises one finding for the district while this is true (rule 92). An open step (not chosen) is
   * not this; a saved calendar for the year or "Clear my choice" ends it.
   * @param {string} today YYYY-MM-DD @param {Object} values the District values
   * @return {?{schoolYear: string, tech: string, when: string}}
   */
  skipped: function (today, values) {
    var sm = Rollover.summerOf(today, values), st = Calendar.step(sm);
    return st.choice && st.choice.state === 'skip' && !st.ok ? { schoolYear: sm.schoolYear, tech: st.choice.tech, when: st.choice.when } : null;
  }
};
