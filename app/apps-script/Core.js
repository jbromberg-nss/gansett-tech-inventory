// Core: pure business logic. No Apps Script services, no I/O, no clock.
// Everything here takes plain values and returns plain values, so `node` tests
// can load this file into an empty context (app/test/core.test.js proves it).
//
// Apps Script shares one global scope across files, and google.script.run can
// call any top-level function whose name does not end in "_". Modules are
// therefore plain objects (`var Core = ...`), which the page cannot call.

var Core = (function () {
  var SCHOOLS = ['NES', 'NPS', 'NHS', 'CO', 'OOD'];
  // Each school's grades (K is 0), from the F1 class-year OUs: NES K-4, NPS 5-8, NHS 9-12.
  var GRADES = { NES: [0, 4], NPS: [5, 8], NHS: [9, 12] };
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

  // Students' emails end in their two-digit class year: ...33@nssk12.org -> 2033.
  function classYearFromEmail(email) {
    var m = /(\d\d)@([^@]+)$/.exec(String(email || '').toLowerCase());
    return m && m[2] === DOMAIN ? 2000 + Number(m[1]) : null;
  }

  // User role: 'student' if the email carries a class year, otherwise 'staff'.
  function userRole(email) {
    return classYearFromEmail(email) ? 'student' : 'staff';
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

  // The GAdmin OU the tool writes for a device, or null when the rule is not
  // settled yet (device roles other than "assigned": T14's OU table decides).
  //   device: { school, role }   person: { email, role, transition } or null
  //   oodOu (T26, the OOD_OU setting): '' leaves OOD students' devices where they
  //   are; 'class-year' uses /OOD/Students/<class year>; a path uses that one OU.
  function ouFor(device, person, oodOu) {
    if (device.role !== 'assigned' || !person) return null;
    if (person.role === 'staff') {
      // Provisional, from the T09 prototype; T14 owns the OU table.
      return device.school === 'CO' ? '/Central Office' : '/' + device.school + '/Faculty';
    }
    if (person.transition) return '/NPS/Students/Transition';
    var cy = classYearFromEmail(person.email);
    if (person.school === 'OOD') {
      if (!oodOu) return null;
      if (oodOu !== 'class-year') return /^\/OOD(\/[^\/]+)*$/.test(oodOu) ? oodOu : null;
      return cy ? '/OOD/Students/' + cy : null;
    }
    if (!cy || SCHOOLS.indexOf(person.school) < 0 || person.school === 'CO') return null;
    return '/' + person.school + '/Students/' + cy;
  }

  // GAdmin annotated user: "Max Chilton (6) 999123 mchilton33@nssk12.org", max 100
  // characters. Too long: first name becomes an initial, then the surname is cut.
  // The ID and email are never cut.
  function annotatedUser(person, limit) {
    if (!person) return '';
    limit = limit || 100;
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

  var ROLE_WORDS = {
    'assigned': 'Assigned', 'spare': 'Spare', 'library loaner': 'Library loaner',
    'repair loaner': 'Repair loaner', 'sub loaner': 'Sub loaner', 'lab station': 'Lab station',
    'kiosk': 'Kiosk', 'staff loaner': 'Staff loaner'
  };

  // GAdmin annotated location: "NPS (6th)", "CO (Staff)", or unassigned "NPS (Spare)".
  function annotatedLocation(device, person) {
    if (person) {
      var school = person.role === 'staff' ? device.school : person.school;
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
    return String(text)
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
      .replace(/"([^"\n]{0,300})"|\u201c([^\u201d\n]{0,300})\u201d|(^|[^A-Za-z0-9])'([^'\n]{0,300})'(?![A-Za-z0-9])/g, function (m, d, c, pre, s, at, all) {
        if (s === undefined) return shape(d !== undefined ? d : c);
        if (/\((reading|setting) $/.test(all.slice(0, at + pre.length)) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s)) return m;
        return pre + shape(s);
      })
      .replace(/\d{4,}/g, '[number]');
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
  function roomWhy(device, pdqRow) {
    if (device && ROOM_ROLES.indexOf(device.role) >= 0) return device.role;
    return pdqRow && isDesktopChassis(pdqRow.chassis) ? 'desktop' : '';
  }

  // A room as typed: trimmed, 60 characters at most; only spaces is blank.
  function cleanRoom(room) { return String(room == null ? '' : room).trim().slice(0, 60); }

  var api = {
    setDomain: function (d) { DOMAIN = String(d); api.DOMAIN = DOMAIN; },
    SCHOOLS: SCHOOLS, DOMAIN: DOMAIN, GRADES: GRADES,
    schoolYearEnd: schoolYearEnd, gradeNumber: gradeNumber,
    classYearFromGrade: classYearFromGrade, gradeFromClassYear: gradeFromClassYear,
    classYearFromEmail: classYearFromEmail, userRole: userRole,
    gradeTag: gradeTag, gradeOrdinal: gradeOrdinal, ouFor: ouFor,
    annotatedUser: annotatedUser, annotatedLocation: annotatedLocation,
    findRecords: findRecords, personToken: personToken, scrub: scrub, shape: shape,
    isFixtureSerial: isFixtureSerial, logBlocks: logBlocks, rowRuns: rowRuns,
    ROOM_ROLES: ROOM_ROLES, isDesktopChassis: isDesktopChassis, roomWhy: roomWhy, roomRequired: function (d, w) { return !!roomWhy(d, w); }, cleanRoom: cleanRoom
  };
  return api;
})();
