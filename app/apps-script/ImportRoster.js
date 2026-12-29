// Management → Import → students and staff (T53, ADR-0005 rules 3 and 27): a roster compare.
//
// People is copied each night from Google Admin and IIQ and nothing else writes it, so a students or
// staff file only changes the page, never the record: each row is looked up in People (by email, else
// by student number or staff ID) and the review lists
//   - rows in the file that People does not have ("missing from Google"),
//   - people in People that the file does not have ("missing from the file"),
//   - grade, school, ID or role differences,
// with Export to CSV. Differences are fixed in Google Admin or IIQ, then the nightly copy picks them up.
//
// This file also holds the helpers that read a person out of a file row, which the device-assignment
// type (ImportAssign.js) uses to match a row's user.
var ImportRoster = {
  /** @type {Object<string,string>} the People role each roster type compares with */
  ROLE: { students: 'student', staff: 'staff' },

  // --- reading a person out of a row ---------------------------------------------------------------------

  /**
   * A grade as a comparable key: 'k', '1'..'12', or the lower-cased text ('staff', 'transition').
   * @param {*} g
   * @return {string}
   */
  gradeKey_: function (g) {
    var s = String(g == null ? '' : g).trim().toLowerCase().replace(/^grade\s*/, '').replace(/(\d)(st|nd|rd|th)$/, '$1');
    if (!s) return '';
    if (/^(k|kg|kf|kindergarten|0+)$/.test(s)) return 'k';
    if (/^\d+$/.test(s)) return String(Number(s));
    return s;
  },

  /** @return {string} a People record's grade as a key; staff are 'staff' */
  personGradeKey_: function (p) { return ImportRoster.gradeKey_(Core.gradeTag(p)); },

  /**
   * Whether a file's grade agrees with a person's. A blank file grade agrees with anyone; a Transition
   * Academy student agrees with 12 or Transition.
   * @return {boolean}
   */
  gradeAgrees_: function (fileKey, p) {
    if (!fileKey) return true;
    var mine = ImportRoster.personGradeKey_(p);
    if (fileKey === mine) return true;
    return !!p.transition && /^(12|t|transition)$/.test(fileKey);
  },

  /**
   * The words of a name, as a sorted key, so "Max Chilton" and "Chilton, Max" agree.
   * @param {string} first @param {string} last
   * @return {string}
   */
  nameWords_: function (first, last) {
    return (String(first || '') + ' ' + String(last || '')).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z]+/).filter(String).sort().join(' ');
  },

  /**
   * A row's user as the file gives it. An email without an @ is a username and gets the district's domain.
   * @param {Object} r a record from Import.records
   * @return {{email: string, id: string, first: string, last: string, name: string, grade: string, gradeKey: string, school: string, schoolText: string}}
   */
  fileUser_: function (r) {
    var email = String(r.email || '').trim().toLowerCase();
    if (email && email.indexOf('@') < 0) email += '@' + Core.DOMAIN;
    var first = String(r.first || '').trim(), last = String(r.last || '').trim(), name = String(r.name || '').trim();
    if (!first && !last && name) {
      var at = name.indexOf(',');
      if (at >= 0) { last = name.slice(0, at).trim(); first = name.slice(at + 1).trim(); }
      else { var w = name.split(/\s+/); first = w[0]; last = w.slice(1).join(' '); }
    }
    var schoolText = String(r.school || '').trim();
    return {
      email: email, id: String(r.id || '').trim().replace(/^'+/, ''), first: first, last: last, name: (first + ' ' + last).trim(),
      grade: String(r.grade || '').trim(), gradeKey: ImportRoster.gradeKey_(r.grade),
      school: Core.SCHOOLS.filter(function (s) { return s.toLowerCase() === schoolText.toLowerCase(); })[0] || '', schoolText: schoolText
    };
  },

  /** @return {Object<string, Object[]>} People by their second ID (student number or staff ID) */
  peopleById_: function (people) {
    var o = {};
    Object.keys(people).forEach(function (e) {
      var id = people[e].secondId;
      if (id) (o[id] = o[id] || []).push(people[e]);
    });
    return o;
  },

  /** @return {{email: string, name: string, id: string, role: string, school: string, grade: string, suspended: boolean}} a person for the page */
  card_: function (p) {
    return { email: p.email, name: Views.plainName(p), id: p.secondId || '', role: p.role, school: p.school, grade: Core.gradeTag(p), suspended: !!p.suspended };
  },

  // --- the compare ------------------------------------------------------------------------------------------

  /**
   * @param {string} text the file
   * @param {Object} ctx Actions.context()
   * @param {string} type 'students' or 'staff'
   * @return {Object} { ok, type, roster: true, rows, missingFromFile, counts, scope, unknown, blocking: 0, importable: 0 }
   */
  plan: function (text, ctx, type) {
    // A manual user (T85, rule 96) comes from no Google or IIQ list, so a roster of one cannot match or miss them.
    var real = {};
    Object.keys(ctx.people).forEach(function (e) { if (!Core.isManual(ctx.people[e])) real[e] = ctx.people[e]; });
    ctx = Object.assign({}, ctx, { people: real });
    var got = Import.records(text, type);
    if (got.missing.length) return { ok: false, message: 'The file needs ' + got.missing.join(' and ') + '.', unknown: got.unknown };
    if (got.records.length > Import.ROSTER_MAX) return { ok: false, message: 'At most ' + Import.ROSTER_MAX + ' rows in a compare; this file has ' + got.records.length + '. Split it.' };
    var role = ImportRoster.ROLE[type];
    var byId = ImportRoster.peopleById_(ctx.people);
    var matched = {}, inFile = {}, schools = {};
    var rows = got.records.map(function (r) {
      var f = ImportRoster.fileUser_(r);
      var out = { line: r.line, status: 'same', file: { email: f.email, id: f.id, name: f.name, grade: f.grade, school: f.schoolText }, person: null, diffs: [], note: '' };
      if (f.school) schools[f.school] = true;
      if (!f.email && !f.id) { out.status = 'unread'; out.note = 'No ID or email: not compared.'; return out; }
      var byE = f.email ? ctx.people[f.email] || null : null;
      var byI = f.id ? byId[f.id] || [] : [];
      var p = byE || (byI.length === 1 ? byI[0] : null);
      if (!p && byI.length > 1) { out.status = 'unread'; out.note = 'The ID ' + f.id + ' is on several people in the user list: not compared.'; return out; }
      if (!p) { out.status = 'missing'; out.note = 'Not in the user list: ' + (f.email ? 'no ' + f.email : 'no ID ' + f.id) + '.'; return out; }
      out.person = ImportRoster.card_(p);
      if (inFile[p.email]) out.note = 'The same person as line ' + inFile[p.email] + '.';
      else inFile[p.email] = r.line;
      matched[p.email] = true;
      if (p.role !== role) out.diffs.push({ field: 'Role', file: role, people: p.role });
      if (byE && byI.length && byI.indexOf(byE) < 0) {
        out.diffs.push({ field: 'ID', file: f.id, people: p.secondId || '' });
        out.note = (out.note ? out.note + ' ' : '') + 'The email and the ID point to different people.';
      } else if (f.id && p.secondId && p.secondId !== f.id) out.diffs.push({ field: 'ID', file: f.id, people: p.secondId });
      else if (f.id && !p.secondId) out.diffs.push({ field: 'ID', file: f.id, people: '' });
      if (type === 'students' && f.gradeKey && !ImportRoster.gradeAgrees_(f.gradeKey, p)) out.diffs.push({ field: 'Grade', file: f.grade, people: Core.gradeTag(p) });
      if (f.school && f.school !== p.school) out.diffs.push({ field: 'School', file: f.school, people: p.school });
      if (f.schoolText && !f.school) out.note = (out.note ? out.note + ' ' : '') + '"' + f.schoolText + '" is not one of ' + Core.SCHOOLS.join(', ') + ': school not compared.';
      if (out.diffs.length) out.status = 'differs';
      return out;
    });
    // "Missing from the file" counts only the schools the file names, so a one-school roster does not
    // list every other school's students.
    var scope = Object.keys(schools).sort();
    var gone = Object.keys(ctx.people).map(function (e) { return ctx.people[e]; }).filter(function (p) {
      return p.role === role && !matched[p.email] && (!scope.length || schools[p.school]);
    }).sort(function (a, b) { return (a.school + a.lastName + a.firstName).localeCompare(b.school + b.lastName + b.firstName); })
      .map(function (p) { return ImportRoster.card_(p); });
    var count = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
    return {
      ok: true, type: type, roster: true, rows: rows, missingFromFile: gone, scope: scope.length ? scope : null, unknown: got.unknown,
      counts: { rows: rows.length, same: count('same'), differs: count('differs'), missingFromGoogle: count('missing'), missingFromFile: gone.length, unread: count('unread') },
      blocking: 0, importable: 0, changes: []
    };
  },

  /**
   * The compare as a CSV file for the page to download: every row, then the people the file lacks. A full
   * file (names, emails and IDs), so it follows the same rule as any full export.
   * @param {{email: string, admin: boolean}} tech
   * @param {string} text the file
   * @param {string} type 'students' or 'staff'
   * @return {{filename: string, csv: string, rows: number}}
   */
  exportFile: function (tech, text, type) {
    type = Import.typeOf(type);
    if (!ImportRoster.ROLE[type]) throw Debug.userError('Only a students or staff file is compared.');
    Views.checkFull(tech, 'full');
    var p = ImportRoster.plan(text, Actions.context(), type);
    if (!p.ok) throw Debug.userError(p.message);
    var WHAT = { same: 'Same', differs: 'Differs', missing: 'In the file, missing from Google', unread: 'Not compared' };
    var rows = p.rows.map(function (r) {
      var pe = r.person;
      return [WHAT[r.status], r.line, r.file.id, r.file.email, r.file.name, r.file.grade, r.file.school,
        pe ? pe.email : '', pe ? pe.name : '', pe ? pe.id : '', pe ? pe.grade : '', pe ? pe.school : '',
        r.diffs.map(function (d) { return d.field + ': file ' + (d.file || 'blank') + ', People ' + (d.people || 'blank'); }).concat(r.note ? [r.note] : []).join('; ')];
    }).concat(p.missingFromFile.map(function (pe) {
      return ['In Google, missing from the file', '', '', '', '', '', '', pe.email, pe.name, pe.id, pe.grade, pe.school, ''];
    }));
    var table = { header: ['What', 'Line', 'ID in file', 'Email in file', 'Name in file', 'Grade in file', 'School in file',
      'Email in People', 'Name in People', 'ID in People', 'Grade in People', 'School in People', 'Differences'], rows: rows };
    return { filename: 'gansett-roster-compare-' + type + '-' + today_() + '.csv', csv: Plan.csv(table), rows: rows.length };
  }
};
