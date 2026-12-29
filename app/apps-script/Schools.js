// Schools: schools are data, not code (T57, T59; ADR-0005 rules 38, 45 and 51).
//
// Each school is one row of the master record's Schools tab: its code (permanent, the key in every record),
// its name, its staff OU, its student OU pattern, one OU for each role that has one (spare, library loaner,
// repair loaner, lab station, kiosk), and its usage-check switches. An OU box left blank means "leave the OU
// alone". An admin edits them on Management → Schools; nobody edits the tab by hand.
//
// With no rows in the tab the sample schools are used (Core.sampleSchools: made-up descriptions, no role OU
// set), so a fresh copy and the tests run. Each execution reads the schools once (Schools.begin(), which
// beginExecution_ in Gate.js calls first in every page call, trigger and doGet, through a 10-minute script
// cache of what the tab said) and hands the list to Core, which fills Core.SCHOOLS and answers Core.ouFor
// from it. The samples are for a tab with no rows; a READ that fails fails the call with a message instead
// (Store.readSettings), so no execution runs on samples because Sheets was slow (round 2 architecture review M2).
//
// T62 (the summer checklist) reads a school's OUs with Schools.ous(code): { code, name, staffOu, studentOu
// (a pattern with <class year> in it), roleOus: { spare, 'library loaner', ... } }, or null.

var SCHOOLS_TAB_ = 'Schools';
var SCHOOLS_CACHE_KEY_ = 'school-settings-v1';
var SCHOOLS_NOW_ = null; // this execution's schools

/**
 * A school as Management → Schools holds it: the Core fields plus its usage switches.
 * @typedef {{code: string, name: string, staffOu: string, studentOu: string, roleOus: Object<string, string>, usage: Object<string, boolean>}} SchoolRow
 */

var Schools = {
  CODE_MAX: 8, // the longest school code the Schools page takes (2 to 8 letters or digits); a device's school value is limited by the same number
  // The Schools tab column holding each role's OU.
  ROLE_COLUMNS: { 'spare': 'spareOu', 'library loaner': 'libraryLoanerOu', 'repair loaner': 'repairLoanerOu', 'lab station': 'labStationOu', 'kiosk': 'kioskOu' },

  cache: function () {
    try { return typeof CacheService !== 'undefined' ? CacheService.getScriptCache() : null; } catch (e) { return null; }
  },

  /** @param {Object} row a Schools tab row as an object @return {SchoolRow} */
  fromRow: function (row) {
    // A Usage or Ranges cell that cannot be read reads as nothing set, but its text is kept (badUsage, badRanges) so that a save of
    // something else writes it back as it was; only setting that school's own switches or ranges replaces it (review L6).
    var usage = {}, badUsage = '', badRanges = '';
    try { usage = JSON.parse(row.usage || '{}') || {}; if (typeof usage !== 'object') throw new Error('not an object'); } catch (e) { usage = {}; badUsage = String(row.usage || ''); }
    var s = Core.cleanSchool({ code: row.code, name: row.name, staffOu: row.staffOu, studentOu: row.studentOu, roleOus: {},
      iiqLocation: row.iiqLocation, hostPrefix: row.hostPrefix, transitionOu: row.transitionOu, lowestDeviceGrade: row.lowestDeviceGrade });
    Core.ROLE_OU_ROLES.forEach(function (r) { s.roleOus[r] = String(row[Schools.ROLE_COLUMNS[r]] || '').trim(); });
    s.usage = usage;
    var ranges = {};
    try { ranges = JSON.parse(row.ranges || '{}') || {}; if (typeof ranges !== 'object') throw new Error('not an object'); } catch (e) { ranges = {}; badRanges = String(row.ranges || ''); }
    var cleaned = Core.cleanSchool({ ranges: ranges }).ranges; // T72: a copy set up before the column reads as no range
    if (cleaned) s.ranges = cleaned;
    if (badUsage) s.badUsage = badUsage;
    if (badRanges) s.badRanges = badRanges;
    return s;
  },

  /** @param {SchoolRow} s @return {Object} a record for Schema.toRow('Schools', ...) */
  toRecord: function (s) {
    var rec = { code: s.code, name: s.name, staffOu: s.staffOu, studentOu: s.studentOu, usage: Object.keys(s.usage || {}).length ? JSON.stringify(s.usage) : s.badUsage || '',
      iiqLocation: s.iiqLocation || '', hostPrefix: s.hostPrefix || '', transitionOu: s.transitionOu || '', lowestDeviceGrade: s.lowestDeviceGrade || '' };
    Core.ROLE_OU_ROLES.forEach(function (r) { rec[Schools.ROLE_COLUMNS[r]] = s.roleOus[r] || ''; });
    var ranges = {};
    Core.NUMBER_RANGE_ROLES.forEach(function (r) { if (s.ranges && s.ranges[r]) ranges[r] = s.ranges[r].from + '-' + s.ranges[r].to; });
    rec.ranges = Object.keys(ranges).length ? JSON.stringify(ranges) : s.badRanges || '';
    return rec;
  },

  /**
   * The schools with no rows in the tab: Core's sample schools, each with the usage switches the AUDIT_USAGE
   * setting held before schools became data (T58), so a copy set up before this keeps its switches.
   * @return {SchoolRow[]}
   */
  sample: function () {
    var legacy = {};
    try { legacy = JSON.parse(Settings.get('AUDIT_USAGE') || '{}') || {}; } catch (e) { legacy = {}; }
    return Core.sampleSchools().map(function (s) { s.usage = legacy[s.code] || {}; return s; });
  },

  /** What a school added today starts with: the student OU pattern under its own Students OU, nothing else. @return {SchoolRow} */
  blank: function (code, name) {
    return { code: code, name: name || '', staffOu: '', studentOu: '/' + code + '/Students/' + Core.CLASS_YEAR_TOKEN,
      roleOus: Core.cleanSchool({}).roleOus, usage: {}, iiqLocation: '', hostPrefix: '', transitionOu: '', lowestDeviceGrade: '' };
  },

  /** What one school's settings are before an admin changes them: its sample row, or a new school's blank row. @return {SchoolRow} */
  defaultFor: function (code, name) {
    var hit = Schools.sample().filter(function (s) { return s.code === code; })[0];
    if (hit) { hit.usage = {}; return hit; }
    return Schools.blank(code, name);
  },

  /** @return {{list: SchoolRow[], source: string, problems: string[]}} source is 'tab' once the Schools tab has rows, else 'sample'. A tab that cannot be read fails the call. */
  get: function () {
    if (SCHOOLS_NOW_) return SCHOOLS_NOW_;
    var cache = Schools.cache();
    var hit = null;
    try { hit = cache && cache.get(SCHOOLS_CACHE_KEY_); } catch (e) { hit = null; } // a cache that errors is no reason to stop: the tab is read instead
    if (hit) {
      try { return (SCHOOLS_NOW_ = JSON.parse(hit)); } catch (e) { /* read it again */ }
    }
    var out = Store.readSettings('Schools settings', 'Schools.get', Schools.readTab_);
    if (cache && out.source === 'tab') { try { cache.put(SCHOOLS_CACHE_KEY_, JSON.stringify(out), 600); } catch (e) { /* the next execution reads the tab */ } } // never the samples: the tab may be filled in a minute
    return (SCHOOLS_NOW_ = out);
  },

  // The one plain message a copy on the real services gives while Management → Schools is empty (its schools would be the made-up samples).
  FILL_FIRST: 'This copy runs on the real Google Admin, but Management \u2192 Schools is empty, so it would use made-up schools. Fill in Management \u2192 Schools first.',

  /**
   * Samples are only for a copy whose services are the fakes. A copy on the real services with no schools of its own writes nothing to
   * Google Admin and does not fill the record (imports, the nightly copies): each asks this first.
   * @return {string} '' when the copy may go ahead, else Schools.FILL_FIRST
   */
  refusal: function () {
    return Settings.servicesMode() === 'real' && Schools.get().source === 'sample' ? Schools.FILL_FIRST : '';
  },

  /** One read of the tab: { list, source, problems }. Throws what the Sheet throws. */
  readTab_: function () {
    var out = { list: Schools.sample(), source: 'sample', problems: [] };
    var tab = Store.book().getSheetByName(SCHOOLS_TAB_);
    // By the names in the tab's own header: a copy that has not been through setupSheet since a column was added (or whose
    // columns are in another order) still reads each setting from its own column, and the page says what is off.
    var found = tab ? Schema.byHeader('Schools', tab.getDataRange().getValues()) : null;
    var rows = found ? found.rows : [];
    if (rows.some(function (r) { return r.code.trim(); })) {
      var problem = Schema.headerProblem('Schools', found);
      if (problem) out.problems.push(problem);
      var seen = {}, list = [];
      rows.forEach(function (r) {
        var s = Schools.fromRow(r);
        if (!s.code) return;
        if (seen[s.code]) { out.problems.push('The Schools tab lists ' + s.code + ' twice, so only its first row is used.'); return; }
        if (s.badRanges) out.problems.push(s.code + '\u2019s Ranges cell in the Schools tab cannot be read, so it has no number range for now. It is left as it is when you save; set its ranges here to replace it.');
        if (s.badUsage) out.problems.push(s.code + '\u2019s Usage cell in the Schools tab cannot be read, so its usage checks run as they start. It is left as it is when you save; change one of its usage checks here and save to replace it.');
        seen[s.code] = true;
        list.push(s);
      });
      if (list.length) { out.list = list; out.source = 'tab'; } else out.problems.push('The Schools tab has no usable row, so the sample schools are used.');
    }
    return out;
  },

  /** At the start of every execution: read the schools afresh and give them to Core. */
  begin: function () {
    SCHOOLS_NOW_ = null;
    Core.setSchools(Schools.get().list);
  },

  forget: function () {
    SCHOOLS_NOW_ = null;
    var c = Schools.cache();
    if (c) c.remove(SCHOOLS_CACHE_KEY_);
  },

  /** @return {SchoolRow[]} this execution's schools */
  list: function () { return Schools.get().list; },

  /**
   * One school's OUs for anything that needs them (T62's summer checklist reads this): its staff OU, its student
   * OU pattern and its role OUs. A blank value means the tool leaves that OU alone.
   * @param {string} code @return {{code: string, name: string, staffOu: string, studentOu: string, roleOus: Object<string, string>}|null}
   */
  ous: function (code) { return Core.schoolOus(Schools.list(), code); },

  // --- validation ---------------------------------------------------------------------

  /** An OU path as stored: blank, or /Parent/Child with no trailing or doubled slash. Throws a UserError naming the box. */
  cleanOu: function (label, v, isPattern) {
    v = String(v == null ? '' : v).trim();
    if (!v) return '';
    var bare = v.split(Core.CLASS_YEAR_TOKEN).join('');
    var tokens = v.split(Core.CLASS_YEAR_TOKEN).length - 1;
    if (v.length > 200 || !/^\/[^\/]/.test(v) || /\/$/.test(v) || /\/\//.test(v) || /[\u0000-\u001f]/.test(v) || /[<>]/.test(bare) || tokens > (isPattern ? 1 : 0)) {
      throw Debug.userError(label + ' is an OU path in Google Admin such as /Parent/Child' + (isPattern ? ' (with ' + Core.CLASS_YEAR_TOKEN + ' where the year goes, once)' : '') + ', or blank to leave the OU alone.');
    }
    return v;
  },

  /**
   * The schools a save would leave, refused whole on nonsense. `list` names every school to keep: the ones
   * missing from it are retired (refused while they hold anything), the new ones are added, and the order is
   * the saved order with new schools last. A field left out of a school keeps its value.
   * T73 (rule 68): opts.deletedTo names the school the deleted-device rows of a retired school go to (one code for every
   * retired school, or { RETIRED: 'TARGET' } for each); a retired school that holds deleted devices is refused without it.
   * Live devices and technicians still block (rule 45).
   * @param {Object[]} list @param {{deletedTo: (string|Object<string, string>)}=} opts @return {SchoolRow[]}
   */
  proposed: function (list, opts) {
    if (!Array.isArray(list) || !list.length) throw Debug.userError('Keep at least one school.');
    var cur = Schools.get().list, byCode = {}, given = {};
    cur.forEach(function (s) { byCode[s.code] = s; });
    // A code the record does not hold yet was typed: a message names it as "the new school", never by its letters.
    var tag = function (code) { return byCode[code] ? code : 'The new school'; };
    list.forEach(function (item) {
      var code = String(item && item.code || '').trim().toUpperCase();
      if (given[code]) throw Debug.userError('Two of the schools have the same code.');
      given[code] = item;
    });
    var next = [];
    cur.concat(list.map(function (i) { return Schools.blank(String(i && i.code || '').trim().toUpperCase()); }).filter(function (b) { return !byCode[b.code]; }))
      .forEach(function (base) {
        var item = given[base.code];
        if (!item) return; // retired: checked below
        var isNew = !byCode[base.code];
        if (isNew && !/^[A-Z][A-Z0-9]{1,7}$/.test(base.code)) throw Debug.userError('A school code is 2 to 8 capital letters or digits, starting with a letter. It cannot be changed later.'); // Schools.CODE_MAX
        var s = JSON.parse(JSON.stringify(base));
        if (item.name !== undefined) s.name = String(item.name == null ? '' : item.name).trim();
        if (!s.name || s.name.length > 60) throw Debug.userError(tag(base.code) + ': give the school a name of up to 60 characters.');
        if (item.staffOu !== undefined) s.staffOu = Schools.cleanOu(tag(base.code) + ' staff OU', item.staffOu, false);
        if (item.studentOu !== undefined) s.studentOu = Schools.cleanOu(tag(base.code) + ' student OU pattern', item.studentOu, true);
        Core.ROLE_OU_ROLES.forEach(function (r) {
          if (item.roleOus && item.roleOus[r] !== undefined) s.roleOus[r] = Schools.cleanOu(tag(base.code) + ' ' + r + ' OU', item.roleOus[r], false);
        });
        if (item.iiqLocation !== undefined) s.iiqLocation = Schools.cleanText(tag(base.code) + ' IIQ location name', item.iiqLocation, 100);
        if (item.hostPrefix !== undefined) s.hostPrefix = Schools.cleanPrefix(tag(base.code), item.hostPrefix);
        if (item.transitionOu !== undefined) s.transitionOu = Schools.cleanOu(tag(base.code) + ' Transition OU', item.transitionOu, false);
        if (item.lowestDeviceGrade !== undefined) s.lowestDeviceGrade = Schools.cleanGrade(tag(base.code), item.lowestDeviceGrade);
        // The usage-check switches (rule 42): { 'check:role': on } for the ones the page sends; the rest keep their value.
        if (item.usageOn && typeof item.usageOn === 'object') s.usage = Audit.usageStored(s.usage, item.usageOn); // the page sends the grid as shown (all at their start values for a cell it could not read): that leaves the cell alone
        // The number ranges (T72, rule 65): { role: { from, to } } for the roles the page sends; the rest keep theirs.
        if (item.ranges && typeof item.ranges === 'object') s.ranges = Schools.cleanRanges(tag(base.code), item.ranges, s.ranges);
        next.push(s);
      });
    Schools.checkNames_(next, tag);
    cur.forEach(function (s) {
      if (given[s.code]) return;
      var h = Schools.holds(s.code), parts = [], to = Schools.deletedTarget_(opts, s.code);
      if (h.devices) parts.push(Schools.count_(h.devices, 'device'));
      if (h.techs.length) parts.push(Schools.count_(h.techs.length, 'technician') + ' with it as a home school');
      if (parts.length) {
        throw Debug.userError(s.code + ' still holds ' + parts.join(', ') + ', so it cannot be retired. Move or delete the devices in Management → Bulk actions and change the technicians’ home schools in Management → Technicians first.');
      }
      // Deleted devices do not block: their rows go to a school the admin names (T73, rule 68).
      if (!h.deleted) return;
      if (!to) throw Debug.userError(s.code + ' still holds ' + Schools.count_(h.deleted, 'deleted device') + ', so it cannot be retired yet. Say which school its deleted devices go to.');
      if (!byCode[to] && !given[to]) throw Debug.userError('The school you named is not a school. Say which school ' + s.code + '’s deleted devices go to.');
      if (!given[to]) throw Debug.userError(to + ' is being retired, so ' + s.code + '’s deleted devices cannot go there. Name another school than the one being retired.');
    });
    return next;
  },

  /**
   * The lowest grade with its own device, as the page sent it (rule 74): a grade from 1 to 12, or blank (K and 0 too) for every grade.
   * @param {string} code @param {*} v @return {string} '1' to '12', or '' for every grade
   */
  cleanGrade: function (code, v) {
    var g = Core.parseDeviceGrade(v);
    if (g === null) throw Debug.userError(code + ' lowest grade with its own device: type a grade from 1 to 12, or leave it blank when every grade has one.');
    return g;
  },

  /** The school the deleted devices of a retired school go to, as the page named it ('' when it did not). */
  deletedTarget_: function (opts, code) {
    var t = opts && opts.deletedTo;
    if (t && typeof t === 'object') t = t[code];
    return String(t || '').trim().toUpperCase();
  },

  /**
   * T73 (rule 68): the deleted-device rows a save moves, school by school. Only for schools the list retires; nothing else.
   * @param {SchoolRow[]} next the schools Schools.proposed gave @param {{deletedTo: (string|Object<string, string>)}=} opts
   * @return {{from: string, to: string, count: number, rows: Object[]}[]}
   */
  deletedMoves: function (next, opts) {
    var kept = {}, by = {};
    next.forEach(function (s) { kept[s.code] = true; });
    Store.read('Deleted_Devices').forEach(function (r) {
      if (!r.school || kept[r.school] || !Schools.deletedTarget_(opts, r.school)) return;
      (by[r.school] = by[r.school] || []).push(r);
    });
    return Object.keys(by).map(function (code) { return { from: code, to: Schools.deletedTarget_(opts, code), count: by[code].length, rows: by[code] }; });
  },

  count_: function (n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); },

  /**
   * T72: a school's number ranges after the page sent some: a role with both boxes blank loses its range, one with both
   * filled gets it, and any other mix is refused naming the school and role. Roles the page does not name keep theirs.
   * @param {string} code @param {Object<string, {from: *, to: *}>} given @param {Object<string, {from: number, to: number}>=} current
   * @return {Object<string, {from: number, to: number}>}
   */
  cleanRanges: function (code, given, current) {
    var out = Object.assign({}, current || {});
    Object.keys(given).forEach(function (role) {
      if (Core.NUMBER_RANGE_ROLES.indexOf(role) < 0) throw Debug.userError('Only lab stations, library loaners and repair loaners have a number range.');
      var g = given[role] || {}, label = code + ' ' + role + ': ';
      var a = String(g.from == null ? '' : g.from).trim(), b = String(g.to == null ? '' : g.to).trim();
      if (!a && !b) { delete out[role]; return; }
      if (!a || !b) throw Debug.userError(label + 'give both the first and the last number, or leave both blank.');
      if (!/^\d{1,4}$/.test(a) || !/^\d{1,4}$/.test(b) || Number(a) < 1 || Number(b) < 1 || Number(a) > Core.RANGE_MAX || Number(b) > Core.RANGE_MAX) {
        throw Debug.userError(label + 'numbers are whole numbers from 1 to ' + Core.RANGE_MAX + '.');
      }
      if (Number(a) > Number(b)) throw Debug.userError(label + 'the first number cannot be above the last.');
      out[role] = { from: Number(a), to: Number(b) };
    });
    return out;
  },

  /** A school's range for a role in words for a Log line: "S1 to S24", or "no range". */
  rangeWords_: function (s, role) { return s.ranges && s.ranges[role] ? Plan.rangeText(role, s.ranges[role]) : 'no range'; },

  /** One line of free text as stored: trimmed, no control characters, at most `max` characters. */
  cleanText: function (label, v, max) {
    v = String(v == null ? '' : v).trim();
    if (v.length > max || /[\u0000-\u001f]/.test(v)) throw Debug.userError(label + ' is one line of up to ' + max + ' characters, or blank.');
    return v;
  },

  /** A hostname prefix as stored: letters, digits, dashes and underscores, up to 12, or blank (no prefix). */
  cleanPrefix: function (code, v) {
    v = String(v == null ? '' : v).trim();
    if (v && !/^[A-Za-z0-9_-]{1,12}$/.test(v)) throw Debug.userError(code + ' hostname prefix is up to 12 letters, digits, dashes or underscores (what its Windows hostnames start with), or blank.');
    return v;
  },

  /** No two schools may share an IIQ location name or a hostname prefix: each would be one school to another system. */
  checkNames_: function (list, tag) {
    tag = tag || function (c) { return c; };
    [['iiqLocation', 'IIQ location name', function (v) { return v.toLowerCase(); }], ['hostPrefix', 'hostname prefix', function (v) { return v.toUpperCase(); }]].forEach(function (k) {
      var seen = {};
      list.forEach(function (s) {
        var v = String(s[k[0]] || '').trim();
        if (!v) return;
        var key = k[2](v);
        if (seen[key]) throw Debug.userError('The ' + k[1] + ' of ' + tag(seen[key]) + ' is the same as the one of ' + tag(s.code) + '. Each school needs its own.');
        seen[key] = s.code;
      });
    });
  },

  /** What a school still holds: devices, deleted devices and technicians whose home school it is (rule 45). */
  holds: function (code) {
    return {
      code: code,
      devices: Store.read('Devices').filter(function (d) { return d.school === code; }).length,
      deleted: Store.read('Deleted_Devices').filter(function (d) { return d.school === code; }).length,
      techs: Store.read('Techs').filter(function (t) { return t.homeSchools.split(/\s+/).indexOf(code) >= 0; }).map(function (t) { return t.email; })
    };
  },

  // --- what a save changes ---------------------------------------------------------------

  shown_: function (v) { return v === '' || v == null ? '(blank)' : String(v); },

  /** The differences between two lists, one per setting, in plain words. @return {{code: string, key: string, label: string, old: string, 'new': string}[]} */
  changes: function (a, b) {
    var out = [], was = {}, now = {};
    a.forEach(function (s) { was[s.code] = s; });
    b.forEach(function (s) { now[s.code] = s; });
    function add(code, key, label, o, n) { if (o !== n) out.push({ code: code, key: key, label: label, old: o, 'new': n }); }
    a.forEach(function (s) { if (!now[s.code]) add(s.code, 'school', s.code + ' school', s.name, ''); });
    b.forEach(function (s) {
      var o = was[s.code];
      if (!o) { add(s.code, 'school', s.code + ' school', '', s.name); return; }
      add(s.code, 'name', s.code + ' name', o.name, s.name);
      add(s.code, 'staffOu', s.code + ' staff OU', o.staffOu, s.staffOu);
      add(s.code, 'studentOu', s.code + ' student OU pattern', o.studentOu, s.studentOu);
      add(s.code, 'iiqLocation', s.code + ' IIQ location name', o.iiqLocation || '', s.iiqLocation || '');
      add(s.code, 'hostPrefix', s.code + ' hostname prefix', o.hostPrefix || '', s.hostPrefix || '');
      add(s.code, 'transitionOu', s.code + ' Transition OU', o.transitionOu || '', s.transitionOu || '');
      add(s.code, 'lowestDeviceGrade', s.code + ' lowest grade with its own device', o.lowestDeviceGrade || '(every grade)', s.lowestDeviceGrade || '(every grade)');
      Core.ROLE_OU_ROLES.forEach(function (r) { add(s.code, 'role:' + r, s.code + ' ' + r + ' OU', o.roleOus[r], s.roleOus[r]); });
      Core.NUMBER_RANGE_ROLES.forEach(function (r) { add(s.code, 'range:' + r, s.code + ' ' + r + ' number range', Schools.rangeWords_(o, r), Schools.rangeWords_(s, r)); });
      // Usage-check switches, as on or off in words ("NPS library loaner Unused: off" → "on").
      var gridWas = Audit.usageGrid(s.code, o.usage), gridNow = Audit.usageGrid(s.code, s.usage);
      Object.keys(gridNow).forEach(function (k) {
        var p = k.split(':');
        add(s.code, 'usage:' + k, s.code + ' ' + p[1] + ' ' + Audit.USAGE_WORDS[p[0]], gridWas[k] ? 'on' : 'off', gridNow[k] ? 'on' : 'off');
      });
    });
    return out;
  },

  // --- reading and writing the tab -----------------------------------------------------------

  /** Puts a list into a change (a transaction, or a plain { updates, deletes, appends }): update the rows there, delete the rest, append the new. */
  write_: function (change, list) {
    var book = Store.book();
    if (!book.getSheetByName(SCHOOLS_TAB_)) Store.ensureStructure();
    var rows = Store.read(SCHOOLS_TAB_).filter(function (r) { return r.code; });
    var byCode = {};
    rows.forEach(function (r) { byCode[r.code] = r; });
    var keep = {};
    list.forEach(function (s) {
      var rec = Schools.toRecord(s);
      keep[s.code] = true;
      if (byCode[s.code]) change.updates.push({ tab: SCHOOLS_TAB_, row: byCode[s.code]._row, record: rec });
      else change.appends.push({ tab: SCHOOLS_TAB_, record: rec });
    });
    rows.forEach(function (r) { if (!keep[r.code]) change.deletes.push({ tab: SCHOOLS_TAB_, row: r._row }); });
  },

  /** Fills the tab with these schools (the test copy's set-up, the tests and the preview), under the lock. @param {Object[]} list */
  writeTab: function (list) {
    var full = list.map(function (s) {
      var d = Schools.defaultFor(s.code, s.name);
      var o = JSON.parse(JSON.stringify(d));
      ['name', 'staffOu', 'studentOu', 'iiqLocation', 'hostPrefix', 'transitionOu', 'lowestDeviceGrade'].forEach(function (k) { if (s[k] !== undefined) o[k] = String(s[k]); });
      Core.ROLE_OU_ROLES.forEach(function (r) { if (s.roleOus && s.roleOus[r] !== undefined) o.roleOus[r] = String(s.roleOus[r]); });
      if (s.usage) o.usage = s.usage;
      if (s.ranges) { var rg = Core.cleanSchool({ ranges: s.ranges }).ranges; if (rg) o.ranges = rg; else delete o.ranges; }
      return o;
    });
    Store.withLock(function () {
      var change = { updates: [], deletes: [], appends: [] };
      Schools.write_(change, full);
      Store.commit(change);
    });
    Schools.forget();
    Schools.begin();
  },

  // --- Management → Schools ----------------------------------------------------------------

  /** Every Google Admin OU path the last nightly read saw (empty until it has run). @return {Object<string, boolean>} */
  knownOus_: function () {
    var out = {};
    try { Store.read('OU_Copy').forEach(function (o) { out[o.path] = true; }); } catch (e) { /* no copy yet */ }
    return out;
  },

  // --- are the schools' OUs in Google Admin? (review 4, M3) ---------------------------------------------------------------------
  // A typed OU is only a text until Google Admin is asked. Every OU the Schools tab names is held against the list of Google Admin's OUs:
  // after every OU copy (the check Copies runs; Status and Audit show its answer, worked out from the copy as it stands), and on demand from
  // Management → Schools, which reads the list live, so the first typing can be checked before any copy has run.

  /**
   * Every OU the schools name, with what it is for. A student pattern counts by the part before the class year (the OU the class-year OUs sit in).
   * @param {SchoolRow[]} list @return {{code: string, label: string, path: string}[]}
   */
  ousNamed_: function (list) {
    var out = [];
    list.forEach(function (s) {
      var add = function (label, path) { path = String(path || '').trim(); if (path) out.push({ code: s.code, label: s.code + ' ' + label, path: path }); };
      add('staff OU', s.staffOu);
      var pat = String(s.studentOu || ''), at = pat.indexOf(Core.CLASS_YEAR_TOKEN);
      add('student OU' + (at >= 0 ? 's' : ''), at >= 0 ? pat.slice(0, at).replace(/\/+$/, '') : pat);
      add('Transition OU', s.transitionOu);
      Core.ROLE_OU_ROLES.forEach(function (r) { add(r + ' OU', (s.roleOus || {})[r]); });
    });
    return out;
  },

  /**
   * What is wrong with the OUs the schools name, against a list of Google Admin's OU paths. One entry for each OU that: does not exist (when it
   * differs from one that does only in capitals or spaces, that one is named as the one probably meant), or sits under another school's own
   * OU (its top level is another school's code or name).
   * @param {SchoolRow[]} list @param {string[]} paths every OU path in Google Admin
   * @return {{code: string, label: string, path: string, kind: string, suggest: string, other: string, text: string}[]} kind: 'missing', 'case' (differs only in capitals or spaces) or 'other' (exists, under another school)
   */
  checkOus: function (list, paths) {
    var norm = function (p) { return String(p).toLowerCase().replace(/\s+/g, ''); };
    var have = {}, loose = {};
    paths.forEach(function (p) { have[p] = true; (loose[norm(p)] = loose[norm(p)] || []).push(p); });
    var out = [];
    Schools.ousNamed_(list).forEach(function (n) {
      var top = n.path.split('/')[1] || '', t = top.trim().toLowerCase(), other = '';
      list.forEach(function (s) {
        if (!other && s.code !== n.code && t && (String(s.code).toLowerCase() === t || String(s.name).trim().toLowerCase() === t)) other = s.code;
      });
      var mine = list.filter(function (s) { return s.code === n.code; })[0];
      if (mine && (String(mine.code).toLowerCase() === t || String(mine.name).trim().toLowerCase() === t)) other = '';
      var kind = '', suggest = '', text = '';
      if (!have[n.path]) {
        var near = (loose[norm(n.path)] || []).slice().sort();
        if (near.length) { kind = 'case'; suggest = near[0]; text = n.label + ' \u201c' + n.path + '\u201d is not an OU in Google Admin. It differs only in capitals or spaces from \u201c' + suggest + '\u201d: probably that one.'; }
        else { kind = 'missing'; text = n.label + ' \u201c' + n.path + '\u201d is not an OU in Google Admin.'; }
        if (other) text += ' It also sits under ' + other + ', another school.';
      } else if (other) {
        kind = 'other';
        text = n.label + ' \u201c' + n.path + '\u201d sits under ' + other + ', another school. An OU of one school belongs under that school\u2019s own OUs.';
      }
      if (kind) out.push({ code: n.code, label: n.label, path: n.path, kind: kind, suggest: suggest, other: other, text: text });
    });
    return out;
  },

  /** Every OU path the last OU copy holds. @return {string[]} empty until a copy has run */
  copiedOus_: function () {
    try { return Store.read('OU_Copy').map(function (o) { return o.path; }); } catch (e) { return []; }
  },

  /**
   * The check on the OU copy as it stands (Status and Audit; the copy runs it itself after it has written the list).
   * @return {{checked: boolean, ous: number, problems: Object[]}} checked: false while no OU copy has run, or no school names an OU
   */
  ouCheck: function () {
    var paths = Schools.copiedOus_(), list = Schools.get().source === 'tab' ? Schools.list() : [];
    if (!paths.length || !list.length) return { checked: false, ous: paths.length, problems: [] };
    return { checked: true, ous: paths.length, problems: Schools.checkOus(list, paths) };
  },

  /**
   * "Check now" on Management → Schools: the same check against Google Admin's OU list read now, for the settings on the page (a draft that
   * is not saved yet; omitted: the saved ones). Reads Google Admin, writes nothing, so it works before any copy has run.
   * @param {Object[]=} list the page's schools (as for previewSchools) @return {{ous: number, problems: Object[], named: number}}
   */
  checkNow: function (list) {
    var next = list && list.length ? Schools.proposed(list) : Schools.list();
    var res = Services.gadmin().listOrgUnits({ orgUnitPath: '/', type: 'all' });
    var paths = (res.organizationUnits || []).map(function (o) { return o.orgUnitPath; });
    if (!paths.length) throw Debug.userError('Google Admin answered with no OUs at all, so there is nothing to check against. Check the tool account\u2019s role (Management \u2192 Status \u2192 Test connections).');
    return { ous: paths.length, named: Schools.ousNamed_(next).length, problems: Schools.checkOus(next, paths) };
  },

  /** What a copy set up before the IIQ location, hostname prefix and Transition OU settings is still missing (T70): blank means off. */
  hints_: function (d) {
    var out = [];
    if (d.source !== 'tab') return out;
    if (!d.list.some(function (s) { return s.iiqLocation; })) out.push('No school has an IIQ location name, so IIQ\u2019s school for a person is not read: their school comes from the OU they sit in.');
    if (!d.list.some(function (s) { return s.hostPrefix; })) out.push('No school has a hostname prefix, so Audit cannot tell which school a Windows laptop\u2019s name belongs to.');
    if (!d.list.some(function (s) { return s.transitionOu; })) out.push('No school has a Transition OU, so Transition Academy students are recognised only by an OU named Transition. Set the school\u2019s Transition OU so the summer steps leave those students\u2019 devices alone.');
    return out;
  },

  /** What Management → Schools shows. */
  state: function () {
    var d = Schools.get();
    return {
      source: d.source, problems: d.problems.concat(Schools.hints_(d)), tab: SCHOOLS_TAB_, roles: Core.ROLE_OU_ROLES, token: Core.CLASS_YEAR_TOKEN,
      usageChecks: Audit.usageChecks(), numberRoles: Core.NUMBER_RANGE_ROLES, rangeMax: Core.RANGE_MAX,
      numberPrefixes: Core.NUMBER_RANGE_ROLES.reduce(function (o, r) { o[r] = Plan.prefixOf(r); return o; }, {}),
      schools: d.list.map(function (s) {
        // usageOn: every usage switch as it is now; the page edits it and sends it back. Central Office and out-of-district have no grid.
        var shown = Object.assign({}, s, { dflt: Schools.defaultFor(s.code, s.name), usageOn: Audit.usageGrid(s.code, s.usage), usageShown: s.code !== 'CO' && s.code !== 'OOD',
          ranges: s.ranges || {} });
        delete shown.badUsage; delete shown.badRanges; // the unreadable cell text stays on the server
        return shown;
      })
    };
  },

  /**
   * What saving would change, before it is saved: each changed setting, the Chromebooks that already sit
   * somewhere else than a changed role OU (nothing moves by saving: a role change, or Audit's Fix, moves a
   * device), and OUs the last nightly read did not see in Google Admin.
   */
  preview: function (tech, list, opts) {
    var cur = Schools.get(), next = Schools.proposed(list, opts);
    var ch = Schools.changes(cur.list, next);
    var known = Schools.knownOus_(), haveKnown = Object.keys(known).length > 0;
    var copies = Views.byKey(Store.read('GAdmin_Copy'), 'serial');
    var devices = Store.read('Devices');
    var unknown = [], effects = [];
    ch.forEach(function (c) {
      var m = /^role:(.+)$/.exec(c.key);
      if (c['new'] && (c.key === 'staffOu' || m) && haveKnown && !known[c['new']] && unknown.indexOf(c['new']) < 0) unknown.push(c['new']);
      if (!m || !c['new']) return;
      var out = devices.filter(function (d) { return d.school === c.code && d.role === m[1] && copies[d.serial] && copies[d.serial].orgUnit && copies[d.serial].orgUnit !== c['new']; }).length;
      if (out) effects.push({ code: c.code, role: m[1], count: out, ou: c['new'] });
    });
    // T72: for each new or changed number range, how many of its numbers no device holds now (Audit lists them as Missing numbers).
    var ranges = [];
    ch.forEach(function (c) {
      var m = /^range:(.+)$/.exec(c.key), sc = m && next.filter(function (x) { return x.code === c.code; })[0], g = sc && sc.ranges && sc.ranges[m[1]];
      if (!g) return;
      var gone = Plan.missingNumbers(m[1], c.code, devices, g);
      ranges.push({ code: c.code, role: m[1], text: Plan.rangeText(m[1], g), missing: gone.length, sample: gone.slice(0, 8) });
    });
    var moves = Schools.deletedMoves(next, opts).map(function (m) { return { from: m.from, to: m.to, count: m.count }; });
    return { changes: ch, creates: cur.source !== 'tab', tab: SCHOOLS_TAB_, effects: effects, unknownOus: unknown, ouProblems: haveKnown ? Schools.checkOus(next, Object.keys(known)) : [], roles: Core.ROLE_OU_ROLES, ranges: ranges, deletedMoves: moves };
  },

  /** Saves the schools: the Schools tab, and one Log transaction with one line per changed setting. @return {Object} the state */
  save: function (tech, list, opts) {
    // Everything that reads the record to plan the save is read inside the lock, as Actions.run does: the rows a retire moves
    // are written by row number, and another technician's undelete or Add between the read and the write would shift them
    // or fill the school being retired (review H2).
    var saved = Store.withLock(function () {
      Schools.forget(); // the settings as the tab holds them now, not as this execution first read them
      var cur = Schools.get(), next = Schools.proposed(list, opts);
      var ch = Schools.changes(cur.list, next);
      if (!ch.length && cur.source === 'tab') return false;
      var tx = Store.tx(tech.email, 'School settings');
      if (cur.source !== 'tab') tx.log({ system: 'Setting', field: 'school setting', old: '', 'new': 'Filled in the Schools tab of the master record' });
      ch.forEach(function (c) { tx.log({ system: 'Setting', field: 'school setting', old: c.label + ': ' + Schools.shown_(c.old), 'new': c.label + ': ' + Schools.shown_(c['new']) }); });
      // T73 (rule 68): a retired school's deleted-device rows go to the school the admin named, in this same transaction;
      // the row keeps no user, room or number (rule 7), one Record line says where each went, and its Last_Known says where it was.
      Schools.deletedMoves(next, opts).forEach(function (m) {
        m.rows.forEach(function (r) {
          var moved = Actions.copy(r);
          moved.school = m.to;
          moved.lastKnown = Actions.withSchoolNote(r.lastKnown, m.from, m.to);
          tx.update('Deleted_Devices', r._row, moved);
          tx.log({ serial: r.serial, system: 'Record', field: 'school', old: m.from, 'new': m.to });
        });
      });
      Schools.write_(tx, next);
      tx.schoolCodes = next.map(function (s) { return s.code; }); // rule 6: the moved rows are checked against the schools this save leaves (a school added in it counts)
      Store.commit(tx);
      return true;
    });
    if (!saved) return Schools.state();
    Schools.forget();
    Schools.begin();
    return Schools.state();
  }
};
