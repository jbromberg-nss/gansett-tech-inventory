// Management → Import (T28, T53, T55): a short wizard with four import types.
//
//   devices       new devices from a pasted CSV, a file picked on this computer, or a file in
//                 the tech-inventory-imports folder in Drive (T28).
//   assignments   who has which device, with an optional first Action column (ImportAssign.js, T55).
//   students      a roster compare against People: nothing is written (ImportRoster.js, T53,
//   staff         ADR-0005 rules 3 and 27).
//
// Every type is read into a review first: each row, each conflict. A row with a problem is fixed on
// the page or explicitly skipped; the import runs only when none is left (rule 28). The page keeps
// the admin's decisions as `choices` and asks again, so the server is the only place that decides
// what a decision means: { "<line>": { skip, school, role, room, number, warrantyEnd, mac, person,
// noUser, action, undelete, keep, ok: { <key>: true } } }.
//
// One import is one transaction with one Undo, copied around as every bulk action is (T42).
//
// Defaults chosen here (T28 still open; each is one place below): school and role are required (a
// blank one is asked for on the review page, T46); a room is required for a kiosk, equipment and a
// desktop; a serial already in the record is skipped, not updated (the assignments type changes who
// has it); an assigned user's email makes the device theirs; at most 300 rows a run (GAdmin is
// checked per device inside 6 minutes); a roster compare takes up to ROSTER_MAX rows.
var Import = {
  MAX_ROWS: 300,
  ROSTER_MAX: 5000,

  // The imports folder, next to the master record in Drive (made when first looked at).
  // An admin picks a file there on Management → Import; nothing is read on a schedule (rule 77: the import stays manual and previewed).
  FOLDER: 'tech-inventory-imports',
  // Where a file goes after its import (T54, ADR-0005 rule 29): a subfolder of the imports folder.
  DONE_FOLDER: 'imported',
  FILE_RE: /\.(csv|tsv|txt)$/i,
  MAX_BYTES: 1000000,
  MAX_FILES: 50,

  /** @type {string[]} the four import types, in the order the page offers them */
  TYPES: ['devices', 'assignments', 'students', 'staff'],
  LABELS: { devices: 'Devices', assignments: 'Device assignments', students: 'Students', staff: 'Staff' },
  /** @type {string[]} what a device-assignment row may start with (ADR-0005 rule 30) */
  ACTIONS: ['assign', 'replace', 'add', 'unassign', 'skip'],

  /**
   * @param {*} type what the page sent; blank means devices
   * @return {string} one of TYPES
   */
  typeOf: function (type) {
    if (type === undefined || type === null || type === '') return 'devices';
    if (Import.TYPES.indexOf(String(type)) < 0) throw Debug.userError('Pick an import type: devices, device assignments, students or staff.');
    return String(type);
  },

  // Rule 77: a text file (.csv, .tsv, .txt), a Google Sheet dropped in the folder, or an Excel (.xlsx) file.
  XLSX_RE: /\.xlsx$/i,
  SHEET_MIME: 'application/vnd.google-apps.spreadsheet',
  XLSX_MIME: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  KIND_WORDS: { text: 'Text file', sheet: 'Google Sheet', xlsx: 'Excel file' },

  /**
   * What a file in the imports folder is: 'text' (.csv, .tsv, .txt), 'sheet' (a Google Sheet), 'xlsx' (Excel), or '' (not importable).
   * @param {{getName: function(): string, getMimeType: function(): string}} f a Drive file
   * @return {string}
   */
  kindOf_: function (f) {
    var name = f.getName(), mime = f.getMimeType();
    if (mime === Import.SHEET_MIME) return 'sheet';
    if (Import.XLSX_RE.test(name) || mime === Import.XLSX_MIME) return 'xlsx';
    return Import.FILE_RE.test(name) ? 'text' : '';
  },

  // The importable files in the imports folder, newest first. The sample files are put back
  // first when one is missing (T53); they are not offered to import (they hold made-up data).
  files: function () {
    Import.ensureSamples();
    var out = [], it = Archive.folder(Import.FOLDER, true).getFiles();
    while (it.hasNext()) {
      var f = it.next(), kind = Import.kindOf_(f);
      if (kind && !Import.isSample_(f.getName())) out.push({ id: f.getId(), name: f.getName(), kind: kind, size: kind === 'sheet' ? 0 : f.getSize(), updated: f.getLastUpdated().toISOString() });
    }
    out.sort(function (a, b) { return a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0; });
    return { folder: Import.FOLDER, files: out.slice(0, Import.MAX_FILES), more: Math.max(0, out.length - Import.MAX_FILES), types: Import.info() };
  },

  // One file's text, only from the imports folder (never any other Drive file). Its messages never carry the file's name: a thrown error is
  // written to the execution log, and a file name is text a person typed, so it stays on the page (review 2, m7). A Google Sheet or an Excel file is read through
  // Services.drive() (its first tab, a one-time conversion copy for Excel that is trashed after reading) and handed on as CSV text,
  // so the review, the run and the move to imported/ are the same for every kind of file. Nothing is ever written to the original.
  read: function (id) {
    var folder = Archive.folder(Import.FOLDER, false), hit = null;
    var it = folder ? folder.getFiles() : null;
    while (it && it.hasNext()) { var f = it.next(); if (f.getId() === String(id)) hit = f; }
    var kind = hit ? Import.kindOf_(hit) : '';
    if (!hit || !kind) throw Debug.userError('That file is not in the ' + Import.FOLDER + ' folder.');
    if (kind === 'text') {
      if (hit.getSize() > Import.MAX_BYTES) throw Debug.userError('That file is over ' + Math.round(Import.MAX_BYTES / 1000000) + ' MB. Split it.');
      return { name: hit.getName(), kind: kind, text: hit.getBlob().getDataAsString('UTF-8') };
    }
    if (kind === 'xlsx' && hit.getSize() > Import.MAX_BYTES) throw Debug.userError('That file is over ' + Math.round(Import.MAX_BYTES / 1000000) + ' MB. Split it.');
    var t;
    try { t = Services.drive().readTable(hit.getId()); }
    catch (e) { throw Debug.userError('That file could not be read as ' + (kind === 'sheet' ? 'a Google Sheet' : 'an Excel file') + ' (' + (e && e.status ? 'Drive answered ' + e.status : 'Drive did not answer') + '). Save it as a .csv and try that.'); }
    var text = Import.gridText_(t.rows);
    if (text.length > Import.MAX_BYTES) throw Debug.userError('That file is over ' + Math.round(Import.MAX_BYTES / 1000000) + ' MB. Split it.');
    return { name: hit.getName(), kind: kind, text: text, tab: t.tab, tabs: t.tabs, note: t.trashFailed ? 'The one-time conversion copy could not be trashed: an admin can delete "Conversion copy of an import" from the tool account\'s Drive.' : '' };
  },

  /**
   * A grid of cells (rows of text) as CSV text for the parser: plain quoting, rows padded to the header's width. No formula guard
   * (Plan.csv's): this text goes to our own reader, never to a spreadsheet.
   * @param {Array<Array<*>>} rows the header row first
   * @return {string}
   */
  gridText_: function (rows) {
    var width = 0;
    rows.forEach(function (r) { if (r.length > width) width = r.length; });
    var cell = function (v) { var s = String(v == null ? '' : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return rows.map(function (r) {
      var out = [];
      for (var i = 0; i < width; i++) out.push(cell(r[i]));
      return out.join(',');
    }).join('\r\n') + '\r\n';
  },

  // --- sample files (T53, ADR-0005 rule 26) ---------------------------------------------------------

  /** @type {Object<string,string>} each type's sample file, as downloaded and as kept in the imports folder */
  SAMPLE_FILES: { devices: 'sample-devices.csv', assignments: 'sample-device-assignments.csv', students: 'sample-students.csv', staff: 'sample-staff.csv' },

  /** @param {string} name @return {boolean} whether a file in the folder is one of the four samples */
  isSample_: function (name) {
    return Import.TYPES.some(function (t) { return Import.SAMPLE_FILES[t] === name; });
  },

  /**
   * One type's sample file: made-up values only (F1 drivers and staff, FX serials), so it is safe to
   * keep in Drive and to hand out. Emails end in the district's domain.
   * @param {string} type
   * @return {{type: string, filename: string, text: string}}
   */
  sample: function (type) {
    type = Import.typeOf(type);
    var at = '@' + Core.DOMAIN;
    var tables = {
      devices: { header: ['Serial', 'Model', 'School', 'Role', 'Room', 'Number', 'Warranty end', 'Email'], rows: [
        ['FXSAMPLE001', 'Dell 3120', 'NPS', 'spare', '', '', '2029-06-30', ''],
        ['FXSAMPLE002', 'Dell 3120', 'NPS', 'library loaner', '', 'L12', '2029-06-30', ''],
        ['FXSAMPLE003', 'Dell 3120', 'NPS', '', '', '', '2029-06-30', 'mchilton33' + at],
        ['FXSAMPLE004', 'Dell 3190', 'NHS', 'kiosk', 'Front lobby', 'K-LOBBY', '', ''],
        ['FXSAMPLE005', 'Dell 3120', 'CO', 'equipment', 'Room 5', '', '', ''] ] },
      assignments: { header: ['Action', 'Serial', 'Email', 'ID', 'Name', 'Grade'], rows: [
        ['assign', 'FXSAMPLE001', 'mchilton33' + at, '999570', 'Max Chilton', '6'],
        ['replace', 'FXSAMPLE002', 'aascari34' + at, '999224', 'Alberto Ascari', '5'],
        ['add', 'FXSAMPLE003', 'aalbon34' + at, '999850', 'Alexander Albon', '5'],
        ['unassign', 'FXSAMPLE004', '', '', '', ''],
        ['skip', 'FXSAMPLE005', 'iashley34' + at, '999226', 'Ian Ashley', '5'],
        ['', 'FXSAMPLE006', 'iashley34' + at, '', '', ''] ] },
      students: { header: ['Student_Number', 'Last_Name', 'First_Name', 'Grade', 'School', 'Email'], rows: [
        ['999850', 'Albon', 'Alexander', '5', 'NPS', 'aalbon34' + at],
        ['999224', 'Ascari', 'Alberto', '5', 'NPS', 'aascari34' + at],
        ['999226', 'Ashley', 'Ian', '5', 'NPS', 'iashley34' + at] ] },
      staff: { header: ['Staff_ID', 'Last_Name', 'First_Name', 'School', 'Email'], rows: [
        ['9001', 'Ecclestone', 'Bernie', 'CO', 'becclestone' + at],
        ['9002', 'Domenicali', 'Stefano', 'CO', 'sdomenicali' + at],
        ['9003', 'Brown', 'Zak', 'CO', 'zbrown' + at] ] }
    };
    return { type: type, filename: Import.SAMPLE_FILES[type], text: Plan.csv(tables[type]) };
  },

  // The four sample files in the imports folder; any that is missing is made again. Run by setup and
  // by the Import page, so the folder always holds them. Returns the names it made.
  ensureSamples: function () {
    var folder = Archive.folder(Import.FOLDER, true), made = [];
    Import.TYPES.forEach(function (t) {
      var name = Import.SAMPLE_FILES[t];
      if (folder.getFilesByName(name).hasNext()) return;
      Exports.privately(folder.createFile(name, Import.sample(t).text, 'text/csv'));
      made.push(name);
    });
    return made;
  },

  // What each type is for and which columns it reads: the page's help text, so it can never drift
  // from the parser. A column's `need` is 'needed', 'one' (one of the columns marked 'one' is needed) or 'optional'.
  DOCS: {
    devices: {
      what: 'Add new devices to the master record, for example from a vendor\'s packing list. A serial already in the record is skipped (use Device assignments to change who has it).',
      columns: [
        { name: 'Serial', need: 'needed', note: '4 to 30 letters, digits or dashes' },
        { name: 'School', need: 'needed', note: 'NES, NPS, NHS, CO or OOD; a blank one is asked for on the review page' },
        { name: 'Role', need: 'needed', note: 'spare, library loaner, repair loaner, sub loaner, staff loaner, lab station, kiosk, server or equipment; not needed when Email is given' },
        { name: 'Room', need: 'optional', note: 'needed for a kiosk, equipment and a desktop' },
        { name: 'Model', need: 'optional', note: '' },
        { name: 'Number', need: 'optional', note: 'the loaner or station number; blank gets the next free one' },
        { name: 'Warranty end', need: 'optional', note: 'blank: taken from the same batch (the last 3 characters of the serial) when the record has one' },
        { name: 'Email', need: 'optional', note: 'an assigned user\'s email: the device becomes theirs and its role Assigned' }
      ]
    },
    assignments: {
      what: 'Say who has which device. Each row names a device and a user; the review page shows every conflict and asks what to do about it.',
      columns: [
        { name: 'Action', need: 'optional', note: 'the first column: assign (the default when blank: only when the device has no user and the user has no device), replace (the user\'s other devices become spares), add (the user keeps their other devices), unassign (the device becomes a spare; the user may be blank) or skip' },
        { name: 'Serial', need: 'needed', note: '' },
        { name: 'Email', need: 'one', note: 'the user\'s email' },
        { name: 'ID', need: 'one', note: 'the user\'s student number or staff ID; each row needs an Email, an ID or both (an unassign needs neither), and when they point to different people the page shows both side by side' },
        { name: 'Name, First name, Last name, Grade', need: 'optional', note: 'checked against the user list; a difference is shown side by side' },
        { name: 'School, Model, Room', need: 'optional', note: 'used only when the serial is not in the record yet and is added' }
      ]
    },
    students: {
      what: 'Compare a student roster with the user list (People). Nothing is changed: People comes from the nightly copies of Google Admin and IIQ, plus manual users added by hand, so differences are fixed there. The review lists who is missing from Google, who is missing from the file, and grade, school or ID differences, and exports to CSV.',
      columns: [
        { name: 'Student number', need: 'one', note: 'also read as ID' },
        { name: 'Email', need: 'one', note: 'or a Username, which gets the district\'s email domain' },
        { name: 'First name, Last name', need: 'optional', note: '' },
        { name: 'Grade', need: 'optional', note: 'K, 1 to 12' },
        { name: 'School', need: 'optional', note: 'NES, NPS, NHS, CO or OOD; when given, "missing from the file" counts only those schools' }
      ]
    },
    staff: {
      what: 'Compare a staff list with the user list (People). Nothing is changed: People comes from the nightly copies of Google Admin and IIQ, plus manual users added by hand, so differences are fixed there. The review lists who is missing from Google, who is missing from the file, and school or ID differences, and exports to CSV.',
      columns: [
        { name: 'Staff ID', need: 'one', note: 'also read as ID' },
        { name: 'Email', need: 'one', note: 'or a Username, which gets the district\'s email domain' },
        { name: 'First name, Last name', need: 'optional', note: '' },
        { name: 'School', need: 'optional', note: 'NES, NPS, NHS, CO or OOD (also read as Home school)' }
      ]
    }
  },

  /** @return {Array<{type: string, label: string, what: string, columns: Array<{name: string, need: string, note: string}>, sample: string, header: string}>} */
  info: function () {
    return Import.TYPES.map(function (t) {
      return { type: t, label: Import.LABELS[t], what: Import.DOCS[t].what, columns: Import.DOCS[t].columns, sample: Import.SAMPLE_FILES[t],
        header: Import.sample(t).text.split(/\r?\n/)[0] };
    });
  },

  /** @param {string} type @return {{filename: string, text: string}} a sample for the download button */
  sampleDownload: function (type) {
    var s = Import.sample(type);
    return { filename: s.filename, text: s.text };
  },

  // --- reading a file ---------------------------------------------------------------------------------

  // Header names the file may use, matched without case, spaces, digits or punctuation. The devices
  // type is COLUMNS; the others are below.
  COLUMNS: {
    serial: ['serial', 'serialnumber', 'servicetag', 'tag'],
    model: ['model', 'description', 'product'],
    school: ['school', 'building', 'site'],
    role: ['role', 'use'],
    room: ['room', 'location'],
    number: ['number', 'loaner', 'loanernumber', 'station'],
    warrantyEnd: ['warrantyend', 'warranty', 'warrantyexpires', 'warrantyenddate'],
    mac: ['mac', 'macaddress', 'wifimac'],
    name: ['name', 'devicename', 'hostname'],
    email: ['email', 'user', 'assigneduser', 'assigneduseremail', 'assignedto']
  },
  ASSIGN_COLUMNS: {
    action: ['action'],
    serial: ['serial', 'serialnumber', 'servicetag', 'tag'],
    email: ['email', 'user', 'useremail', 'assigneduser', 'assigneduseremail', 'assignedto', 'emailaddress', 'username', 'login'],
    id: ['id', 'studentnumber', 'studentid', 'studentno', 'staffid', 'staffnumber', 'secondid', 'userid', 'idnumber'],
    name: ['name', 'fullname', 'studentname', 'staffname'],
    first: ['firstname', 'first', 'givenname'],
    last: ['lastname', 'last', 'surname', 'familyname'],
    grade: ['grade', 'gradelevel'],
    school: ['school', 'building', 'site'],
    model: ['model', 'description', 'product'],
    room: ['room', 'location']
  },
  ROSTER_COLUMNS: {
    id: ['id', 'studentnumber', 'studentid', 'studentno', 'staffid', 'staffnumber', 'secondid', 'userid', 'idnumber'],
    email: ['email', 'emailaddress', 'username', 'login'],
    name: ['name', 'fullname', 'studentname', 'staffname'],
    first: ['firstname', 'first', 'givenname'],
    last: ['lastname', 'last', 'surname', 'familyname'],
    grade: ['grade', 'gradelevel'],
    school: ['school', 'building', 'site', 'homeschool']
  },

  /** @param {string} type @return {Object<string, string[]>} the header names that type reads */
  columnsFor_: function (type) {
    return type === 'assignments' ? Import.ASSIGN_COLUMNS : type === 'devices' ? Import.COLUMNS : Import.ROSTER_COLUMNS;
  },

  // RFC 4180-ish: commas or tabs, quotes with "" inside, CRLF or LF.
  parse: function (text) {
    text = String(text || '').replace(/^﻿/, '');
    var sep = text.split(/\r?\n/)[0].indexOf('\t') >= 0 ? '\t' : ',';
    var rows = [], row = [], cell = '', quoted = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"' && cell === '') quoted = true;
      else if (ch === sep) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (c) { return String(c).trim(); }); });
  },

  // Rows as records, keyed by the type's column names. Unknown headers are listed; `missing` says what
  // the file lacks, as phrases for "The file needs …".
  records: function (text, type) {
    type = Import.typeOf(type);
    var cols = Import.columnsFor_(type);
    var rows = Import.parse(text);
    var needs = function (at) {
      if (type === 'devices') return 'serial' in at ? [] : ['a serial column'];
      if (type === 'assignments') return 'serial' in at ? [] : ['a serial column']; // a row with no user is asked about; an unassign needs none
      return 'id' in at || 'email' in at ? [] : ['an ID or email column'];
    };
    if (!rows.length) return { records: [], unknown: [], missing: needs({}) };
    var key = function (h) { return String(h).toLowerCase().replace(/[^a-z]/g, ''); };
    var at = {}, unknown = [];
    rows[0].forEach(function (h, i) {
      var k = key(h);
      var name = Object.keys(cols).filter(function (c) { return cols[c].indexOf(k) >= 0; })[0];
      if (name && !(name in at)) at[name] = i; else if (String(h).trim()) unknown.push(String(h).trim());
    });
    var recs = rows.slice(1).map(function (r, n) {
      var rec = { line: n + 2 };
      Object.keys(at).forEach(function (c) { rec[c] = String(r[at[c]] || '').trim(); });
      return rec;
    });
    return { records: recs, unknown: unknown, missing: needs(at) };
  },

  // A batch's warranty end (T08, jbromberg): laptops bought together expire on
  // the same day and share the last few characters of their service tags. The
  // date is offered only when every other device with the same last
  // BATCH_CHARS characters and the same model agrees (rule 76: both must name a model, so a blank model never matches).
  BATCH_CHARS: 3,
  batchDate: function (serial, model, devices) {
    var n = Import.BATCH_CHARS;
    serial = String(serial || '');
    if (serial.length < n + 2) return null;
    var tail = serial.slice(-n), m = String(model || '').toLowerCase();
    var same = (devices || []).filter(function (d) {
      if (!d.warrantyEnd || d.serial === serial || String(d.serial).slice(-n) !== tail) return false;
      var dm = String(d.model || '').toLowerCase();
      return !!m && !!dm && dm === m;
    });
    if (!same.length) return null;
    var date = same[0].warrantyEnd;
    if (same.some(function (d) { return d.warrantyEnd !== date; })) return null;
    return { date: date, from: same[0].serial, n: same.length };
  },

  // --- the admin's decisions ----------------------------------------------------------------------------

  /**
   * The page's decisions as plain data: only the known keys with the right types survive.
   * @param {*} raw
   * @return {Object<string, Object>} line -> decisions
   */
  cleanChoices_: function (raw) {
    var out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).slice(0, 6000).forEach(function (line) {
      var c = raw[line];
      if (!/^\d+$/.test(line) || !c || typeof c !== 'object') return;
      var o = {};
      ['skip', 'noUser', 'undelete', 'keep'].forEach(function (k) { if (c[k] === true) o[k] = true; });
      ['school', 'role', 'room', 'number', 'warrantyEnd', 'mac', 'action', 'person'].forEach(function (k) {
        if (typeof c[k] === 'string') o[k] = c[k].slice(0, 100);
      });
      if (c.ok && typeof c.ok === 'object') {
        o.ok = {};
        Object.keys(c.ok).forEach(function (k) { if (c.ok[k] === true && /^[a-z]{1,20}$/.test(k)) o.ok[k] = true; });
      }
      out[line] = o;
    });
    return out;
  },

  /** @return {Object} this line's decisions, {} when there are none */
  choice: function (choices, line) {
    return Object.prototype.hasOwnProperty.call(choices, String(line)) ? choices[String(line)] : {};
  },

  /** @return {Object<string, Object>} the newest Deleted_Devices row of each serial */
  deletedBySerial_: function () {
    var o = {};
    Store.read('Deleted_Devices').forEach(function (a) { o[a.serial] = a; });
    return o;
  },

  /**
   * A deleted device as it comes back through an import: bare, a spare at the school it had, with no
   * user, room or loaner/station number (ADR-0005 rules 7 and 9). Undelete itself is its own action
   * (T49); an import does this inside its one transaction so that one Undo takes it back out.
   * @param {Object} a the Deleted_Devices row
   * @return {Object} a Devices record
   */
  undeletedRecord_: function (a) {
    return Actions.asBareSpare(a); // T49: the one place a returning device gets its Spare role (the same as Undelete)
  },

  /**
   * What a later row for a serial already seen means: null (this row is the one kept), or how it
   * is held back. The first row of a serial is kept unless the admin takes over with a later one.
   * @return {?{skipped: string}|{ask: Object}}
   */
  dupe_: function (serial, line, first, keep) {
    var kept = serial in keep ? keep[serial] : first[serial];
    if (kept === line) return null;
    if (serial in keep) return { skipped: 'Replaced by line ' + keep[serial] + '.' };
    return { ask: { kind: 'dupe', first: first[serial], text: 'Also on line ' + first[serial] + '.' } };
  },

  /** @return {{first: Object<string, number>, keep: Object<string, number>}} each serial's first line, and the line the admin chose to keep */
  dupeIndex_: function (records, choices) {
    var first = {}, keep = {};
    records.forEach(function (r) {
      var s = Actions.serial(r.serial || '');
      if (!s) return;
      if (!(s in first)) first[s] = r.line;
      if (Import.choice(choices, r.line).keep) keep[s] = r.line;
    });
    return { first: first, keep: keep };
  },

  // --- the review -------------------------------------------------------------------------------------

  /**
   * The review for one type, worked out against the record as it is now.
   * @param {string} text the file
   * @param {Object} ctx Actions.context()
   * @param {string=} type
   * @param {Object=} choices the admin's decisions so far
   * @return {Object} { ok, type, rows, unknown, counts, blocking, importable, changes }; `changes` stays on the server
   */
  plan: function (text, ctx, type, choices) {
    type = Import.typeOf(type);
    choices = Import.cleanChoices_(choices);
    if (type === 'devices') return Import.planDevices_(text, ctx, choices);
    if (type === 'assignments') return ImportAssign.plan(text, ctx, choices);
    return ImportRoster.plan(text, ctx, type);
  },

  preview: function (text, type, choices) {
    var p = Import.plan(text, Actions.context(), type, choices);
    delete p.changes;
    p.googleDefault = Import.googleDefault_(); // the page's tick "Also write these to Google Admin" starts here
    return p;
  },

  /**
   * Whether an import also writes to Google Admin when the admin has not chosen: off until the first live run is dated (a day-one import of
   * thousands of devices must not fill the queue; Audit lists the differences and its batch fix writes them in steps), on after that.
   * @return {boolean}
   */
  googleDefault_: function () { return !!District.get().values.liveFrom; },

  // Numbers for numbered roles are given out in file order, after the record's own.
  planDevices_: function (text, ctx, choices) {
    var got = Import.records(text, 'devices');
    if (got.missing.length) return { ok: false, message: 'The file needs ' + got.missing.join(' and ') + '.', unknown: got.unknown };
    if (got.records.length > Import.MAX_ROWS) return { ok: false, message: 'At most ' + Import.MAX_ROWS + ' rows a run; this file has ' + got.records.length + '. Split it.' };
    var deleted = Import.deletedBySerial_();
    var former = Views.formerMap();
    var working = ctx.devices.slice();
    var dupes = Import.dupeIndex_(got.records, choices);
    var changes = [], rangeItems = [];
    var roomIdx = Rooms.index(); // the schools' lists of rooms: read once for every row of the file
    var holds = null; // what Google Admin's copy holds, the user list and the technicians: read once for every row of the file
    var rows = got.records.map(function (r) {
      var ch = Import.choice(choices, r.line);
      var serial = Actions.serial(r.serial || '');
      var schoolText = 'school' in ch ? ch.school : r.school;
      var school = Core.SCHOOLS.filter(function (s) { return s.toLowerCase() === String(schoolText || '').toLowerCase(); })[0] || '';
      var role = String('role' in ch ? ch.role : r.role || '').toLowerCase().replace(/[^a-z]/g, '');
      var roleKey = Plan.ROLES.filter(function (k) { return k.replace(/[^a-z]/g, '') === role; })[0] || role;
      var email = ch.noUser ? '' : Actions.email(ch.person || r.email || '');
      var macText = 'mac' in ch ? ch.mac : r.mac;
      var ok = ch.ok || {};
      var out = { line: r.line, serial: serial, school: school, role: roleKey, model: r.model || '', room: Core.cleanRoom('room' in ch ? ch.room : r.room), email: email,
        warrantyEnd: 'warrantyEnd' in ch ? ch.warrantyEnd : r.warrantyEnd || '', mac: Actions.mac(macText), name: Actions.name('name' in ch ? ch.name : r.name), status: 'new', problem: '', asks: [], text: '' };
      // A problem row says how the page fixes it (kind) and always allows Skip.
      function problem(text, kind, more) {
        out.status = 'problem'; out.problem = text;
        out.asks = [Object.assign({ kind: kind, text: text }, more || {})];
        return out;
      }
      if (ch.skip) { out.status = 'skipped'; out.text = 'Skipped on this page.'; return out; }
      if (!/^[A-Z0-9-]{4,30}$/.test(serial)) return problem('The serial must be 4 to 30 letters, digits or dashes.', 'skip');
      var held = Import.dupe_(serial, r.line, dupes.first, dupes.keep);
      if (held && held.skipped) { out.status = 'skipped'; out.text = held.skipped; return out; }
      if (held) return problem(held.ask.text, 'dupe', { first: held.ask.first });
      if (ctx.bySerial[serial]) {
        out.status = 'already';
        out.text = 'Already in the record: skipped.' + (email ? ' Its email is ignored: use Device assignments to change who has it.' : '');
        return out;
      }
      if (deleted[serial]) {
        var gone = deleted[serial];
        out.deleted = { when: gone.deleted, reason: gone.reason, by: gone.deletedBy, school: gone.school, role: gone.role };
        var damaged = ch.undelete && Actions.deletedRowFault_(gone); // rule 6: a deleted row always has a school, so one without is an edit made by hand in the Sheet
        if (damaged) {
          out.status = 'deleted'; out.text = damaged;
        } else if (ch.undelete) {
          out.status = 'undelete'; out.school = gone.school; out.role = 'spare';
          out.text = 'Comes back as a Spare at ' + gone.school + '; the file\'s other values are not used.';
          changes.push({ before: null, after: Import.undeletedRecord_(gone), deleted: gone });
        } else { out.status = 'deleted'; out.text = 'Deleted before: stays deleted unless you tick it.'; }
        return out;
      }
      // Rule 62: a serial Google Admin already holds shows its user, Asset ID and OU (from the nightly copy: a preview makes no
      // Google calls), and fills the role or the user the file leaves blank. What the file says wins.
      var googleNumber = '';
      var gh = Actions.googleHolds(serial, true, holds || (holds = Actions.holdsContext(ctx.devices)));
      if (gh.found && String(gh.status).toUpperCase() !== 'DEPROVISIONED') {
        out.google = { user: gh.user, userName: gh.userName, assetId: gh.assetId, orgUnit: gh.orgUnit, location: gh.location, suggest: gh.suggest };
        if (!email && !role && gh.suggest.kind === 'assigned') {
          email = gh.suggest.person; out.email = email;
          out.text = 'Google Admin names ' + gh.userName + ' on it: pre-filled as their device.';
        } else if (!email && !role && gh.suggest.kind === 'numbered') {
          role = gh.suggest.role.replace(/[^a-z]/g, ''); out.role = gh.suggest.role; googleNumber = gh.suggest.number;
          out.text = 'Google Admin has Asset ID ' + gh.assetId + ': pre-filled as ' + gh.suggest.role + ' ' + gh.suggest.number + '.';
        }
      }
      if (macText && !out.mac) return problem('The MAC is not 12 hex digits.', 'mac');
      if (!school) return problem('School must be one of ' + Core.SCHOOLS.join(', ') + '.', 'school');
      if (email) {
        if (!ctx.people[email]) {
          var gone2 = former[email];
          return problem(gone2 ? Views.plainName(gone2) + ' has left the user list and cannot be assigned a device.' : 'No user ' + email + ' in the user list.', 'user', { former: !!gone2 });
        }
        out.role = 'assigned';
        // Rule 69: the questions an Assign asks.
        var who = ctx.people[email];
        if (who.suspended && !ok.suspended) return problem(Views.plainName(who) + '\u2019s Google account is suspended.', 'confirm', { key: 'suspended', button: 'Assign anyway' });
        var toSchool = Actions.schoolMoveTo({ school: school }, who);
        if (toSchool && !ok.move && !ok.school) return problem(Views.plainName(who) + ' is at ' + toSchool + ', but the file adds it at ' + school + '. Add it at ' + toSchool + '?', 'schoolDiffers', { from: school, to: toSchool });
        if (toSchool && ok.move) { school = toSchool; out.school = toSchool; }
      } else if (!role) return problem('Role is required: ' + Plan.ROLES.filter(function (k) { return k !== 'assigned'; }).join(', ') + ' (or an assigned user\'s email).', 'role');
      else if (!Plan.isRole(out.role) || out.role === 'assigned') return problem('Role must be one of ' + Plan.ROLES.filter(function (k) { return k !== 'assigned'; }).join(', ') + '.', 'role');
      // An assigned device has no room (owner decision 2026-12-28): a room typed on a row that names a user is a problem on the row; the page offers to import it without the room.
      if (out.role === 'assigned' && out.room) return problem(Core.NO_ROOM_ASSIGNED, 'noRoom');
      var needs = !out.room && (Core.roomWhy({ role: out.role }, null) || Core.roomWhy({ role: out.role }, Actions.pdqRow(ctx, serial)));
      if (needs) return problem('Room is required: a ' + needs + ' needs one.', 'room');
      // A school with a list of rooms (Rooms.js) takes only a room from it; the review page shows the list to pick from.
      var onList = Rooms.verdict(school, out.room, roomIdx);
      if (!onList.ok) return problem('\u201c' + onList.room + '\u201d is not on ' + school + '\u2019s list of rooms. Pick one from the list, or an admin can add it under Management \u2192 Rooms.', 'room', { school: school, roomList: Rooms.names_(roomIdx[school]) });
      out.room = onList.room;
      if (out.warrantyEnd && !/^\d{4}-\d\d-\d\d$/.test(out.warrantyEnd)) {
        var d = new Date(out.warrantyEnd);
        if (isNaN(d.getTime())) return problem('Warranty end is not a date.', 'warranty');
        out.warrantyEnd = d.toISOString().slice(0, 10);
      }
      if (Plan.numbered(out.role)) {
        out.number = Plan.normaliseNumber(out.role, 'number' in ch ? ch.number : r.number || googleNumber) || Plan.nextFreeNumber(out.role, school, working);
        if (out.number && !Plan.validNumber(out.number)) return problem(Actions.NUMBER_SHAPE, 'number');
        if (out.number && Plan.holderOf(out.role, out.number, school, working, serial)) return problem(out.number + ' is already on another device at ' + school + '.', 'number');
        if (out.number) { // rule 65: past the school's range is a warning on the row and over the review, never a refusal
          out.range = Plan.rangeNote(out.role, school, out.number);
          if (out.range) rangeItems.push({ role: out.role, school: school, number: out.number });
        }
      } else out.number = '';
      if (!out.warrantyEnd) {
        var b = Import.batchDate(serial, out.model, working);
        if (b) { out.warrantyEnd = b.date; out.warrantyFrom = b.from; }
      }
      // T57: a device Google Admin already lists takes its school's role OU; a blank box or a Windows device is said here.
      var ouNote = Plan.ouNote(null, { serial: serial, school: school, role: out.role, person: email }, Actions.deviceKind(ctx, serial));
      if (ouNote) out.ou = ouNote.text;
      working.push({ serial: serial, school: school, role: out.role, number: out.number, model: out.model, warrantyEnd: out.warrantyEnd });
      changes.push({ before: null, after: {
        serial: serial, school: school, role: out.role, person: email, room: out.room, number: out.number,
        model: String(out.model).slice(0, 80), notes: '', warrantyEnd: out.warrantyEnd, mac: out.mac || '', updated: '', name: out.name || ''
      } });
      return out;
    });
    return Import.finish_('devices', rows, got.unknown, changes, { rangeLines: Plan.rangeNotes(rangeItems) });
  },

  /**
   * The plan's totals, the same shape for every type that changes the record.
   * @param {string} type
   * @param {Object[]} rows
   * @param {string[]} unknown columns the file has that are not read
   * @param {Object[]} changes what a run would write, as Actions.run takes it
   * @param {Object=} extra more fields for the page
   */
  finish_: function (type, rows, unknown, changes, extra) {
    var count = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
    var counts = { 'new': count('new'), already: count('already'), problem: count('problem'), skipped: count('skipped'), deleted: count('deleted'), undelete: count('undelete') };
    if (type === 'assignments') { counts.change = count('change'); counts.same = count('same'); delete counts.already; }
    var importable = rows.filter(function (r) { return r.status === 'new' || r.status === 'undelete' || r.status === 'change'; }).length;
    var note = type === 'devices' || type === 'assignments' ? { usersNote: 'A person who is not listed: new students appear after the nightly copy of Google Admin and IIQ.' } : {};
    return Object.assign({ ok: true, type: type, rows: rows, unknown: unknown, counts: counts, blocking: counts.problem, importable: importable, changes: changes }, note, extra || {});
  },

  // --- running it -----------------------------------------------------------------------------------------

  /**
   * The imported subfolder inside the imports folder (made by setup, and here when it is missing).
   * @param {boolean} make make the folders when they are not there
   * @return {?GoogleAppsScript.Drive.Folder} null when it is not there and make is false
   */
  doneFolder: function (make) {
    var parent = Archive.folder(Import.FOLDER, make);
    if (!parent) return null;
    var it = parent.getFoldersByName(Import.DONE_FOLDER);
    if (it.hasNext()) return it.next();
    return make ? Exports.privately(parent.createFolder(Import.DONE_FOLDER)) : null;
  },

  /**
   * After a successful import (T54, ADR-0005 rule 29): the file it was read from moves to
   * tech-inventory-imports/imported/, renamed "<date> <type> (<technician>) <name>", and one Log entry names
   * the file and where it went. Every type calls it once (a roster compare from importDone). Pasted text and
   * a file picked on this computer have no Drive file (source is null): nothing moves. Only a file in the
   * imports folder is ever moved, and never one of the four samples. It does not throw for a Drive problem:
   * the import already happened, so a file that cannot be moved stays where it was and the answer says so.
   * @param {{email: string}} tech the administrator who ran the import
   * @param {string} type one of TYPES
   * @param {?{id: string, name: string}} source the file in the imports folder, or null
   * @param {?string} txId the import's transaction, whose Log entries this one joins; null for a roster compare, whose move is a Log entry of its own
   * @return {?({folder: string, name: string, from: string}|{problem: string})} where it went; null when there was no file; { problem } when it could not be moved
   */
  fileDone_: function (tech, type, source, txId) {
    if (!source) return null;
    var folder = Archive.folder(Import.FOLDER, false), hit = null;
    var it = folder ? folder.getFiles() : null;
    while (it && it.hasNext()) { var f = it.next(); if (f.getId() === source.id) hit = f; }
    if (!hit) return { problem: 'The file is not in the ' + Import.FOLDER + ' folder, so it was not moved.' };
    var from = hit.getName();
    if (Import.isSample_(from)) return { problem: 'A sample file stays in the ' + Import.FOLDER + ' folder, so it was not moved.' };
    var where = Import.FOLDER + '/' + Import.DONE_FOLDER;
    try {
      var done = Import.doneFolder(true);
      var who = String(tech.email || '').split('@')[0].replace(/[^A-Za-z0-9._-]/g, '');
      var base = Archive.localDay(now_()) + ' ' + Import.LABELS[type].toLowerCase() + ' (' + who + ') ' + from.replace(/[\/\\]/g, ' ');
      var name = base, n = 1;
      while (done.getFilesByName(name).hasNext()) name = base.replace(/(\.[A-Za-z0-9]+)?$/, ' (' + (++n) + ')$1');
      hit.moveTo(done);
      hit.setName(name);
      if (txId) {
        // Joins the import's own transaction. A Setting row first in a transaction would hide its Undo button, so it is an Import row.
        var first = Store.readLogRows(Store.logRowsOf('txId', [txId]).slice(0, 1))[0];
        Store.commit({ appends: [{ tab: 'Log', record: { txId: txId, when: first ? first.when : now_().toISOString(), tech: tech.email,
          action: first ? first.action : 'Import', serial: '', person: '', system: 'Import', field: 'imported file', old: from, 'new': where + '/' + name, result: 'done' } }] });
      } else {
        var tx = Store.tx(tech.email, 'Import ' + Import.LABELS[type].toLowerCase());
        tx.log({ system: 'Setting', field: 'imported file', old: from, 'new': where + '/' + name });
        Store.withLock(function () { Store.commit(tx); });
      }
      return { folder: where, name: name, from: from };
    } catch (e) {
      Debug.write('warn', 'import', 'moving an imported file failed: ' + (e && e.message));
      return { problem: from + ' could not be moved to ' + where + '/. It is still in the ' + Import.FOLDER + ' folder.' };
    }
  },

  /**
   * Moves the file (fileDone_) and puts the answer on a result: res.file is { folder, name, from } when it
   * moved; a problem is added to res.message in plain words. Returns what fileDone_ said.
   * @param {Object} res the import's answer
   */
  attachFile_: function (res, tech, type, source, txId) {
    var moved = Import.fileDone_(tech, type, Import.source_(source), txId);
    res.file = moved && moved.name ? moved : null;
    if (moved && moved.problem) res.message = (res.message ? res.message + ' ' : '') + 'The import ran, but ' + moved.problem.charAt(0).toLowerCase() + moved.problem.slice(1);
    return moved;
  },

  /** @return {?{id: string, name: string}} the page's file source, cleaned */
  source_: function (s) {
    return s && typeof s === 'object' && s.id ? { id: String(s.id).slice(0, 200), name: String(s.name || '').slice(0, 200) } : null;
  },

  /**
   * Runs a devices or device-assignments import as one transaction. A students or staff file
   * changes nothing (rule 27), so it never gets here.
   * @param {{email: string}} tech
   * @param {string} text the file
   * @param {string=} type
   * @param {Object=} choices the admin's decisions
   * @param {Object=} source the file in the imports folder, if it came from there
   * @param {{google: ?boolean}=} opts google: also write the devices to Google Admin (default: Import.googleDefault_). false saves the record and the
   *   Log and queues nothing.
   */
  run: function (tech, text, type, choices, source, opts) {
    type = Import.typeOf(type);
    var fill = Schools.refusal();
    if (fill) throw Debug.userError(fill);
    if (type === 'students' || type === 'staff') throw Debug.userError('A students or staff file changes nothing: it is only compared with the user list.');
    choices = Import.cleanChoices_(choices);
    var google = opts && typeof opts.google === 'boolean' ? opts.google : Import.googleDefault_();
    var label = type === 'devices' ? 'Import' : 'Import assignments';
    var summary = '';
    // A bulk action: a copy of the whole master record before and/or after (T42).
    var res = Archive.around(tech, label, function () {
      var p = Import.plan(text, Actions.context(), type, choices);
      return !!(p.ok && !p.blocking && p.changes.length);
    }, function () {
      return Actions.run(tech, label, null, function (ctx) {
        var p = Import.plan(text, ctx, type, choices);
        if (!p.ok) return p;
        if (p.blocking) return { ok: false, blocking: p.blocking, message: p.blocking + (p.blocking === 1 ? ' row still needs' : ' rows still need') + ' a decision. Fix or skip each one, then import.' };
        if (!p.changes.length) return { ok: false, message: type === 'devices' ? 'Nothing new to import.' : 'Nothing to import: no row changes anything.' };
        summary = Import.summary_(type, p);
        if (!google) p.changes.noGoogle = true; // the record and the Log only: nothing is queued for Google Admin (Actions.run)
        return p.changes;
      });
    });
    if (res && res.ok && res.txId) {
      res.message = /^Saved\./.test(res.message) ? summary + res.message.slice(6) : summary + ' ' + res.message;
      Import.attachFile_(res, tech, type, source, res.txId);
    }
    return res;
  },

  /** @return {string} one line for the toast after an import, from the plan the run used */
  summary_: function (type, p) {
    var n = p.counts;
    if (type === 'devices') return 'Imported ' + Import.plural_(n['new'] + n.undelete, 'device') + '.';
    var side = p.others ? ' ' + Import.plural_(p.others, 'other device') + (p.others === 1 ? ' became a spare.' : ' became spares.') : '';
    return 'Imported ' + Import.plural_(n['new'] + n.undelete + n.change, 'assignment row') + '.' + side;
  },

  /** @param {number} n @param {string} word @return {string} "1 device", "2 devices" */
  plural_: function (n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); },

  // A roster compare is finished: the file it came from moves like an imported one (T54), and nothing
  // else happens. Returns where the file went, if it moved.
  done: function (tech, type, source) {
    type = Import.typeOf(type);
    var res = { ok: true, message: '' };
    Import.attachFile_(res, tech, type, source, null);
    return res;
  }
};
