// Management → Rollover, the summer wizard (T62, T14; ADR-0005 rules 45 to 47).
//
// Summer is when each class moves along: the graduated class leaves, the classes between schools
// move up, and a new class starts kindergarten. The tool creates no OUs and deactivates no accounts
// (rule 47): it reads the class-year OUs under each school's Students OU, compares them with what it
// expects, and lists six steps, in order (the first four are checks; steps 3 and 4 also write, T71):
//   1  incoming      the incoming class has its OU;
//   2  movedUp       classes that moved up sit at their new school (an old OU is still at the
//                    school the class left): IIQ's school for the class against the OU's school;
//   3  advanceGrades  Google Admin's annotated user and location carry each student's new grade (a write, SummerWrite.js);
//   4  leavingSpares  the devices of the leaving classes become spares (a write, SummerWrite.js);
//   5  graduatedClass  the graduated class is cleared: its OU is gone and no device is assigned to it;
//   6  graduatedAccounts  graduated accounts are suspended (a read-only list).
// Each step shows what the tool expects (counts and the OU names to make or move) and whether that is
// true now. An admin picks Done (the tool re-reads Google Admin's OUs and confirms; it sticks only when
// the step is true now), "I'll handle this by hand", or Skip this year (the Audit stops listing that
// step). Steps can be left and returned to, in any order, and none blocks the next. Admins only.
//
// Devices following their students (Audit's batch fix, T61) is for a student who moves school alone; a whole
// class that leaves a school hands its devices back in step 4 (T71).
//
// Each school has its own rollover (T82, rule 86): the page shows one set of six steps for the chosen school, with its own
// state, Skip and Done, and the two steps that write run for that school only. Step 0 (the school calendar, T76) is not a
// school's: it applies to every school. `checks(d)` is the whole district; `checks(d, school)` is one school's six steps.
//
// The only thing stored is each step's choice per school year and school, in the Summer_Steps tab (one row per
// school year, step and school; the calendar step has no school). What each step expects is read afresh every time. A retained student is a
// standing exception (rule 44): the existing per-person hide, under the Audit check "summer".
//
// Which schools hold classes, and how a class-year OU is named, are read in three small functions
// (schools_, classOuPath_, parseClassOu_) from Management → Schools (Schools.list, Schools.ous, Core.classYearOu).
// A school with no `<class year>` in its student OU pattern (Central Office, out of district) holds no class.

var Rollover = {
  STEPS: [
    { id: 'incoming', title: 'Incoming class has its OU' },
    { id: 'movedUp', title: 'Moved-up classes sit at their new school' },
    // The two steps that write (T71, rule 64; SummerWrite.js): enabled once the quiet window ends.
    { id: 'advanceGrades', title: 'Advance grades', write: true },
    { id: 'leavingSpares', title: 'Devices of the leaving classes become spares', write: true },
    { id: 'graduatedClass', title: 'Graduated class is cleared' },
    { id: 'graduatedAccounts', title: 'Graduated accounts are suspended' }
  ],

  CHOICES: { done: 'Done', hand: 'I’ll handle this by hand', skip: 'Skip this year' },

  // --- school facts, in one place (Management → Schools is the source: Schools.ous, Core.classYearOu) ----------

  /** @return {string[]} the schools that hold class-year OUs: those whose student OU pattern has a `<class year>` in it */
  schools_: function () {
    return Schools.list().filter(function (s) { return s.studentOu && s.studentOu.indexOf(Core.CLASS_YEAR_TOKEN) >= 0; }).map(function (s) { return s.code; });
  },

  /**
   * The schools whose summer steps are listed: the schools that hold classes, and any other school that has a device of a leaving class or of
   * a student whose grade is due (the out-of-district school holds no classes, but its graduates' devices are looked after like any other's).
   * @param {{advance: Object[], leaving: Object[]}} lists SummerWrite.lists @return {string[]}
   */
  stepSchools_: function (lists) {
    var out = Rollover.schools_(), known = Schools.list().map(function (s) { return s.code; });
    [lists.advance, lists.leaving].forEach(function (rows) {
      rows.forEach(function (r) { if (r.school && out.indexOf(r.school) < 0 && known.indexOf(r.school) >= 0) out.push(r.school); });
    });
    return out;
  },

  /**
   * @param {string} school a school code
   * @param {number} classYear
   * @return {?string} the class-year OU's path at that school (its student OU pattern filled in); null for a school with none
   */
  classOuPath_: function (school, classYear) {
    var s = Schools.ous(school);
    return s ? Core.fillStudentOu(s.studentOu, classYear) : null;
  },

  /**
   * What a Students OU path holds: the school whose student OU pattern it fits, and the class year in it.
   * @param {string} path
   * @return {?{school: string, classYear: number, path: string}}
   */
  parseClassOu_: function (path) {
    var hit = Core.classYearOu(String(path || ''), Schools.list());
    return hit ? { school: hit.school, classYear: Number(hit.classYear), path: String(path) } : null;
  },

  // --- the summer, by date ----------------------------------------------------------------------

  /**
   * The summer the wizard is about: the latest one whose quiet window (rule 41, Management → District)
   * has opened by `today`. Its end is summer's end. `end` is the June the school year it prepares for
   * ends in (summer 2027 prepares 2027-28, which ends in 2028).
   * A loaded school calendar replaces the District's dates (T76, rule 92): the summer runs from the day after a year's last school day
   * (a make-up day after the last day moves it later) to the day before the next year's first day; where no calendar knows a summer,
   * the District's dates are used.
   * @param {string} today YYYY-MM-DD
   * @param {{quietFrom: string, quietTo: string}} values the District values
   * @param {?Object=} calendar a calendar model (Calendar.model); omitted: the saved calendar; null: none
   * @return {{year: number, from: string, to: string, ended: boolean, end: number, schoolYear: string, label: string}}
   */
  summerOf: function (today, values, calendar) {
    var qf = String((values && values.quietFrom) || '06-20'), qt = String((values && values.quietTo) || '09-01');
    var y = Number(today.slice(0, 4)), year = today.slice(5, 10) >= qf ? y : y - 1;
    var from = year + '-' + qf, to = (qf <= qt ? year : year + 1) + '-' + qt;
    var cal = calendar === undefined ? Calendar.current() : calendar;
    var known = cal && Calendar.summerAt(cal, today, values);
    // A school year that is still running (its last school day, make-up days included, has not passed) is no summer, even when the District's
    // dates have already begun one: the calendar's own last summer stands until the day after the last school day.
    if (known && (from <= known.to || Calendar.running(cal, today))) { from = known.from; to = known.to; year = Number(from.slice(0, 4)); } // the calendar's summer, unless the District's dates are a later one
    var end = year + 1;
    return { year: year, from: from, to: to, ended: today >= to, end: end, schoolYear: year + '-' + String(end).slice(2), label: 'Summer ' + year };
  },

  // --- the four checks, from plain data ---------------------------------------------------------

  /**
   * A person's class year: the class-year OU they sit in, else the year their email ends in (a
   * retained student's email says one year and their OU another; the OU is where they are).
   * @param {{email: string, orgUnit: string}} p
   * @return {number} 0 when neither says
   */
  classYearOf_: function (p) {
    var hit = Rollover.parseClassOu_(p.orgUnit); // the class-year OU of one of Management → Schools' student OU patterns
    return hit ? hit.classYear : Core.classYearFromEmail(p.email) || 0;
  },

  /**
   * The four checks. No clock and no outside system: everything comes in as plain data (the schools come from Management → Schools).
   * @param {{end: number, ouPaths: ?string[], people: Object[], devices: Object[], deviceOu: Object<string, string>, left: Object<string, boolean>}} d
   *   end: the June the new school year ends in. ouPaths: every OU path in Google Admin, or null when
   *   neither Google Admin nor the nightly copy could be read. people: People rows. devices: record
   *   devices. deviceOu: a device's GAdmin OU by serial (nightly copy). left: people with a standing
   *   exception for this check (retained students).
   * @param {string=} only a school code: that school's six steps (T82); omitted, the whole district's
   * @return {Object[]} one per step, in order: { id, title, ok, unclear, school, expects: string[], rows, counts, ... }
   */
  checks: function (d, only) {
    var E = d.end, schools = Rollover.schools_();
    // What belongs to the chosen school (T82). An item with no school in the record belongs to none: `state` names those apart.
    var mine = function (r, key) { return !only || r[key || 'school'] === only; };
    var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); };
    var ous = (d.ouPaths || []).map(Rollover.parseClassOu_).filter(Boolean);
    var byYear = {};
    ous.forEach(function (o) { (byYear[o.classYear] = byYear[o.classYear] || []).push(o); });
    var heldAt = function (year) { return (byYear[year] || []).filter(function (o) { return schools.indexOf(o.school) >= 0; }); };
    var students = d.people.filter(function (p) { return p.role === 'student' && !Core.hasLeft(p) && p.transition !== 'yes'; });
    // The school a student belongs to (rule 63): the OU they sit in decides, IIQ's school only fills in where the OU says nothing (a class
    // that has no OU yet). Steps 1 and 6 use it; step 2 compares IIQ's school with the OU's on purpose, so it reads IIQ's (rule 63's exception).
    var allSchools = Schools.list();
    var placed = function (p) { return Core.studentPlace(Actions.person(p), allSchools).school; };
    var inOu = function (path) { return Object.keys(d.deviceOu).filter(function (s) { return d.deviceOu[s] === path; }).length; };
    var common = function (list) { var u = {}; list.forEach(function (s) { if (s) u[s] = true; }); var k = Object.keys(u); return k.length === 1 ? k[0] : ''; };
    var step = function (i, o) { return Object.assign({ id: Rollover.STEPS[i].id, title: Rollover.STEPS[i].title, ok: false, unclear: false, school: '', rows: [], counts: {} }, o); };
    var noOus = function (i) {
      return step(i, { unclear: true, expects: ['The OU list could not be read from Google Admin, and the nightly copy has none yet, so this step cannot be checked.'] });
    };

    // 1: the class that starts kindergarten this year has its OU, at the school that starts kindergarten.
    var incoming;
    if (!d.ouPaths) incoming = noOus(0);
    else {
      var I = E + 12;
      var theirs = {};
      students.forEach(function (p) { var at = placed(p); if (Rollover.classYearOf_(p) === I && schools.indexOf(at) >= 0) theirs[at] = (theirs[at] || 0) + 1; });
      var top = Object.keys(theirs).sort(function (a, b) { return theirs[b] - theirs[a]; });
      var before = common(heldAt(I - 1).map(function (o) { return o.school; }));
      var school = top.length && (top.length === 1 || theirs[top[0]] > theirs[top[1]]) ? top[0] : before;
      if (!school) {
        var held = heldAt(I - 1).map(function (o) { return o.school; });
        incoming = step(0, { unclear: true, expects: ['The tool cannot tell which school the class of ' + I + ' starts kindergarten at: the class of ' + (I - 1) + ' has an OU at ' +
          (held.length ? held.filter(function (s, k) { return held.indexOf(s) === k; }).join(' and ') : 'no school') + '. Make the OU for the class of ' + I + ' by hand.'] });
      } else if (only && school !== only) {
        incoming = step(0, { ok: true, school: only, expects: ['No class starts kindergarten at ' + only + ' this year (the class of ' + I + ' starts at ' + school + '), so there is no incoming class OU to make here.'] });
      } else {
        var path = Rollover.classOuPath_(school, I);
        var present = (byYear[I] || []).some(function (o) { return o.path === path; });
        var elsewhere = (byYear[I] || []).filter(function (o) { return o.school !== school; }).map(function (o) { return o.school; });
        incoming = step(0, {
          ok: present, school: school,
          expects: [present ? 'The class of ' + I + ' starts kindergarten at ' + school + ' this year and has ' + path + '.'
            : 'Make ' + path + ': the class of ' + I + ' starts kindergarten at ' + school + ' this year.' + (elsewhere.length ? ' Its OU is at ' + elsewhere.join(' and ') + ' now: move that one, or make a new one.' : '')],
          rows: [{ path: path, school: school, classYear: I, present: present }],
          counts: { students: students.filter(function (p) { return Rollover.classYearOf_(p) === I; }).length }
        });
      }
    }

    // 2: a class IIQ has moved to another school, whose OU is still at the school it left.
    var moved;
    if (!d.ouPaths) moved = noOus(1);
    else {
      var perClass = {};
      students.forEach(function (p) {
        var y = Rollover.classYearOf_(p);
        if (y >= E && schools.indexOf(p.school) >= 0) { var c = perClass[y] = perClass[y] || {}; c[p.school] = (c[p.school] || 0) + 1; }
      });
      var rows = [];
      Object.keys(perClass).sort().forEach(function (y) {
        var counts = perClass[y], order = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
        if (order.length > 1 && counts[order[0]] === counts[order[1]]) return; // no plurality: a person decides
        var to = order[0], year = Number(y);
        var holders = heldAt(year).map(function (o) { return o.school; });
        if (!holders.length) return; // no class-year OU at all: not a move (Audit's "unclear" finding)
        holders.filter(function (h) { return h !== to; }).forEach(function (from) {
          if (only && from !== only && to !== only) return; // a class moving up concerns the school it left and the school it joined
          var fromPath = Rollover.classOuPath_(from, year);
          rows.push({
            classYear: year, from: from, school: to, fromPath: fromPath, toPath: Rollover.classOuPath_(to, year), toExists: holders.indexOf(to) >= 0,
            students: students.filter(function (p) { return p.orgUnit === fromPath; }).length, atNew: counts[to], devices: inOu(fromPath)
          });
        });
      });
      moved = step(1, {
        ok: !rows.length, school: common(rows.map(function (r) { return r.school; })), rows: rows,
        counts: { classes: rows.length, students: rows.reduce(function (t, r) { return t + r.students; }, 0), devices: rows.reduce(function (t, r) { return t + r.devices; }, 0) },
        expects: rows.length ? rows.map(function (r) {
          return 'The class of ' + r.classYear + ': IIQ puts its ' + plural(r.atNew, 'student') + ' at ' + r.school + ', but ' + r.fromPath + ' is still at ' + r.from + ' (' + plural(r.devices, 'Chromebook') + ' in it). ' +
            (r.toExists ? r.toPath + ' is there too: move the students and Chromebooks into it, then remove the old OU.' : 'Move it to ' + r.toPath + '.');
        }) : ['No class has an OU at ' + (only ? 'a school it has left that involves ' + only : 'a school it has left') + '. Each class’s school comes from IIQ; its OU’s school from Google Admin.']
      });
    }

    // 3 and 4: classes up to last June are graduated. Transition Academy students go to 21 and stay.
    var gone = function (p) { return Rollover.classYearOf_(p) > 0 && Rollover.classYearOf_(p) <= E - 1; };
    var graduated = students.filter(gone).filter(function (p) { return !only || placed(p) === only; });
    var leftOut = graduated.filter(function (p) { return d.left[p.email]; }).map(function (p) {
      return { email: p.email, name: (p.firstName + ' ' + p.lastName).trim(), classYear: Rollover.classYearOf_(p), school: placed(p) };
    });
    var byEmail = {};
    d.people.forEach(function (p) { byEmail[p.email] = p; });
    var cleared;
    if (!d.ouPaths) cleared = noOus(4);
    else {
      var gOus = ous.filter(function (o) { return o.classYear <= E - 1 && mine(o); }).map(function (o) {
        return { path: o.path, classYear: o.classYear, school: o.school, students: d.people.filter(function (p) { return p.orgUnit === o.path && !Core.hasLeft(p); }).length, devices: inOu(o.path) };
      }).sort(function (a, b) { return a.path < b.path ? -1 : 1; });
      var drows = d.devices.filter(function (v) {
        var p = v.role === 'assigned' && v.person && byEmail[v.person];
        return p && p.role === 'student' && p.transition !== 'yes' && gone(p) && !d.left[p.email];
      }).map(function (v) { var p = byEmail[v.person]; return { serial: v.serial, person: v.person, name: (p.firstName + ' ' + p.lastName).trim(), school: v.school, classYear: Rollover.classYearOf_(p) }; });
      // T70: a device still assigned to someone who has left the user list (Former_People) of a graduated class counts too.
      var formerBy = {};
      (d.former || []).forEach(function (f) { formerBy[f.email] = f; });
      var lrows = d.devices.filter(function (v) {
        var f = v.role === 'assigned' && v.person && !byEmail[v.person] && formerBy[v.person];
        return f && f.role === 'student' && Core.classYearFromEmail(f.email) > 0 && Core.classYearFromEmail(f.email) <= E - 1 && !d.left[f.email];
      }).map(function (v) {
        var f = formerBy[v.person];
        return { serial: v.serial, person: v.person, name: (f.firstName + ' ' + f.lastName).trim(), school: v.school, classYear: Core.classYearFromEmail(f.email), left: true };
      });
      drows = drows.concat(lrows).filter(function (r) { return mine(r); });
      lrows = lrows.filter(function (r) { return mine(r); });
      var years = {};
      drows.forEach(function (r) { years[r.classYear] = (years[r.classYear] || 0) + 1; });
      var lines = [];
      Object.keys(years).sort().forEach(function (y) { lines.push(plural(years[y], 'device') + ' still assigned to the class of ' + y + ': “Devices of the leaving classes become spares” (the step above) turns them into spares.'); });
      if (lrows.length) lines.push(plural(lrows.length, 'device') + ' assigned to people who left the user list (they are counted above).');
      gOus.forEach(function (o) { lines.push('Remove ' + o.path + ' in Google Admin once it is empty (it holds ' + plural(o.devices, 'Chromebook') + ' and ' + plural(o.students, 'active account') + ').'); });
      cleared = step(4, {
        ok: !gOus.length && !drows.length, school: common(drows.map(function (r) { return r.school; }).concat(gOus.map(function (o) { return o.school; }))),
        rows: drows, ous: gOus, expects: lines.length ? lines : ['No class-year OU of a graduated class is left, and no device is assigned to one.'],
        counts: { devices: drows.length, ous: gOus.length, classes: Object.keys(years).length, left: lrows.length }
      });
    }
    var accounts = graduated.filter(function (p) { return !d.left[p.email]; }).map(function (p) {
      return { email: p.email, name: (p.firstName + ' ' + p.lastName).trim(), classYear: Rollover.classYearOf_(p), school: placed(p) };
    }).sort(function (a, b) { return a.classYear - b.classYear || (a.name < b.name ? -1 : 1); });
    var ayears = {};
    accounts.forEach(function (r) { ayears[r.classYear] = (ayears[r.classYear] || 0) + 1; });
    var deact = step(5, {
      ok: !accounts.length, school: common(accounts.map(function (r) { return r.school; })), rows: accounts, leftOut: leftOut,
      counts: { accounts: accounts.length, classes: Object.keys(ayears).length },
      expects: accounts.length ? Object.keys(ayears).sort().map(function (y) {
        return 'Deactivate ' + plural(ayears[y], 'account') + ' of the class of ' + y + ' in Google Admin. The tool never deactivates accounts; this list is read-only.';
      }) : ['Every account of a graduated class is deactivated.']
    });
    // A school that holds no classes (the out-of-district school) has only the two steps that write: its graduates' devices become spares and its
    // grades advance like any school's, but it has no class-year OUs to make, move or clear, and its accounts are not a class at a school.
    if (only && schools.indexOf(only) < 0) return SummerWrite.checks_(d, plural, common, only);
    return [incoming, moved].concat(SummerWrite.checks_(d, plural, common, only), [cleared, deact]);
  },

  /**
   * The plain data the checks work from.
   * @param {number} end see checks
   * @param {?string[]} ouPaths every OU path, or null
   * @param {Object[]} people People rows
   * @param {Object[]} devices Devices rows
   * @param {Object[]} gcopy GAdmin_Copy rows
   * @param {Object[]} hidden Audit_Hidden rows
   * @param {string} today YYYY-MM-DD
   * @param {Object[]=} former Former_People rows
   * @param {string=} spareText the District's spare text (the annotated user of a spare a leaving class hands back)
   * @return {Object} the argument of checks
   */
  data_: function (end, ouPaths, people, devices, gcopy, hidden, today, former, spareText) {
    var deviceOu = {}, left = {}, annotated = {};
    gcopy.forEach(function (g) { annotated[g.serial] = g; if (g.orgUnit) deviceOu[g.serial] = g.orgUnit; });
    hidden.forEach(function (h) {
      var m = /^person:summer:(.+)$/.exec(h.findingId);
      if (m && (!h.until || h.until >= today)) left[m[1]] = true;
    });
    return { end: end, ouPaths: ouPaths, people: people, devices: devices, deviceOu: deviceOu, left: left, former: former || [], annotated: annotated, spareText: spareText == null ? District.get().values.spareText : spareText };
  },

  /**
   * Google Admin's OU list now, else the nightly copy's.
   * @param {boolean} live try Google Admin first
   * @return {{paths: ?string[], source: string, copied: string, problem: string}}
   */
  ous_: function (live) {
    var out = { paths: null, source: 'copy', copied: '', problem: '' };
    if (live) {
      try {
        var res = Services.gadmin().listOrgUnits({ orgUnitPath: '/', type: 'all' });
        var list = (res.organizationUnits || []).map(function (o) { return o.orgUnitPath; });
        if (list.length) { out.paths = list; out.source = 'live'; return out; }
      } catch (e) { Debug.write('warn', 'Rollover.ous_', 'OU list read failed: ' + (e && e.name)); }
    }
    var copy = Store.read('OU_Copy');
    if (copy.length) { out.paths = copy.map(function (r) { return r.path; }); out.copied = String(copy[0].copied || '').slice(0, 10); }
    if (live) {
      out.problem = 'Google Admin could not be read just now' + (copy.length ? ', so the OUs come from the nightly copy of ' + out.copied + '.' : ' and there is no nightly copy yet, so the OU steps cannot be checked.');
    }
    return out;
  },

  /** @return {string} today as YYYY-MM-DD */
  today_: function () { return today_(); },

  /**
   * Every step's choice for one school year and school.
   * @param {string} schoolYear such as '2027-28'
   * @param {string} school a school code ('' for the steps that belong to no school, such as the calendar step)
   * @return {Object<string, {state: string, tech: string, when: string}>} by step id
   */
  saved_: function (schoolYear, school) {
    var out = {};
    Store.read('Summer_Steps').forEach(function (r) { if (r.schoolYear === schoolYear && String(r.school || '') === String(school || '')) out[r.step] = { state: r.state, tech: r.tech, when: r.when }; });
    return out;
  },

  /**
   * The steps skipped for one school year, by school (Skip this year, rule 86): what Audit reads to keep those schools' per-device findings hidden.
   * @param {string} schoolYear such as '2027-28' @return {Object<string, Object<string, boolean>>} { NHS: { leavingSpares: true } }
   */
  skippedBy_: function (schoolYear) {
    var out = {};
    Store.read('Summer_Steps').forEach(function (r) {
      if (r.schoolYear === schoolYear && r.state === 'skip' && r.school) (out[r.school] = out[r.school] || {})[r.step] = true;
    });
    return out;
  },

  /**
   * The school a call is about (T82): a code that holds classes, or any other school of the Schools tab (its leaving devices are listed too).
   * @param {string=} school @param {boolean=} fallback true: the first school when none is given (reads); false: refuse (writes)
   * @return {string}
   */
  schoolOf_: function (school, fallback) {
    var all = Rollover.schools_(), code = String(school || '').toUpperCase();
    if (!code && fallback && all.length) return all[0];
    if (all.indexOf(code) < 0 && Schools.list().some(function (x) { return x.code === code; }) && Rollover.stepSchools_(SummerWrite.fresh_()).indexOf(code) >= 0) return code;
    if (all.indexOf(code) < 0) throw Debug.userError(code ? 'That is not a school with classes. Pick one of ' + all.join(', ') + '.' : 'Pick the school this is for (' + all.join(', ') + ').');
    return code;
  },

  /** The leaving-class rule (rule 64, rule 86), written on the step that applies it. */
  LEAVING_RULE: 'A class counts as leaving a school when half or more of a class year’s devices sit at a different school than its students’ OU says (for example the class of 2031’s devices are at NPS but its students’ OU is at NHS). The graduated class, and people who have left the user list, always count. One student who moved alone is a stray device, not a class.',

  /**
   * What the page shows for one school: the summer, and each of that school's steps with what is expected, whether it is true
   * now, and the choice made. `schools` lists every school with its open steps, for the picker.
   * @param {Object} sm summerOf @param {Object} src ous_ @param {{by: Object<string, Object[]>, noSchool: Object[]}} all checksBySchool_ @param {string} school the chosen school
   */
  assemble_: function (sm, src, all, school) {
    var bySchool = all.by;
    var names = {};
    var find = Views.finder(Views.byKey(Store.read('People'), 'email'));
    var allSaved = {};
    var open = function (steps, saved) { return steps.filter(function (c) { return !c.ok && !(saved[c.id] && saved[c.id].state === 'skip'); }).length; };
    var schools = Object.keys(bySchool).map(function (code) {
      allSaved[code] = Rollover.saved_(sm.schoolYear, code);
      var sc = Schools.list().filter(function (x) { return x.code === code; })[0];
      return { code: code, name: sc ? sc.name : code, open: open(bySchool[code], allSaved[code]) };
    });
    var saved = allSaved[school] || {};
    var steps = (bySchool[school] || []).map(function (c) {
      var choice = saved[c.id] || null;
      if (choice && !names[choice.tech]) names[choice.tech] = Views.displayName(find(choice.tech)) || choice.tech;
      // The two write steps run once the quiet window has ended, in parts the page counts (T71).
      var run = c.write ? { canRun: sm.ended, parts: Math.max(1, Math.ceil(c.rows.filter(function (r) { return !r.problem; }).length / SummerWrite.partSize(c.id))) } : {};
      return Object.assign({}, c, run, { choice: choice });
    });
    var cal = Calendar.step(sm);
    if (cal.choice && !names[cal.choice.tech]) names[cal.choice.tech] = Views.displayName(find(cal.choice.tech)) || cal.choice.tech;
    return {
      summer: sm, today: Rollover.today_(), source: src.paths ? src.source : 'none', copied: src.copied, problem: src.problem, names: names, steps: steps,
      school: school, schools: schools, noSchool: all.noSchool,
      calendar: cal, // step 0 (T76, rule 92): every school's, any technician may load or skip it; not one of the six, and not counted in `open`
      open: open(steps, saved)
    };
  },

  /**
   * Every school's six steps, from one read of the record.
   * @return {{by: Object<string, Object[]>, noSchool: {serial: string, name: string, classYear: number, step: string, school: string, why: string}[]}} `noSchool`: devices of a
   *   leaving class or of a student whose grade is due that have no school in the record (Audit lists the record as incomplete), or whose school holds no
   *   classes (the out-of-district school, Central Office), so no school's steps list them
   */
  checksBySchool_: function (sm, o) {
    var d = Rollover.data_(sm.end, o.paths, Store.read('People'), Store.read('Devices'), Store.read('GAdmin_Copy'), Store.read('Audit_Hidden'), Rollover.today_(), Store.read('Former_People'));
    var by = {};
    var lists = d.lists_ || (d.lists_ = SummerWrite.lists(d)), seen = {}, noSchool = [], holders = Rollover.stepSchools_(lists);
    holders.forEach(function (code) { by[code] = Rollover.checks(d, code); });
    [['leavingSpares', lists.leaving], ['advanceGrades', lists.advance]].forEach(function (x) {
      x[1].forEach(function (r) {
        if (holders.indexOf(r.school) >= 0 || seen[r.serial]) return;
        seen[r.serial] = true;
        // Only a device with no school (or one the Schools tab no longer has) is in no school's list.
        noSchool.push({ serial: r.serial, name: r.name, classYear: r.classYear, step: x[0], school: r.school || '',
          why: r.school ? r.school + ' is not a school in Management → Schools, so no school’s rollover lists it' : 'no school in the record, so no school’s rollover lists it' });
      });
    });
    return { by: by, noSchool: noSchool };
  },

  /**
   * Management → Rollover for one school (the first when none is given). Reads Google Admin's OUs afresh (a nightly copy if
   * that fails); writes nothing.
   * @param {string=} school a school code
   */
  state: function (school) {
    var sm = Rollover.summerOf(Rollover.today_(), District.get().values);
    var code = Rollover.schoolOf_(school, true);
    var o = Rollover.ous_(true);
    return Rollover.assemble_(sm, o, Rollover.checksBySchool_(sm, o), code);
  },

  /**
   * An admin's choice for one step of one school this summer: 'done' (only when the step is true now at that school, after a
   * fresh read), 'hand', 'skip', or '' to clear it. One Log line; nothing else changes. Each school has its own choice (rule 86);
   * step 0 (the calendar) belongs to no school.
   * @param {{email: string}} tech
   * @param {string} stepId
   * @param {string} choice
   * @param {string=} school a school code (required for the six steps)
   * @return {{ok: boolean, message: string, state: Object}}
   */
  choose: function (tech, stepId, choice, school) {
    if (String(stepId) === Calendar.STEP_ID) { var r = Calendar.skipStep(tech, choice); return { ok: true, message: r.message, state: Rollover.state(school || '') }; } // step 0
    var meta = Rollover.STEPS.filter(function (s) { return s.id === String(stepId); })[0];
    if (!meta) throw Debug.userError('That is not a step of the summer checklist.');
    choice = String(choice || '');
    if (choice && !Rollover.CHOICES[choice]) throw Debug.userError('Pick Done, I’ll handle this by hand or Skip this year.');
    var code = Rollover.schoolOf_(school, false);
    var sm = Rollover.summerOf(Rollover.today_(), District.get().values);
    var o = Rollover.ous_(true);
    var bySchool = Rollover.checksBySchool_(sm, o);
    var c = bySchool.by[code].filter(function (x) { return x.id === meta.id; })[0];
    if (choice === 'done' && !c.ok) {
      return { ok: false, message: 'Not done yet at ' + code + ': ' + c.expects.join(' '), state: Rollover.assemble_(sm, o, bySchool, code) };
    }
    var word = function (s) { return s ? Rollover.CHOICES[s] : 'not chosen'; };
    var label = function (s) { return meta.title + ' (' + sm.schoolYear + ', ' + code + '): ' + word(s); };
    var message = choice === 'done' ? 'Confirmed: “' + meta.title + '” is true now at ' + code + '.' : choice ? 'Marked at ' + code + ': ' + Rollover.CHOICES[choice] + '.' : 'Cleared: the step is not chosen again at ' + code + '.';
    Store.withLock(function () {
      var row = Store.read('Summer_Steps').filter(function (r) { return r.schoolYear === sm.schoolYear && r.step === meta.id && String(r.school || '') === code; })[0];
      var was = row ? row.state : '';
      if (was === choice) return;
      var tx = Store.tx(tech.email, 'Summer checklist');
      var rec = { schoolYear: sm.schoolYear, step: meta.id, school: code, state: choice, tech: tech.email, when: tx.when };
      if (!choice) tx.del('Summer_Steps', row._row);
      else if (row) tx.update('Summer_Steps', row._row, rec);
      else tx.append('Summer_Steps', rec);
      tx.log({ system: 'Setting', field: 'summer step', old: label(was), 'new': label(choice) });
      Store.commit(tx);
    });
    return { ok: true, message: message, state: Rollover.assemble_(sm, o, bySchool, code) };
  },

  /**
   * What Audit lists once summer has ended: each step that is not true now and not skipped this year,
   * as one finding, worked out from what Audit has already read (rule 47).
   * @param {string} today YYYY-MM-DD
   * @param {Object} values the District values
   * @param {?string[]} ouPaths the nightly OU copy's paths, or null when it has none yet
   * @param {Object[]} people People rows
   * @param {Object[]} devices Devices rows
   * @param {Object[]} gcopy GAdmin_Copy rows
   * @param {Object[]} hidden Audit_Hidden rows
   * @param {Object[]=} former Former_People rows
   * @param {number=} batchN the batch size (Audit's batchSchool flag): a write step is one finding only when its list holds
   *   this many devices or more; a shorter list leaves each device its own finding (T71). Infinity: no step finding.
   * @return {{id: string, text: string, facts: string, school: string}[]}
   */
  findings: function (today, values, ouPaths, people, devices, gcopy, hidden, former, batchN) {
    var sm = Rollover.summerOf(today, values);
    if (!ouPaths) return []; // the four steps that are Google Admin work wait for the quiet window's end; the two write steps are listed all summer (m5)
    var out = [];
    var d = Rollover.data_(sm.end, ouPaths, people, devices, gcopy, hidden, today, former, values.spareText);
    Rollover.stepSchools_(d.lists_ || (d.lists_ = SummerWrite.lists(d))).forEach(function (code) {
      var saved = Rollover.saved_(sm.schoolYear, code); // each school has its own rollover (rule 86)
      Rollover.checks(d, code).forEach(function (c) {
        if (c.ok || (saved[c.id] && saved[c.id].state === 'skip')) return;
        if (c.write && !(c.rows.length >= (batchN == null ? 1 : batchN))) return;
        if (!sm.ended && !c.write) return;
        out.push({
          id: 'summer:' + c.id + ':' + code + ':' + sm.schoolYear, school: code, // the school year is in the id: a hide of this summer's step does not hide next summer's
          text: 'Summer checklist for ' + code + ', step ' + (Rollover.STEPS.map(function (x) { return x.id; }).indexOf(c.id) + 1) + ' of ' + Rollover.STEPS.length + ': ' + c.expects.slice(0, 2).join(' ') + (c.expects.length > 2 ? ' (and ' + (c.expects.length - 2) + ' more in Management → Rollover, which an admin opens)' : '') +
            // m5: while the quiet window lasts the step cannot be run yet; say what clears the finding and when, instead of listing every device on its own
            (sm.ended ? '' : ' Nothing to do before ' + sm.to + ': the quiet window ends then, and an admin runs this step in Management → Rollover. This one finding stands for every device on its list until then.'),
          facts: 'An admin opens Management → Rollover to see this step for ' + code + '; Skip this year there hides this finding.'
        });
      });
    });
    return out;
  }
};
