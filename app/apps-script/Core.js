// Core: pure business logic. No Apps Script services, no I/O, no clock.
// Everything here takes plain values and returns plain values, so `node` tests
// can load this file into an empty context (app/test/core.test.js proves it).
//
// Apps Script shares one global scope across files, and google.script.run can
// call any top-level function whose name does not end in "_". Modules are
// therefore plain objects (`var Core = ...`), which the page cannot call.

var Core = (function () {
  // The school codes this execution runs on. Schools are data (ADR-0005 rule 45): Schools.begin()
  // fills this from the master record's Schools tab through setSchools(), changing the array in
  // place so every `Core.SCHOOLS.indexOf(...)` keeps working. Until then, the sample codes.
  var SCHOOLS = ['NES', 'NPS', 'NHS', 'CO', 'OOD'];
  // The district's email domain: the sample value until District.begin() sets
  // the one from the District settings sheet.
  var DOMAIN = 'nssk12.org';

  // --- school year, grade and class year ---------------------------------

  // The school year a date falls in, named by the June it ends in.
  // Grades advance at rollover (between June 25 and July 20); until T14
  // settles the exact switch, July 1 is the boundary.
  function schoolYearEnd(isoDate) {
    var y = Number(isoDate.slice(0, 4));
    var m = Number(isoDate.slice(5, 7));
    return m >= 7 ? y + 1 : y;
  }

  // 'K' or 0..12 -> number 0..12, or null for anything else (Staff, Transition, '').
  function gradeNumber(grade) {
    if (grade === 'K' || grade === 'k' || grade === 0 || grade === '0') return 0;
    var n = Number(grade);
    return grade !== '' && Number.isInteger(n) && n >= 1 && n <= 12 ? n : null;
  }

  // A student's graduation year from their grade in the given school year.
  function classYearFromGrade(grade, syEnd) {
    var g = gradeNumber(grade);
    return g === null ? null : syEnd + 12 - g;
  }

  // The grade a class year is in during the given school year ('K', '1'..'12'),
  // or null if it is outside K-12 (graduated, Transition Academy, not yet in K).
  // T08: used only when IIQ has no grade, and then marked as guessed.
  function gradeFromClassYear(classYear, syEnd) {
    var g = 12 - (classYear - syEnd);
    if (g < 0 || g > 12) return null;
    return g === 0 ? 'K' : String(g);
  }

  // --- schools as data (T57, T59) ------------------------------------------------

  /**
   * One school as the master record's Schools tab holds it. Every OU box may be blank, which means
   * "leave the OU alone". Three more settings name the school to other systems (T70, rule 45): the name IIQ
   * gives its location (`iiqLocation`), the prefix its Windows hostnames start with (`hostPrefix`) and its
   * Transition Academy OU (`transitionOu`). A blank one means the school has none. `lowestDeviceGrade` (rule 74) is the lowest
   * grade with its own device, '1' to '12'; blank means every grade (K included) has one.
   * @typedef {{code: string, name: string, staffOu: string, studentOu: string, roleOus: Object<string, string>,
   *   iiqLocation: string, hostPrefix: string, transitionOu: string, lowestDeviceGrade: string}} School
   */

  // The device roles that have an OU per school (rule 38). Assigned devices go by their person;
  // sub loaners, staff loaners, servers and equipment have no OU setting.
  var ROLE_OU_ROLES = ['spare', 'library loaner', 'repair loaner', 'lab station', 'kiosk'];

  // Where a school's class-year OU number goes in its student OU pattern.
  var CLASS_YEAR_TOKEN = '<class year>';

  // The numbered roles a school sets a number range for (T72, rule 65): lab stations, library loaners and repair
  // loaners (S1-S24, L1-L25, R1-R25 at the sample middle school). Kiosks have place codes, sub and staff loaners no number.
  var NUMBER_RANGE_ROLES = ['lab station', 'library loaner', 'repair loaner'];
  var RANGE_MAX = 999;

  /**
   * A number range as the Schools tab or the page gives it: `{from, to}` (numbers or digit strings), or text such as
   * "1-24", "S1-S24" or "1 to 24". Null for blank or anything that is not a whole range from 1 to 999.
   * @return {{from: number, to: number}|null}
   */
  function parseRange(v) {
    var a, b;
    if (v && typeof v === 'object') { a = v.from; b = v.to; }
    else {
      var m = /^\s*[A-Za-z-]*\s*(\d+)\s*(?:-|to|–)\s*[A-Za-z-]*\s*(\d+)\s*$/i.exec(String(v == null ? '' : v));
      if (!m) return null;
      a = m[1]; b = m[2];
    }
    if (!/^\d+$/.test(String(a == null ? '' : a).trim()) || !/^\d+$/.test(String(b == null ? '' : b).trim())) return null;
    var from = Number(a), to = Number(b);
    return from >= 1 && to <= RANGE_MAX && from <= to ? { from: from, to: to } : null;
  }

  // --- manual users (T85, ADR-0005 rule 96) -------------------------------------------------------------------------
  // A manual user is a person a technician added by hand because they have no district email. Their People key is `manual-0001`
  // style, never an email; every check that works from Google or IIQ asks isManual and leaves them out.
  var MANUAL_KEY = /^manual-\d{4,}$/;

  /** @param {*} key a People key @return {boolean} whether it has the shape of a manual user's key, `manual-0001` */
  function isManualKey(key) { return MANUAL_KEY.test(String(key == null ? '' : key)); }

  /**
   * Whether a person is a manual user: their People row says Kind manual (the Actions.person object carries `manual`), or their
   * key has a manual user's shape.
   * @param {?{kind: (string|undefined), manual: (boolean|undefined), email: (string|undefined)}} p a People row, an Actions.person object, or null
   * @return {boolean}
   */
  function isManual(p) { return !!p && (p.manual === true || p.kind === 'manual' || isManualKey(p.email)); }

  /** @param {number} n the number of the manual user (1 and up) @return {string} the key, `manual-0001` */
  function manualKey(n) { return 'manual-' + ('0000' + n).slice(-4); }

  /**
   * Whether a person has left (ADR-0005 rule 73): their Google account is suspended. Only that: IIQ's status (active, deleted, not
   * listed) and an address with no Google account do not count. Every check, summer step and finding that decides a person has left asks
   * here, so they cannot disagree. (A person missing from the user list is a "former user", kept by name; see Former_People.)
   * A manual user (rule 96) has no Google account to suspend: never left.
   * @param {?{suspended: (string|boolean)}} p a People row, or null @return {boolean}
   */
  function hasLeft(p) { return !!p && !isManual(p) && (p.suspended === 'yes' || p.suspended === true); }

  /**
   * The lowest grade with its own device, as typed (rule 74): '1' to '12', or '' for every grade. K, 0 and a blank all mean every grade.
   * @param {*} v @return {?string} the cleaned value, or null when it is not a grade
   */
  function parseDeviceGrade(v) {
    var t = String(v == null ? '' : v).trim().toUpperCase().replace(/^GRADE\s*/, '');
    if (t === '' || t === 'K' || t === '0') return '';
    return /^\d{1,2}$/.test(t) && Number(t) >= 1 && Number(t) <= 12 ? String(Number(t)) : null;
  }

  /** @return {School} a school with every field present and text trimmed */
  function cleanSchool(s) {
    var o = { code: String(s.code || '').trim(), name: String(s.name || '').trim(), staffOu: String(s.staffOu || '').trim(),
      studentOu: String(s.studentOu || '').trim(), roleOus: {}, iiqLocation: String(s.iiqLocation || '').trim(),
      hostPrefix: String(s.hostPrefix || '').trim(), transitionOu: String(s.transitionOu || '').trim(),
      lowestDeviceGrade: parseDeviceGrade(s.lowestDeviceGrade) || '' };
    ROLE_OU_ROLES.forEach(function (r) { o.roleOus[r] = String((s.roleOus || {})[r] || '').trim(); });
    // T72: { 'lab station': { from: 1, to: 24 } }, only the roles with a range; the field is there only when one is set.
    var ranges = {};
    NUMBER_RANGE_ROLES.forEach(function (r) { var g = parseRange((s.ranges || {})[r]); if (g) ranges[r] = g; });
    if (Object.keys(ranges).length) o.ranges = ranges;
    return o;
  }

  /**
   * The sample schools: made-up descriptions, no district's real names. Staff OU is blank except at the
   * elementary school, where some staff use Chromebooks (rule 51); students' devices follow
   * `/<code>/Students/<class year>` at the three schools that teach classes; no role OU is set. IIQ calls a
   * school by the sample's own name, its hostnames start with its code (out of district has none), and the
   * middle school holds the Transition Academy OU.
   * @return {School[]}
   */
  function sampleSchools() {
    function s(code, name, staff, students, more) {
      return cleanSchool(Object.assign({ code: code, name: name, staffOu: staff, studentOu: students, iiqLocation: name, hostPrefix: code }, more || {}));
    }
    return [s('NES', 'Elementary school', '/NES/Faculty', '/NES/Students/' + CLASS_YEAR_TOKEN, { lowestDeviceGrade: '3' }), s('NPS', 'Middle school', '', '/NPS/Students/' + CLASS_YEAR_TOKEN, { transitionOu: '/NPS/Students/Transition' }),
      s('NHS', 'High school', '', '/NHS/Students/' + CLASS_YEAR_TOKEN), s('CO', 'Central Office', '', ''), s('OOD', 'Out of district', '', '', { hostPrefix: '' })];
  }

  var SCHOOL_LIST = sampleSchools();

  /** Sets the schools this execution runs on (Schools.begin). @param {School[]} list */
  function setSchools(list) {
    SCHOOL_LIST = (list || []).map(cleanSchool);
    SCHOOLS.length = 0;
    SCHOOL_LIST.forEach(function (s) { SCHOOLS.push(s.code); });
  }

  /** @param {School[]=} list default: this execution's schools @param {string} code @return {School|null} */
  function schoolOf(list, code) {
    var l = list || SCHOOL_LIST;
    for (var i = 0; i < l.length; i++) if (l[i].code === code) return l[i];
    return null;
  }

  /**
   * One school's OUs, for anything that needs them (Audit, the summer checklist, the page): its staff OU,
   * its student OU pattern (`<class year>` stands for the year) and a role OU for each role that has one.
   * Pure: the list is passed in. Schools.ous(code) answers it for this execution's schools.
   * @param {School[]} list @param {string} code
   * @return {School|null} null for a code that is not a school
   */
  function schoolOus(list, code) {
    var s = schoolOf(list, code);
    return s ? cleanSchool(s) : null;
  }

  /** @return {{from: number, to: number}|null} a school's number range for a role (T72), or null when none is set */
  function numberRange(school, role, list) {
    var s = schoolOf(list, school);
    return s && s.ranges && s.ranges[role] ? s.ranges[role] : null;
  }

  /** @return {string|null} the school's OU for a role, or null when the role has none or the box is blank */
  function roleOuFor(school, role, list) {
    var s = schoolOf(list, school);
    return s && s.roleOus && s.roleOus[role] ? s.roleOus[role] : null;
  }

  /** @return {string|null} a student OU pattern filled for a class year; null when it needs a year and has none */
  function fillStudentOu(pattern, classYear) {
    if (!pattern) return null;
    if (pattern.indexOf(CLASS_YEAR_TOKEN) < 0) return pattern;
    return classYear ? pattern.split(CLASS_YEAR_TOKEN).join(String(classYear)) : null;
  }

  /**
   * Which school's class-year OU an OU path is, if any (rule 46): the school whose student OU pattern the
   * path fits, and the year in it. Patterns with no `<class year>` are one OU for the whole school, not a
   * class-year OU.
   * @param {string} path @param {School[]=} list default: this execution's schools
   * @return {{school: string, classYear: string}|null}
   */
  function classYearOu(path, list) {
    var l = list || SCHOOL_LIST;
    for (var i = 0; i < l.length; i++) {
      var p = l[i].studentOu;
      if (!p || p.indexOf(CLASS_YEAR_TOKEN) < 0) continue;
      var re = new RegExp('^' + p.split(CLASS_YEAR_TOKEN).map(function (x) { return x.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&'); }).join('(\\d{4})') + '$');
      var m = re.exec(path);
      if (m) return { school: l[i].code, classYear: m[1] };
    }
    return null;
  }

  // --- what other systems call a school, all from the schools' settings (T70, rule 45) ------------------------

  /** @param {string} name the location name IIQ gives a person @param {School[]=} list @return {string} the school's code, or '' */
  function schoolOfIiq(name, list) {
    var n = String(name || '').trim().toLowerCase();
    if (!n) return '';
    var l = list || SCHOOL_LIST;
    for (var i = 0; i < l.length; i++) if (l[i].iiqLocation && String(l[i].iiqLocation).trim().toLowerCase() === n) return l[i].code;
    return '';
  }

  /**
   * The school an OU path sits under, by its top level: the school's code, else its name, else the top level of
   * one of its own OUs (staff, student pattern, role OUs, Transition). Google Admin's top-level name for a school
   * is not always its code ("Central Office" for CO), so none of this is written into the code.
   * @param {string} path @param {School[]=} list @return {string} the school's code, or ''
   */
  function schoolOfOu(path, list) {
    var top = String(path || '').split('/')[1];
    if (!top) return '';
    var t = top.toLowerCase(), l = list || SCHOOL_LIST, i;
    var first = function (p) { return String(p || '').split('/')[1] || ''; };
    for (i = 0; i < l.length; i++) if (String(l[i].code).toLowerCase() === t) return l[i].code;
    for (i = 0; i < l.length; i++) if (String(l[i].name).trim().toLowerCase() === t) return l[i].code;
    for (i = 0; i < l.length; i++) {
      var own = [l[i].staffOu, l[i].studentOu, l[i].transitionOu].concat(ROLE_OU_ROLES.map(function (r) { return (l[i].roleOus || {})[r]; }));
      if (own.some(function (p) { return first(p).toLowerCase() === t; })) return l[i].code;
    }
    return '';
  }

  /** @param {string} hostname a PDQ hostname @param {School[]=} list @return {string} the school whose hostname prefix it starts with (the longest prefix wins), or '' */
  function hostSchool(hostname, list) {
    var h = String(hostname || '').toUpperCase(), best = '', len = 0, l = list || SCHOOL_LIST;
    for (var i = 0; i < l.length; i++) {
      var p = String(l[i].hostPrefix || '').trim().toUpperCase();
      if (p && p.length > len && h.indexOf(p) === 0) { best = l[i].code; len = p.length; }
    }
    return best;
  }

  /** @return {boolean} whether any school has a hostname prefix (with none, a hostname cannot be called a factory name) */
  function hasHostPrefixes(list) {
    return (list || SCHOOL_LIST).some(function (s) { return !!String(s.hostPrefix || '').trim(); });
  }

  /** @param {string} path @param {School[]=} list @return {string} the code of the school whose Transition OU this is, or '' */
  function transitionSchool(path, list) {
    var p = String(path || '').toLowerCase(), l = list || SCHOOL_LIST;
    if (!p) return '';
    for (var i = 0; i < l.length; i++) if (l[i].transitionOu && String(l[i].transitionOu).toLowerCase() === p) return l[i].code;
    return '';
  }

  /**
   * Whether an OU marks a Transition Academy student. A school's Transition OU (Management → Schools) decides. A Schools
   * tab saved before that setting existed has it blank at every school: until one is set, an OU named Transition still
   * counts, so that a blank setting never turns those students into graduates (the summer step would unassign their devices).
   * @param {string} path @param {School[]=} list @return {boolean}
   */
  function transitionKid(path, list) {
    var l = list || SCHOOL_LIST;
    if (transitionSchool(path, l)) return true;
    return !l.some(function (s) { return s.transitionOu; }) && /\/Transition$/i.test(String(path || ''));
  }

  /**
   * Where a student's device belongs (rule 63): the OU the student sits in decides its school and class-year OU;
   * IIQ's school and the year in the email only fill in when the OU says nothing.
   *  - the student sits in a class-year OU of some school: that OU (kind 'class');
   *  - a Transition Academy student: the Transition OU they sit in, else a school's Transition OU, preferring
   *    the person's own school; no school having one leaves `ou` null (kind 'transition');
   *  - otherwise (no OU read yet, or an OU that is no class-year OU): `ou` is '' and the hints decide (kind 'hint').
   * @param {{email: string, school: string, transition: boolean, orgUnit: string}} person
   * @param {School[]=} list
   * @return {{kind: string, school: string, classYear: number, ou: ?string}}
   */
  function studentPlace(person, list) {
    var l = list || SCHOOL_LIST, ou = String(person.orgUnit || '');
    var hit = ou ? classYearOu(ou, l) : null;
    if (hit) return { kind: 'class', school: hit.school, classYear: Number(hit.classYear), ou: fillStudentOu(schoolOf(l, hit.school).studentOu, hit.classYear) };
    var own = transitionSchool(ou, l);
    if (own) return { kind: 'transition', school: own, classYear: 0, ou: ou };
    if (person.transition) {
      var homes = l.filter(function (s) { return s.transitionOu; });
      var home = homes.filter(function (s) { return s.code === person.school; })[0] || homes[0];
      return { kind: 'transition', school: home ? home.code : person.school, classYear: 0, ou: home ? home.transitionOu : null };
    }
    return { kind: 'hint', school: person.school, classYear: classYearFromEmail(person.email) || 0, ou: '' };
  }

  // Which school each class year belongs to (ADR-0005 rule 46): the school whose Students OU holds that
  // class year's OU, read from the nightly OU copy. No grade bands. `paths` are OU paths such as
  // '/NPS/Students/2034'. Returns { 2034: ['NPS'], ... }: a class year at two schools has two entries and a
  // class year with no OU has none, both for a human to look at. A school with no student OU pattern
  // (Central Office, out of district) is not a school a class year belongs to; Transition is not a class year.
  function classYearSchools(paths, list) {
    var out = {};
    (paths || []).forEach(function (path) {
      var hit = classYearOu(path, list);
      if (!hit) return;
      var l = out[hit.classYear] = out[hit.classYear] || [];
      if (l.indexOf(hit.school) < 0) l.push(hit.school);
    });
    return out;
  }

  // Students' emails end in their two-digit class year: ...33@nssk12.org -> 2033.
  function classYearFromEmail(email) {
    var m = /(\d\d)@([^@]+)$/.exec(String(email || '').toLowerCase());
    return m && m[2] === DOMAIN ? 2000 + Number(m[1]) : null;
  }

  // User role from the email alone: 'student' if it carries a class year, otherwise 'staff'. Only a guess for an account whose OU
  // says nothing (roleOf): jsmith07@ is staff when it sits in a Faculty OU, whatever its ending.
  function userRole(email) {
    return classYearFromEmail(email) ? 'student' : 'staff';
  }

  /**
   * Whether an OU holds staff (rule 63's OU decides): it is, or is under, a school's own staff OU, or a level of its path starts with
   * one of the District's "staff OU names" (Faculty, Staff, Admin at first). A class-year or Transition OU is never one.
   * @param {string} path a GAdmin OU path @param {string} staffWords the District's staff OU names, comma-separated @param {School[]=} list
   * @return {boolean}
   */
  function staffOuPath(path, staffWords, list) {
    var p = String(path || '');
    if (!p || classYearOu(p, list) || transitionKid(p, list)) return false;
    var l = list || SCHOOL_LIST;
    if (l.some(function (s) { return s.staffOu && (p === s.staffOu || p.indexOf(s.staffOu + '/') === 0); })) return true;
    var words = String(staffWords || '').split(',').map(function (w) { return w.trim().toLowerCase(); }).filter(Boolean);
    return p.split('/').slice(1).some(function (seg) { var t = seg.toLowerCase(); return words.some(function (w) { return t.indexOf(w) === 0; }); });
  }

  /**
   * A Google account's role (rule 63: the OU decides, whatever the address ends in): an account in a school's class-year OU, its
   * Transition OU or its Students OU is a student; one in a staff OU is staff; the email's ending decides only when the OU says
   * neither (no OU read, or an OU such as a suspended-accounts holding area).
   * @param {string} email @param {string} orgUnit the account's OU path @param {string=} staffWords the District's staff OU names @param {School[]=} list
   * @return {string} 'student' or 'staff'
   */
  function roleOf(email, orgUnit, staffWords, list) {
    var ou = String(orgUnit || ''), l = list || SCHOOL_LIST;
    if (ou) {
      if (classYearOu(ou, l) || transitionKid(ou, l)) return 'student';
      // Anywhere under a school's Students OU (its pattern up to the class year, or the whole OU when it has none) is a student.
      if (l.some(function (s) {
        if (!s.studentOu) return false;
        var at = s.studentOu.indexOf(CLASS_YEAR_TOKEN), top = (at < 0 ? s.studentOu : s.studentOu.slice(0, at)).replace(/\/+$/, '');
        return !!top && (ou === top || ou.indexOf(top + '/') === 0);
      })) return 'student';
      if (staffOuPath(ou, staffWords, l)) return 'staff';
    }
    return userRole(email);
  }

  // --- what the tool writes to GAdmin (T08) ---------------------------------

  // Grade as the annotated user shows it: 'K', '6', 'Staff', 'Transition'.
  function gradeTag(person) {
    if (person.role === 'staff') return 'Staff';
    if (person.transition) return 'Transition';
    var g = gradeNumber(person.grade);
    return g === null ? '' : g === 0 ? 'K' : String(g);
  }

  // Grade as the annotated location shows it: 'K', '1st'..'12th', 'Staff', 'Transition'.
  function gradeOrdinal(person) {
    var tag = gradeTag(person);
    if (!/^\d+$/.test(tag)) return tag;
    var n = Number(tag);
    var suffix = n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th';
    return n + suffix;
  }

  /**
   * The GAdmin OU the tool writes for a device, or null when it leaves the OU alone.
   *  - A device that is not "assigned" goes to its school's role OU (rule 38): spare, library loaner,
   *    repair loaner, lab station and kiosk have one per school; a blank box, and every other role, is null.
   *  - An assigned device goes by its person: the class-year OU the student already sits in (rule 63; with no
   *    OU read yet, the class year in the email and the person's school's student OU pattern); staff, the device's
   *    school's staff OU (Chromebooks only, rule 51; blank leaves the OU alone).
   * @param {{school: string, role: string}} device
   * @param {{email: string, role: string, school: string, transition: boolean, orgUnit: (string|undefined)}|null} person
   * @param {string=} oodOu T26, the OOD_OU setting, used only while the out-of-district school has no student OU
   *   pattern: '' leaves OOD students' devices where they are; 'class-year' uses /OOD/Students/<class year>;
   *   a path uses that one OU.
   * @param {School[]=} schools default: this execution's schools
   * @return {string|null}
   */
  function ouFor(device, person, oodOu, schools) {
    if (device.role !== 'assigned') return roleOuFor(device.school, device.role, schools);
    if (!person) return null;
    if (isManual(person)) return null; // a manual user sits in no OU the tool knows: the OU the device is in decides (rules 95, 96)
    if (person.role === 'staff') {
      var home = schoolOf(schools, device.school);
      return home && home.staffOu ? home.staffOu : null;
    }
    // The OU the student sits in decides (rule 63); IIQ's school and the email's year are hints for a student whose OU says nothing.
    var place = studentPlace(person, schools);
    if (place.kind !== 'hint') return place.ou || null;
    var cy = classYearFromEmail(person.email);
    var own = schoolOf(schools, person.school);
    if (own && own.studentOu) return fillStudentOu(own.studentOu, cy);
    if (person.school === 'OOD') {
      if (!oodOu) return null;
      if (oodOu !== 'class-year') return /^\/OOD(\/[^\/]+)*$/.test(oodOu) ? oodOu : null;
      return cy ? '/OOD/Students/' + cy : null;
    }
    return null;
  }

  // GAdmin annotated user: "Max Chilton (6) 999123 mchilton33@nssk12.org", max 100
  // characters. Too long: first name becomes an initial, then the surname is cut.
  // The ID and email are never cut.
  function annotatedUser(person, limit) {
    if (!person) return '';
    limit = limit || 100;
    // A manual user has no email (rule 96): the name and the word manual, "Max Chilton (manual)", nothing else.
    if (isManual(person)) {
      var shown = ((person.firstName || '') + ' ' + (person.lastName || '')).trim() || 'Manual user';
      return shown.slice(0, limit - ' (manual)'.length) + ' (manual)';
    }
    var tail = ' (' + gradeTag(person) + ') ' + (person.secondId ? person.secondId + ' ' : '') + person.email;
    var first = person.firstName || '';
    var last = person.lastName || '';
    var full = (first + ' ' + last).trim();
    if (full.length + tail.length <= limit) return full + tail;
    var initial = first ? first.charAt(0) + '. ' : '';
    var room = limit - tail.length - initial.length;
    if (room < 1) return person.email.slice(0, limit);
    return initial + last.slice(0, room) + tail;
  }

  // The grade as a text carries in an annotated user or location: "(6)", "(6th)", "(K)", "(Staff)", "(Transition)" or "()".
  var GRADE_TEXT = /\((K|\d{1,2}(?:st|nd|rd|th)?|Staff|Transition)?\)/;

  /**
   * Whether Google Admin's text for a device differs from the text the record wants only in the grade (T71: the
   * Advance grades step writes just that).
   * @param {string} live the annotated user or location Google Admin holds
   * @param {string} want the one the record wants
   * @return {boolean}
   */
  function gradeOnlyDiff(live, want) {
    live = String(live == null ? '' : live);
    want = String(want == null ? '' : want);
    if (!live || live === want || !GRADE_TEXT.test(want)) return false;
    var norm = function (t) { return t.replace(GRADE_TEXT, '(#)'); };
    return norm(live) === norm(want);
  }

  /**
   * The annotated user of a spare handed back by a leaving class (T71): the District's spare text with the class
   * year filled in. Blank text means nothing is written ('').
   * @param {string} template such as 'Spare from Class of <class year>'
   * @param {number|string} classYear
   * @return {string}
   */
  function spareText(template, classYear) {
    var t = String(template == null ? '' : template).trim();
    if (!t) return '';
    return t.split(CLASS_YEAR_TOKEN).join(classYear ? String(classYear) : '').replace(/\s+/g, ' ').trim().slice(0, 100);
  }

  /**
   * Whether text Google Admin holds on a spare is the spare text (so a resync keeps it).
   * @param {string} text an annotated user @param {string} template the District's spare text
   * @return {boolean}
   */
  function isSpareText(text, template) {
    var t = String(template == null ? '' : template).trim(), v = String(text == null ? '' : text);
    if (!t || !v) return false;
    var esc = function (x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
    return new RegExp('^' + t.split(CLASS_YEAR_TOKEN).map(esc).join('\\d{4}').replace(/\s+/g, '\\s+') + '$').test(v);
  }

  var ROLE_WORDS = {
    'assigned': 'Assigned', 'spare': 'Spare', 'library loaner': 'Library loaner',
    'repair loaner': 'Repair loaner', 'sub loaner': 'Sub loaner', 'lab station': 'Lab station',
    'kiosk': 'Kiosk', 'staff loaner': 'Staff loaner'
  };

  // GAdmin annotated location: "NPS (6th)", "CO (Staff)", or unassigned "NPS (Spare)".
  function annotatedLocation(device, person) {
    if (isManual(person)) return device.school + ' (manual)'; // no grade and no OU to read a school from (rule 96)
    if (person) {
      // A student's school is the school of the OU they sit in (rule 63), else the person's (IIQ's) school.
      var school = person.role === 'staff' ? device.school : studentPlace(person).school || person.school;
      return school + ' (' + gradeOrdinal(person) + ')';
    }
    return device.school + ' (' + (ROLE_WORDS[device.role] || device.role) + ')';
  }

  // --- lookup ------------------------------------------------------------

  // Find devices and people for one search: a serial, a loaner/station number,
  // or a person's email. Exact matches only in the skeleton; T12 widens it.
  function findRecords(q, devices, people) {
    var text = String(q || '').trim();
    if (!text) return { devices: [], people: [] };
    var up = text.toUpperCase();
    var low = text.toLowerCase();
    var foundPeople = people.filter(function (p) { return p.email === low || p.secondId === text; });
    var emails = foundPeople.map(function (p) { return p.email; });
    var foundDevices = devices.filter(function (d) {
      return d.serial.toUpperCase() === up || (d.number && d.number.toUpperCase() === up) ||
        (d.person && emails.indexOf(d.person) >= 0);
    });
    return { devices: foundDevices, people: foundPeople };
  }

  // --- identity-free logging ----------------------------------------------

  // Person token: "S33-K7QF4" for a student, "T-4HWN2" for staff. The caller
  // supplies the keyed hash's bytes (Apps Script: Utilities.computeHmacSha256Signature).
  var B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function personToken(email, digestBytes) {
    var code = '';
    for (var i = 0; i < 5; i++) code += B32.charAt(((digestBytes[i] % 256) + 256) % 256 % 32);
    if (isManualKey(email)) return 'M-' + code; // a manual user's key is no email: its own prefix
    var cy = classYearFromEmail(email);
    return (cy ? 'S' + String(cy).slice(2) : 'T') + '-' + code;
  }

  // Last line of defence for text from outside (an API error): emails and runs
  // of 4+ digits (student numbers, staff IDs) become placeholders, and quoted
  // text becomes its shape. Apps Script's own errors quote the cell they choked
  // on ('Cannot convert "Max Chilton" to Date'), so a quote may hold a name; its
  // shape still says why it broke. A property name in "(reading 'x')" comes from
  // the code and stays. Our own messages never name anyone in the first place.
  function scrub(text) {
    return unescapeUrl(String(text))
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
      .replace(/"([^"\n]{0,300})"|\u201c([^\u201d\n]{0,300})\u201d|(^|[^A-Za-z0-9])'([^'\n]{0,300})'(?![A-Za-z0-9])/g, function (m, d, c, pre, s, at, all) {
        if (s === undefined) return shape(d !== undefined ? d : c);
        if (/\((reading|setting) $/.test(all.slice(0, at + pre.length)) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s)) return m;
        return pre + shape(s);
      })
      .replace(/\d{4,}/g, '[number]');
  }

  // An address in a URL or query string is written with %40 for the @ (and a GAdmin or IIQ error can echo the URL it was
  // asked for), which the email pattern above would not see. Decode the text first. A stray % makes decodeURIComponent
  // throw; then decode just the escapes an address is written with (%40 @, %2B +, %2E ., %2D -, %5F _).
  function unescapeUrl(text) {
    if (text.indexOf('%') < 0) return text;
    try { return decodeURIComponent(text); } catch (e) {
      return text.replace(/%(40|2B|2E|2D|5F)/gi, function (m, h) { return String.fromCharCode(parseInt(h, 16)); });
    }
  }

  // What a value looks like, never what it says: enough to see why parsing broke
  // ("$1,200.50 " is text with digits, punctuation and a trailing space).
  function shape(v) {
    if (v === null || v === undefined || v === '') return '<empty>';
    if (Object.prototype.toString.call(v) === '[object Date]') return '<date' + (isNaN(v.getTime()) ? ', invalid' : '') + '>';
    if (typeof v === 'number') return '<number' + (isFinite(v) ? '' : ', ' + String(v)) + '>';
    if (typeof v === 'boolean') return '<' + String(v) + '>';
    var s = String(v), sym = {};
    s.replace(/[^A-Za-z0-9\s]/g, function (ch) { sym[ch] = 1; return ch; });
    var marks = Object.keys(sym).slice(0, 10).join('');
    return '<text ' + s.length + ' chars: ' + (s.match(/[A-Za-z]/g) || []).length + ' letters, ' + (s.match(/\d/g) || []).length + ' digits' +
      ((s.match(/ /g) || []).length ? ', ' + (s.match(/ /g) || []).length + ' spaces' : '') + (marks ? ', marks ' + marks : '') +
      (s !== s.trim() ? ', space at an end' : '') + (/\n/.test(s) ? ', line break' : '') + '>';
  }

  // F1 test serials. The real service layers refuse them (ADR-0003).
  function isFixtureSerial(serial) {
    return /^FX/i.test(String(serial || '').trim());
  }

  // --- reading a long tab in pieces (T45) ------------------------------------

  // Sheet rows (any order, repeats allowed) -> the blocks to read: rows no more than
  // `gap` rows apart share a block, so a handful of scattered rows is a handful of
  // small reads, never the whole tab. [{ first, last }] ascending.
  function logBlocks(rows, gap) {
    var sorted = rows.slice().sort(function (a, b) { return a - b; });
    var blocks = [];
    sorted.forEach(function (r) {
      var b = blocks[blocks.length - 1];
      if (b && r === b.last) return;
      if (b && r - b.last - 1 <= gap) b.last = r;
      else blocks.push({ first: r, last: r });
    });
    return blocks;
  }

  // Ascending sheet rows -> runs of neighbours [{ from, to }], for deleting each run in one request.
  function rowRuns(rows) {
    var runs = [];
    rows.forEach(function (r) {
      var run = runs[runs.length - 1];
      if (run && r === run.to + 1) run.to = r;
      else runs.push({ from: r, to: r });
    });
    return runs;
  }

  // --- required fields (T46) ----------------------------------------------------

  // School and role are required on every device. A room is required for a kiosk,
  // a piece of equipment and a desktop. A desktop is a device PDQ reports a desktop
  // chassis for (PDQ's chassis text can join values: "Convertible, Docking Station");
  // a laptop value wins, so a docking convertible is not a desktop.
  var ROOM_ROLES = ['kiosk', 'equipment'];
  var DESKTOP_CHASSIS = ['desktop', 'tower', 'minitower', 'smallformfactor', 'spacesaving', 'allinone', 'minipc',
    'lunchbox', 'micro', 'compactpc', 'sealedcasepc', 'lowprofiledesktop', 'pizzabox'];
  var LAPTOP_CHASSIS = ['notebook', 'laptop', 'convertible', 'portable', 'handheld', 'tablet', 'detachable', 'subnotebook'];

  function isDesktopChassis(text) {
    var keys = String(text || '').split(/[,;\/]/).map(function (p) { return p.toLowerCase().replace(/[^a-z]/g, ''); }).filter(Boolean);
    return keys.some(function (k) { return DESKTOP_CHASSIS.indexOf(k) >= 0; }) && !keys.some(function (k) { return LAPTOP_CHASSIS.indexOf(k) >= 0; });
  }

  // Why this device needs a room: 'kiosk', 'equipment', 'desktop', or '' when it does not.
  // device: { role }   pdqRow: the device's PDQ_Copy row, or null.
  // An assigned device is a person's own and has no room, a desktop too (owner decision 2026-12-28): it never needs one. Unassigned, a desktop
  // needs a room again.
  function roomWhy(device, pdqRow) {
    if (device && device.role === 'assigned') return '';
    if (device && ROOM_ROLES.indexOf(device.role) >= 0) return device.role;
    return pdqRow && isDesktopChassis(pdqRow.chassis) ? 'desktop' : '';
  }
  var NO_ROOM_ASSIGNED = 'An assigned device has no room.';

  // A room as typed: trimmed, 60 characters at most; only spaces is blank.
  function cleanRoom(room) { return String(room == null ? '' : room).trim().slice(0, 60); }

  // --- a school's list of rooms (Rooms.js): how two spellings are compared ---------------------------------

  // The key two spellings of one room share: case and runs of spaces do not matter ("room  204" is "Room 204").
  function roomKey(room) { return String(room == null ? '' : room).replace(/\s+/g, ' ').trim().toLowerCase(); }

  // A looser key for pointing out near-duplicates, never for merging: "Rm 204", "Room 204", "R204" and "204" all give "204",
  // and "Room 04" gives "4". Letters and digits only; a leading Room/Rm/R before a digit goes; leading zeros go.
  function roomNearKey(room) {
    return String(room == null ? '' : room).toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/^(?:rooms?|rm(?=[a-z]?\d)|r(?=\d))/, '')
      .replace(/\d+/g, function (d) { return d.replace(/^0+(?=\d)/, ''); });
  }

  // Whether a room reads as a room code and not as words: up to 12 characters, a number in it, and at most one short word in
  // front ("Room 204", "Rm 204", "204", "B-12", "Room B12", "Lab 3"; not "Mr Hamilton 12" or "Library"). AI-safe files keep a room
  // only when it is on its school's list and passes this too, since a person may type a teacher's name into a room (rule 24).
  function roomLooksLikeCode(room) {
    var v = String(room == null ? '' : room).trim();
    return v.length > 0 && v.length <= 12 && /^(?:[A-Za-z]{2,5}[ .#-]?)?[A-Za-z]?[ -]?\d{1,4}[A-Za-z]{0,2}$/.test(v);
  }

  var api = {
    setDomain: function (d) { DOMAIN = String(d); api.DOMAIN = DOMAIN; },
    SCHOOLS: SCHOOLS, DOMAIN: DOMAIN,
    ROLE_OU_ROLES: ROLE_OU_ROLES, CLASS_YEAR_TOKEN: CLASS_YEAR_TOKEN,
    NUMBER_RANGE_ROLES: NUMBER_RANGE_ROLES, RANGE_MAX: RANGE_MAX, parseRange: parseRange, numberRange: numberRange,
    sampleSchools: sampleSchools, parseDeviceGrade: parseDeviceGrade, hasLeft: hasLeft, isManual: isManual, isManualKey: isManualKey, manualKey: manualKey, setSchools: setSchools, getSchools: function () { return SCHOOL_LIST; }, schoolOf: schoolOf,
    schoolOus: schoolOus, roleOuFor: roleOuFor, fillStudentOu: fillStudentOu, classYearOu: classYearOu, cleanSchool: cleanSchool,
    schoolOfIiq: schoolOfIiq, schoolOfOu: schoolOfOu, hostSchool: hostSchool, hasHostPrefixes: hasHostPrefixes, transitionSchool: transitionSchool, transitionKid: transitionKid, studentPlace: studentPlace,
    schoolYearEnd: schoolYearEnd, gradeNumber: gradeNumber,
    classYearFromGrade: classYearFromGrade, gradeFromClassYear: gradeFromClassYear, classYearSchools: classYearSchools,
    classYearFromEmail: classYearFromEmail, userRole: userRole, roleOf: roleOf, staffOuPath: staffOuPath,
    gradeTag: gradeTag, gradeOrdinal: gradeOrdinal, ouFor: ouFor,
    annotatedUser: annotatedUser, annotatedLocation: annotatedLocation, gradeOnlyDiff: gradeOnlyDiff, spareText: spareText, isSpareText: isSpareText,
    findRecords: findRecords, personToken: personToken, scrub: scrub, shape: shape,
    isFixtureSerial: isFixtureSerial, logBlocks: logBlocks, rowRuns: rowRuns,
    ROOM_ROLES: ROOM_ROLES, isDesktopChassis: isDesktopChassis, roomWhy: roomWhy, roomRequired: function (d, w) { return !!roomWhy(d, w); }, cleanRoom: cleanRoom,
    roomKey: roomKey, roomNearKey: roomNearKey, roomLooksLikeCode: roomLooksLikeCode, NO_ROOM_ASSIGNED: NO_ROOM_ASSIGNED
  };
  return api;
})();
